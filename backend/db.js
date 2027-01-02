const { DatabaseSync } = require("node:sqlite");
const { scryptSync, randomUUID } = require("node:crypto");

const db = new DatabaseSync(process.env.DB_PATH || "exam.db");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT);
  CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, username TEXT, expires INTEGER);
  CREATE TABLE IF NOT EXISTS attempts (username TEXT PRIMARY KEY, ends INTEGER, score INTEGER, answers TEXT);
  CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, username TEXT, what TEXT, time TEXT);
  CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, options TEXT, answer TEXT);
  CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    violation_limit INTEGER NOT NULL DEFAULT 5,
    question_limit INTEGER NOT NULL DEFAULT 0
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

    if (!hasColumn("questions", "exam_id")) {
      db.exec("ALTER TABLE questions ADD COLUMN exam_id INTEGER");
    }
    db.prepare("UPDATE questions SET exam_id = ? WHERE exam_id IS NULL").run(defaultExamId);

    if (!hasColumn("logs", "exam_id")) {
      db.exec("ALTER TABLE logs ADD COLUMN exam_id INTEGER");
    }
    db.prepare("UPDATE logs SET exam_id = ? WHERE exam_id IS NULL").run(defaultExamId);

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
  const salt = randomUUID();
  db.prepare("INSERT OR REPLACE INTO users VALUES (?, ?, ?, ?)")
    .run(username, salt, hashPassword(password, salt), role);
}
seedUser(process.env.ADMIN_USER, process.env.ADMIN_PASS, "admin");
seedUser(process.env.DEMO_USER, process.env.DEMO_PASS, "student");

module.exports = { db, hashPassword, defaultExamId };
