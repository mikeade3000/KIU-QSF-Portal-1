# KIU QSF Portal on Cloudflare

The same portal (verify → marking guide → department → HoD boxes → submit, plus the Admin tab),
running on Cloudflare instead of Google Apps Script:

| Piece | Google Apps Script (old) | Cloudflare (new) |
|---|---|---|
| Page | `Index` HTML file | `../index.html`, served as a static asset |
| Server code | `Code.gs` | `src/worker.js` (a Worker, `POST /api`) |
| Submitted files | Drive folder "KIU QSF Submissions" | R2 bucket `kiu-qsf-files` (`forms/…`, `guides/…`) |
| Submission log | Google Sheet | D1 database `kiu-qsf-db`, table `submissions` |
| Admin password | Script property `ADMIN_PASSWORD` | Worker secret `ADMIN_PASSWORD` |

The page talks to `/api` with the same `{"action", "args"}` requests as before, so the checks,
receipts, admin list, downloads and CSV all work the same. ZIP downloads are now built in the
browser one file at a time, so any number of submissions can be downloaded together.

## First deployment (once)

Needs Node.js 18+ and a Cloudflare account with **R2 enabled** (Dashboard → R2 → enable/purchase the
free plan once).

```bash
cd cloudflare
npm install
npx wrangler login                          # or set CLOUDFLARE_API_TOKEN
npx wrangler d1 create kiu-qsf-db           # copy the printed database_id into wrangler.jsonc
npx wrangler r2 bucket create kiu-qsf-files
npm run db:migrate                          # creates the submissions table in D1
npx wrangler secret put ADMIN_PASSWORD      # type the admin password when asked
npm run deploy                              # prints https://kiu-qsf-portal.<your-subdomain>.workers.dev
```

If your workers.dev subdomain is not `mikeade3000`, update `WORKER_API_URL` in `../index.html`
(used only when the page is opened from GitHub Pages or a downloaded copy).

An API token for `CLOUDFLARE_API_TOKEN` needs: Account → Workers Scripts: Edit, D1: Edit,
Workers R2 Storage: Edit, Account Settings: Read; User → Memberships: Read.

## Updating later

Edit `../index.html` or `src/worker.js`, then `npm run deploy`. The link stays the same.
Change the admin password any time with `npx wrangler secret put ADMIN_PASSWORD`
(this also signs out admins who are signed in).

## Running it on your own computer

```bash
npm install
echo "ADMIN_PASSWORD=choose-one" > .dev.vars
npm run db:migrate:local
npm run dev                                 # http://127.0.0.1:8787
```

## Rules enforced by the server

Department is one of the three SOMAC departments; at least 1 complete topic; at least 500 questions;
marking-guide answers equal the number of questions; both files are real .docx files under 15 MB;
both HoD boxes ticked. A new submission for the same Course Code + Academic Year + Semester marks
the earlier one "Superseded" (both are kept).
