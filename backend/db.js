const { DatabaseSync } = require("node:sqlite");
const { scryptSync, randomUUID } = require("node:crypto");

const db = new DatabaseSync(process.env.DB_PATH || "exam.db");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT, user_id TEXT, batch_id INTEGER);
  CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, username TEXT, expires INTEGER);
  CREATE TABLE IF NOT EXISTS batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attempts (username TEXT PRIMARY KEY, ends INTEGER, score INTEGER, answers TEXT);
  CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, username TEXT, what TEXT, time TEXT, user_id TEXT);
  CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, options TEXT, answer TEXT);
  CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    violation_limit INTEGER NOT NULL DEFAULT 5,
    question_limit INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS camera_checks (
    username TEXT NOT NULL,
    exam_id INTEGER NOT NULL,
    camera_ok INTEGER NOT NULL DEFAULT 0,
    face_ok INTEGER NOT NULL DEFAULT 0,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (username, exam_id)
  );
  CREATE TABLE IF NOT EXISTS camera_exemptions (
    username TEXT NOT NULL,
    exam_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    PRIMARY KEY (username, exam_id)
  );
  CREATE TABLE IF NOT EXISTS parent_consents (
    username TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    parent_name TEXT NOT NULL,
    method TEXT NOT NULL,
    consent_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    recorded_by TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    revoked_by TEXT,
    revoked_at TEXT,
    revoke_reason TEXT
  );
  CREATE TABLE IF NOT EXISTS face_profiles (
    username TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    embeddings_json TEXT NOT NULL,
    sample_count INTEGER NOT NULL,
    registered_by TEXT NOT NULL,
    consent_confirmed INTEGER NOT NULL DEFAULT 1,
    registered_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS face_challenges (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    exam_id INTEGER NOT NULL,
    steps_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS face_verifications (
    username TEXT NOT NULL,
    exam_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    similarity REAL,
    reason TEXT,
    snapshot_id INTEGER,
    reviewed_by TEXT,
    reviewed_at TEXT,
    review_note TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (username, exam_id)
  );
  CREATE TABLE IF NOT EXISTS face_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    user_id TEXT NOT NULL,
    exam_id INTEGER NOT NULL,
    log_id INTEGER,
    kind TEXT NOT NULL,
    similarity REAL,
    reason TEXT,
    file_name TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by TEXT,
    reviewed_at TEXT,
    review_note TEXT,
    created_at TEXT NOT NULL
  );
`);

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function migrate() {
  db.exec("BEGIN");
  try {
    let defaultExam = db.prepare("SELECT id FROM exams WHERE title = 'JavaScript Test' ORDER BY id LIMIT 1").get();
    if (!defaultExam) {
      defaultExam = db.prepare("SELECT id FROM exams ORDER BY id LIMIT 1").get();
    }
    if (!defaultExam) {
      const info = db
        .prepare("INSERT INTO exams (title, duration_minutes, active, violation_limit) VALUES ('JavaScript Test', 5, 1, 5)")
        .run();
      defaultExam = { id: Number(info.lastInsertRowid) };
    }
    const defaultExamId = Number(defaultExam.id);

    if (!hasColumn("exams", "violation_limit")) {
      db.exec("ALTER TABLE exams ADD COLUMN violation_limit INTEGER NOT NULL DEFAULT 5");
    }
    if (!hasColumn("exams", "question_limit")) {
      db.exec("ALTER TABLE exams ADD COLUMN question_limit INTEGER NOT NULL DEFAULT 0");
    }
    if (!hasColumn("exams", "batch_id")) {
      db.exec("ALTER TABLE exams ADD COLUMN batch_id INTEGER");
    }

    if (!hasColumn("questions", "exam_id")) {
      db.exec("ALTER TABLE questions ADD COLUMN exam_id INTEGER");
    }
    db.prepare("UPDATE questions SET exam_id = ? WHERE exam_id IS NULL").run(defaultExamId);

    if (!hasColumn("users", "user_id")) {
      db.exec("ALTER TABLE users ADD COLUMN user_id TEXT");
    }
    if (!hasColumn("users", "batch_id")) {
      db.exec("ALTER TABLE users ADD COLUMN batch_id INTEGER");
    }
    const usersWithoutId = db.prepare("SELECT username FROM users WHERE user_id IS NULL OR user_id = ''").all();
    const setUserId = db.prepare("UPDATE users SET user_id = ? WHERE username = ?");
    for (const u of usersWithoutId) {
      setUserId.run(randomUUID(), u.username);
    }

    if (!hasColumn("logs", "exam_id")) {
      db.exec("ALTER TABLE logs ADD COLUMN exam_id INTEGER");
    }
    db.prepare("UPDATE logs SET exam_id = ? WHERE exam_id IS NULL").run(defaultExamId);

    const addedLogUserId = !hasColumn("logs", "user_id");
    if (addedLogUserId) {
      db.exec("ALTER TABLE logs ADD COLUMN user_id TEXT");
      // Sirf pehli baar migration par existing active users ke purane logs unke user_id se jodo
      db.exec(`
        UPDATE logs
        SET user_id = (SELECT users.user_id FROM users WHERE users.username = logs.username)
        WHERE user_id IS NULL
      `);
    }

    if (!hasColumn("attempts", "exam_id")) {
      db.exec(`
        CREATE TABLE attempts_new (
          username TEXT NOT NULL,
          exam_id INTEGER NOT NULL,
          ends INTEGER,
          score INTEGER,
          answers TEXT,
          violation_count INTEGER NOT NULL DEFAULT 0,
          auto_submitted INTEGER NOT NULL DEFAULT 0,
          last_violation_at INTEGER NOT NULL DEFAULT 0,
          question_order TEXT,
          question_snapshot TEXT,
          face_mismatch_streak INTEGER NOT NULL DEFAULT 0,
          pending_snapshot_token TEXT,
          pending_snapshot_expires INTEGER,
          pending_snapshot_log_id INTEGER,
          pending_snapshot_similarity REAL,
          PRIMARY KEY (username, exam_id)
        );
      `);
      db.prepare(`
        INSERT INTO attempts_new (username, exam_id, ends, score, answers)
        SELECT username, ?, ends, score, answers FROM attempts
      `).run(defaultExamId);
      db.exec("DROP TABLE attempts; ALTER TABLE attempts_new RENAME TO attempts;");
    } else {
      if (!hasColumn("attempts", "violation_count")) {
        db.exec("ALTER TABLE attempts ADD COLUMN violation_count INTEGER NOT NULL DEFAULT 0");
      }
      if (!hasColumn("attempts", "auto_submitted")) {
        db.exec("ALTER TABLE attempts ADD COLUMN auto_submitted INTEGER NOT NULL DEFAULT 0");
      }
      if (!hasColumn("attempts", "last_violation_at")) {
        db.exec("ALTER TABLE attempts ADD COLUMN last_violation_at INTEGER NOT NULL DEFAULT 0");
      }
      if (!hasColumn("attempts", "question_order")) {
        db.exec("ALTER TABLE attempts ADD COLUMN question_order TEXT");
      }
      if (!hasColumn("attempts", "question_snapshot")) {
        db.exec("ALTER TABLE attempts ADD COLUMN question_snapshot TEXT");
      }
      if (!hasColumn("attempts", "face_mismatch_streak")) {
        db.exec("ALTER TABLE attempts ADD COLUMN face_mismatch_streak INTEGER NOT NULL DEFAULT 0");
      }
      if (!hasColumn("attempts", "pending_snapshot_token")) {
        db.exec("ALTER TABLE attempts ADD COLUMN pending_snapshot_token TEXT");
      }
      if (!hasColumn("attempts", "pending_snapshot_expires")) {
        db.exec("ALTER TABLE attempts ADD COLUMN pending_snapshot_expires INTEGER");
      }
      if (!hasColumn("attempts", "pending_snapshot_log_id")) {
        db.exec("ALTER TABLE attempts ADD COLUMN pending_snapshot_log_id INTEGER");
      }
      if (!hasColumn("attempts", "pending_snapshot_similarity")) {
        db.exec("ALTER TABLE attempts ADD COLUMN pending_snapshot_similarity REAL");
      }
    }

    db.exec("COMMIT");
    return defaultExamId;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const defaultExamId = migrate();

const hashPassword = (password, salt) => scryptSync(password, salt, 32).toString("hex");

// server ki settings se users banao (password code mein nahi likhte)
function seedUser(username, password, role) {
  if (!username || !password) return;
  const existing = db.prepare("SELECT user_id, batch_id FROM users WHERE username = ?").get(username);
  const userId = existing?.user_id || randomUUID();
  const batchId = existing?.batch_id ?? null;
  const salt = randomUUID();
  db.prepare("INSERT OR REPLACE INTO users (username, salt, hash, role, user_id, batch_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run(username, salt, hashPassword(password, salt), role, userId, batchId);
}
seedUser(process.env.ADMIN_USER, process.env.ADMIN_PASS, "admin");
seedUser(process.env.DEMO_USER, process.env.DEMO_PASS, "student");

module.exports = { db, hashPassword, defaultExamId };
