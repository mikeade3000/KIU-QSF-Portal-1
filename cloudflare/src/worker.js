/**
 * KIU QSF Verification & Submission Portal — Cloudflare Worker.
 *
 * Replaces the Google Apps Script back end (Code.gs):
 *   - the page (index.html) is served as a static asset
 *   - POST /api  {"action": "...", "args": [...]}  ->  {"ok": true, "result": ...} | {"ok": false, "error": "..."}
 *     (the same request format the page already uses for the Apps Script /exec link)
 *   - submitted .docx files (form + marking guide) are stored in R2   (binding: FILES)
 *   - one row per submission is stored in D1                          (binding: DB)
 *   - the admin password is the Worker secret ADMIN_PASSWORD
 */
import { unzipSync } from 'fflate';

const MIN_TOTAL_QUESTIONS = 500;                     // keep in step with CONFIG.MIN_TOTAL_QUESTIONS in index.html
const DEPARTMENTS = ['Department of Information Technology', 'Department of Computer Science',
  'Department of Mathematics and Statistics'];      // keep in step with CONFIG.DEPARTMENTS in index.html
const MAX_BYTES = 15 * 1024 * 1024;                  // largest .docx accepted (15 MB)
const ADMIN_SESSION_SECONDS = 6 * 60 * 60;           // admin stays signed in for 6 hours
const TZ_OFFSET_HOURS = 3;                           // Africa/Kampala (EAT, UTC+3, no daylight saving)
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname === '/api/') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      let out;
      try {
        let req;
        try { req = JSON.parse(await request.text()); } catch (e) { throw new UserError('The request could not be read.'); }
        const fn = ACTIONS[req && req.action];
        if (!fn) throw new UserError('Unknown request.');
        out = { ok: true, result: await fn(env, ...(Array.isArray(req.args) ? req.args : [])) };
      } catch (err) {
        if (!(err instanceof UserError)) console.error(err);
        out = { ok: false, error: err instanceof UserError ? err.message : 'Server error: ' + ((err && err.message) || String(err)) };
      }
      return json(out);
    }
    return env.ASSETS.fetch(request);
  }
};

class UserError extends Error {}
const fail = msg => { throw new UserError(msg); };
const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS }
});

const ACTIONS = { submitForm, adminLogin, adminLogout, adminList, adminDownload };

