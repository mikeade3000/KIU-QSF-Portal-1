-- One row per QSF submission (replaces the "KIU QSF Submissions Log" Google Sheet)
CREATE TABLE IF NOT EXISTS submissions (
  ref                 TEXT PRIMARY KEY,         -- e.g. KIU-QSF-20261220-101500-4821
  submitted_at        TEXT NOT NULL,            -- Kampala time, "yyyy-MM-dd HH:mm"
  submitted_utc       TEXT NOT NULL,            -- ISO timestamp, used for sorting
  status              TEXT NOT NULL,            -- Latest | Superseded
  course_code         TEXT, course_title TEXT, programme TEXT,
  department          TEXT,                     -- department selected by the lecturer
  form_department     TEXT,                     -- department written in Section A of the form
  school              TEXT, academic_year TEXT, semester TEXT, level TEXT,
  lecturer            TEXT, lecturer_email TEXT,
  topics              INTEGER, questions INTEGER,
  hod_unit            TEXT, hod_questions TEXT,
  original_file_name  TEXT, stored_file_name TEXT, file_key TEXT,     -- R2 key of the form
  guide_answers       INTEGER, guide_file_name TEXT, guide_stored_name TEXT, guide_key TEXT,  -- R2 key of the marking guide
  dedupe_key          TEXT                      -- course code | academic year | semester
);
CREATE INDEX IF NOT EXISTS idx_submissions_dedupe ON submissions (dedupe_key, status);
CREATE INDEX IF NOT EXISTS idx_submissions_time ON submissions (submitted_utc);