/* ---------------- helpers ---------------- */
function clean(v, max) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}
const safeName = s => String(s || '').replace(/[\\\/:*?"<>|#%\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const pad = n => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function local(d) {                       // Kampala wall-clock parts
  const t = new Date(d.getTime() + TZ_OFFSET_HOURS * 3600e3);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
}
function b64ToBytes(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function bytesToB64(u) {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
// decode a base64 .docx and check it really is a Word document
function docxBytes(b64, what) {
  let bytes;
  try { bytes = b64ToBytes(b64); } catch (e) { fail('The ' + what + ' could not be read. Please try again.'); }
  if (!bytes.length) fail('The ' + what + ' arrived empty. Please try again.');
  if (bytes.length > MAX_BYTES) fail('The ' + what + ' is larger than ' + (MAX_BYTES / 1048576) + ' MB.');
  let ok = false;
  try { ok = 'word/document.xml' in unzipSync(bytes, { filter: f => f.name === 'word/document.xml' }); } catch (e) { ok = false; }
  if (!ok) fail('The ' + what + ' is not a valid Word .docx document.');
  return bytes;
}

/* ---------------- lecturer: submit ---------------- */
async function submitForm(env, payload) {
  if (!payload || typeof payload !== 'object') fail('Nothing was received. Please try again.');
  const m = payload.meta || {};
  if (payload.verified !== true) fail('This form has not passed verification. Fix the errors and check it again.');
  if (payload.hodUnit !== true || payload.hodBank !== true) fail('Both Head of Department moderation boxes must be ticked before submitting.');
  if (!/\.docx$/i.test(payload.fileName || '')) fail('Only Word .docx files can be submitted.');
  const email = String(payload.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('The email address does not look right.');
  ['code', 'title', 'lecturer'].forEach(k => { if (!String(m[k] || '').trim()) fail('Course details are incomplete (' + k + ').'); });
  if (DEPARTMENTS.indexOf(String(m.department || '')) < 0) fail('Please select your department (' + DEPARTMENTS.join(', ') + ').');
  if (!(Number(m.topics) >= 1)) fail('The form has no complete topics.');
  const nQ = Number(m.questions) || 0, nA = Number(m.guideAnswers) || 0;
  if (nQ < MIN_TOTAL_QUESTIONS) fail('The form has ' + nQ + ' questions; at least ' + MIN_TOTAL_QUESTIONS + ' are required.');
  const guide = payload.guide || {};
  if (!/\.docx$/i.test(guide.fileName || '')) fail('Please attach the marking guide as a Word .docx file.');
  if (nA !== nQ) fail('The marking guide has ' + nA + ' answers but the form has ' + nQ + ' questions. They must be equal.');

  const bytes = docxBytes(payload.base64, 'question form');
  const gBytes = docxBytes(guide.base64, 'marking guide');

  const now = new Date(), L = local(now);
  const rand = new Uint32Array(1); crypto.getRandomValues(rand);
  const ref = 'KIU-QSF-' + L.y + pad(L.mo + 1) + pad(L.d) + '-' + pad(L.h) + pad(L.mi) + pad(L.s) + '-' + (1000 + rand[0] % 9000);
  const stored = [safeName(m.code), safeName(m.title), safeName(m.lecturer), ref].filter(Boolean).join(' - ') + '.docx';
  const gStored = [safeName(m.code), 'Marking Guide', safeName(m.lecturer), ref].filter(Boolean).join(' - ') + '.docx';
  const fileKey = 'forms/' + ref + '.docx', guideKey = 'guides/' + ref + '.docx';

  await env.FILES.put(fileKey, bytes, { httpMetadata: { contentType: DOCX_MIME }, customMetadata: { name: stored, ref } });
  await env.FILES.put(guideKey, gBytes, { httpMetadata: { contentType: DOCX_MIME }, customMetadata: { name: gStored, ref } });

  // an earlier submission for the same course, year and semester becomes "Superseded"
  const dedupe = [m.code, m.academicYear, m.semester].map(x => String(x || '').toLowerCase().replace(/\s+/g, '')).join('|');
  const submittedAt = L.y + '-' + pad(L.mo + 1) + '-' + pad(L.d) + ' ' + pad(L.h) + ':' + pad(L.mi);
  await env.DB.batch([
    env.DB.prepare("UPDATE submissions SET status = 'Superseded' WHERE dedupe_key = ? AND status = 'Latest'").bind(dedupe),
    env.DB.prepare(`INSERT INTO submissions (ref, submitted_at, submitted_utc, status, course_code, course_title, programme, department,
        form_department, school, academic_year, semester, level, lecturer, lecturer_email, topics, questions, hod_unit, hod_questions,
        original_file_name, stored_file_name, file_key, guide_answers, guide_file_name, guide_stored_name, guide_key, dedupe_key)
      VALUES (?, ?, ?, 'Latest', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Yes', 'Yes', ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      ref, submittedAt, now.toISOString(), clean(m.code, 40), clean(m.title, 200), clean(m.programme, 200), clean(m.department, 200),
      clean(m.formDepartment, 200), clean(m.school, 200), clean(m.academicYear, 40), clean(m.semester, 40), clean(m.level, 40),
      clean(m.lecturer, 200), clean(email, 200), Number(m.topics) || 0, nQ, clean(payload.fileName, 200), stored, fileKey,
      nA, clean(guide.fileName, 200), gStored, guideKey, dedupe)
  ]);
  return { ref, at: pad(L.d) + ' ' + MONTHS[L.mo] + ' ' + L.y + ', ' + pad(L.h) + ':' + pad(L.mi), storedName: stored, guideStoredName: gStored };
}

/* ---------------- admin ---------------- */
// stateless signed session token: "<expiry>.<hmac>". Changing ADMIN_PASSWORD signs everyone out.
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  return Array.from(sig, b => b.toString(16).padStart(2, '0')).join('');
}
function sameText(a, b) {                 // length-independent constant-time compare of two hex strings
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function password(env) {
  if (!env.ADMIN_PASSWORD) fail('No admin password has been set. Run:  npx wrangler secret put ADMIN_PASSWORD');
  return env.ADMIN_PASSWORD;
}
async function adminLogin(env, pw) {
  const real = password(env);
  await new Promise(r => setTimeout(r, 400));          // slows down password guessing
  if (!sameText(await hmac('pw-check', String(pw || '')), await hmac('pw-check', real))) fail('Incorrect password.');
  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS;
  return exp + '.' + await hmac(real, 'adm.' + exp);
}
async function adminLogout() { return true; }           // the page forgets the token; it also expires on its own
async function checkAdmin(env, token) {
  const [exp, sig] = String(token || '').split('.');
  const real = password(env);
  if (!exp || !sig || !(Number(exp) > Date.now() / 1000) || !sameText(sig, await hmac(real, 'adm.' + exp)))
    fail('Your admin session has expired. Please sign in again.');
}

const COLS = [
  ['Reference', 'ref'], ['Submitted At', 'submitted_at'], ['Status', 'status'], ['Course Code', 'course_code'],
  ['Course Title', 'course_title'], ['Programme', 'programme'], ['Department', 'department'], ['Department (on form)', 'form_department'],
  ['School', 'school'], ['Academic Year', 'academic_year'], ['Semester', 'semester'], ['Level', 'level'], ['Lecturer', 'lecturer'],
  ['Lecturer Email', 'lecturer_email'], ['Topics', 'topics'], ['Questions', 'questions'], ['HoD Moderated Unit', 'hod_unit'],
  ['HoD Moderated Questions', 'hod_questions'], ['Original File Name', 'original_file_name'], ['Stored File Name', 'stored_file_name'],
  ['File ID', 'file_key'], ['Marking Guide Answers', 'guide_answers'], ['Marking Guide File Name', 'guide_file_name'],
  ['Marking Guide Stored Name', 'guide_stored_name'], ['Marking Guide File ID', 'guide_key']
];
async function adminList(env, token) {
  await checkAdmin(env, token);
  const { results } = await env.DB.prepare('SELECT * FROM submissions ORDER BY submitted_utc DESC').all();
  return {
    rows: results.map(r => Object.fromEntries(COLS.map(([h, c]) => [h, r[c] == null ? '' : r[c]]))),
    storage: 'Cloudflare'
  };
}

async function adminDownload(env, token, key) {
  await checkAdmin(env, token);
  key = String(key || '');
  if (!/^(forms|guides)\/KIU-QSF-[\d-]+\.docx$/.test(key)) fail('That file is not part of the submissions.');
  const obj = await env.FILES.get(key);
  if (!obj) fail('That file could not be found.');
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return { name: (obj.customMetadata && obj.customMetadata.name) || key.split('/').pop(), mime: DOCX_MIME, base64: bytesToB64(bytes) };
}
