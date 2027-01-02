const express = require("express");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { db, hashPassword, defaultExamId } = require("./db");

const app = express();
app.use(express.json());

const MAX_TRIES = 5;
const LOCK_TIME = 5 * 60 * 1000;
const VIOLATION_COOLDOWN_MS = 4000; // ek hi ghatna (tab + fullscreen) ko do baar na gino
const fails = new Map(); // galat login ki ginti

const NON_VIOLATIONS = new Set(["Wapas aaya", "Fullscreen on", "Chehra wapas theek"]);
const isViolation = (what) => {
  const clean = String(what || "").trim();
  return clean.length > 0 && !NON_VIOLATIONS.has(clean);
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;
function formatIST(value = Date.now()) {
  if (typeof value === "string" && !ISO_TIME.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? "");
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }) + " IST";
}

const getExam = (id) => db.prepare("SELECT * FROM exams WHERE id = ?").get(Number(id));

const addQuestion = (examId, text, options, answer) =>
  db.prepare("INSERT INTO questions (exam_id, text, options, answer) VALUES (?, ?, ?, ?)")
    .run(Number(examId), text, JSON.stringify(options), answer);

const getQuestions = (examId) =>
  db.prepare("SELECT * FROM questions WHERE exam_id = ? ORDER BY id").all(Number(examId))
    .map((q) => ({ ...q, options: JSON.parse(q.options) }));

const getTotalQuestionsCount = () => db.prepare("SELECT COUNT(*) as c FROM questions").get().c;

if (getTotalQuestionsCount() === 0) {
  addQuestion(defaultExamId, "2 + 2 = ?", ["3", "4", "5"], "4");
  addQuestion(defaultExamId, "JS mein constant kaise banate hain?", ["var", "let", "const"], "const");
}

const getAttempt = (name, examId) =>
  db.prepare("SELECT * FROM attempts WHERE username = ? AND exam_id = ?").get(name, Number(examId));
const isLate = (a) => Date.now() > a.ends + 5000;

function gradeAttempt(examId, answersObj) {
  const questions = getQuestions(examId);
  const score = questions.filter((q) => answersObj[q.id] === q.answer).length;
  return { score, total: questions.length };
}

function getAttemptStatus(attempt) {
  if (!attempt) return "shuru nahi hua";
  if (attempt.score === null) return "chal raha hai";
  return attempt.auto_submitted ? "auto-submit" : "submit ho gaya";
}

app.post("/api/login", (req, res) => {
  const username = String(req.body?.username || "");
  const password = String(req.body?.password || "");

  let record = fails.get(username);
  if (record && Date.now() > record.until) {
    fails.delete(username);
    record = undefined;
  }
  if (record && record.count >= MAX_TRIES) {
    return res.status(429).json({ error: "Bahut galat koshish. 5 minute baad aana" });
  }

  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || hashPassword(password, user.salt) !== user.hash) {
    fails.set(username, { count: (record?.count || 0) + 1, until: Date.now() + LOCK_TIME });
    return res.status(401).json({ error: "Naam ya password galat hai" });
  }

  fails.delete(username);
  const token = randomUUID();
  db.prepare("INSERT INTO tokens VALUES (?, ?, ?)")
    .run(token, user.username, Date.now() + 8 * 60 * 60 * 1000);
  res.json({ token, role: user.role });
});

app.use("/api", (req, res, next) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  req.user = db.prepare(`SELECT users.username, users.role FROM tokens
    JOIN users ON users.username = tokens.username
    WHERE token = ? AND expires > ?`).get(token, Date.now());
  if (!req.user) return res.status(401).json({ error: "Pehle login karo" });
  next();
});

// ---- student exams ----
app.get("/api/exams", (req, res) => {
  const exams = db.prepare("SELECT * FROM exams WHERE active = 1 ORDER BY id").all();
  const list = exams.map((ex) => {
    const questionCount = db.prepare("SELECT COUNT(*) as c FROM questions WHERE exam_id = ?").get(ex.id).c;
    const attempt = getAttempt(req.user.username, ex.id);
    return {
      id: ex.id,
      title: ex.title,
      duration_minutes: ex.duration_minutes,
      violation_limit: ex.violation_limit,
      questionCount,
      status: getAttemptStatus(attempt),
      score: attempt ? attempt.score : null,
      total: questionCount,
      autoSubmitted: Boolean(attempt?.auto_submitted),
      timeLeft: attempt ? Math.max(0, Math.ceil((attempt.ends - Date.now()) / 1000)) : null,
    };
  });
  res.json(list);
});

app.get("/api/questions", (req, res) => {
  const examId = Number(req.query.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });
  const attempt = getAttempt(req.user.username, examId);
  if (req.user.role !== "admin") {
    if (!exam.active && !attempt) {
      return res.status(403).json({ error: "Yeh exam band hai" });
    }
    if (!attempt) {
      return res.status(403).json({ error: "Pehle exam shuru karo" });
    }
  }
  res.json(getQuestions(examId).map(({ answer, ...rest }) => rest));
});

app.post("/api/start", (req, res) => {
  const name = req.user.username;
  const examId = Number(req.body?.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });

  let a = getAttempt(name, examId);
  if (!a) {
    if (!exam.active) return res.status(403).json({ error: "Yeh exam band hai" });
    const ends = Date.now() + exam.duration_minutes * 60 * 1000;
    db.prepare(`
      INSERT INTO attempts (username, exam_id, ends, score, answers, violation_count, auto_submitted, last_violation_at)
      VALUES (?, ?, ?, NULL, '{}', 0, 0, 0)
    `).run(name, examId, ends);
    a = getAttempt(name, examId);
  }

  const total = getQuestions(examId).length;
  res.json({
    examId,
    title: exam.title,
    duration_minutes: exam.duration_minutes,
    violationLimit: exam.violation_limit,
    violationCount: a.violation_count || 0,
    timeLeft: Math.max(0, Math.ceil((a.ends - Date.now()) / 1000)),
    answers: JSON.parse(a.answers || "{}"),
    result: a.score === null ? null : { score: a.score, total, autoSubmitted: Boolean(a.auto_submitted) },
  });
});

app.post("/api/save", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const a = getAttempt(req.user.username, examId);
  if (!a || a.score !== null || isLate(a)) return res.status(400).json({ saved: false });
  db.prepare("UPDATE attempts SET answers = ? WHERE username = ? AND exam_id = ?")
    .run(JSON.stringify(req.body?.answers || {}), a.username, examId);
  res.json({ saved: true });
});

app.post("/api/submit", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const a = getAttempt(req.user.username, examId);
  if (!a) return res.status(400).json({ error: "Exam shuru nahi hua" });
  const total = getQuestions(examId).length;
  let score = a.score;
  if (score === null) {
    const answers = isLate(a) ? JSON.parse(a.answers || "{}") : req.body?.answers || {};
    score = gradeAttempt(examId, answers).score;
    db.prepare("UPDATE attempts SET score = ? WHERE username = ? AND exam_id = ?")
      .run(score, a.username, examId);
  }
  res.json({ score, total, autoSubmitted: Boolean(a.auto_submitted) });
});

app.post("/api/event", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(400).json({ error: "Exam nahi mila" });

  const what = String(req.body?.what || "").trim();
  db.prepare("INSERT INTO logs (username, exam_id, what, time) VALUES (?, ?, ?, ?)")
    .run(req.user.username, examId, what, formatIST());

  const a = getAttempt(req.user.username, examId);
  const limit = Number(exam.violation_limit || 0);
  if (!a || a.score !== null) {
    return res.json({ saved: true, counted: false, violations: a?.violation_count || 0, limit, autoSubmitted: Boolean(a?.auto_submitted) });
  }

  const now = Date.now();
  const violation = isViolation(what);
  const cooledDown = now - (a.last_violation_at || 0) >= VIOLATION_COOLDOWN_MS;
  let count = a.violation_count || 0;
  let counted = false;
  let result = null;
  let autoSubmitted = false;

  if (violation && cooledDown && limit > 0) {
    count += 1;
    counted = true;
    db.prepare("UPDATE attempts SET violation_count = ?, last_violation_at = ? WHERE username = ? AND exam_id = ?")
      .run(count, now, a.username, examId);

    if (count >= limit) {
      const savedAnswers = JSON.parse(a.answers || "{}");
      const graded = gradeAttempt(examId, savedAnswers);
      db.prepare("UPDATE attempts SET score = ?, auto_submitted = 1 WHERE username = ? AND exam_id = ?")
        .run(graded.score, a.username, examId);
      autoSubmitted = true;
      result = { score: graded.score, total: graded.total, autoSubmitted: true };
    }
  }

  res.json({
    saved: true,
    counted,
    violations: count,
    limit,
    remaining: limit > 0 ? Math.max(0, limit - count) : null,
    autoSubmitted,
    result,
  });
});

// ---- admin middleware ----
app.use("/api/admin", (req, res, next) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sirf admin" });
  next();
});

// ---- admin exams ----
app.get("/api/admin/exams", (req, res) => {
  const exams = db.prepare("SELECT * FROM exams ORDER BY id").all();
  res.json(exams.map((ex) => ({
    ...ex,
    questionCount: db.prepare("SELECT COUNT(*) as c FROM questions WHERE exam_id = ?").get(ex.id).c,
    attemptCount: db.prepare("SELECT COUNT(*) as c FROM attempts WHERE exam_id = ?").get(ex.id).c,
  })));
});

app.post("/api/admin/exams", (req, res) => {
  const title = String(req.body?.title || "").trim();
  const duration = Number(req.body?.duration_minutes);
  const active = req.body?.active === undefined ? 1 : (req.body.active ? 1 : 0);
  const violationLimit = req.body?.violation_limit === undefined ? 5 : Number(req.body.violation_limit);

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  const info = db.prepare("INSERT INTO exams (title, duration_minutes, active, violation_limit) VALUES (?, ?, ?, ?)")
    .run(title, duration, active, violationLimit);
  res.json({ done: true, id: Number(info.lastInsertRowid) });
});

app.post("/api/admin/exams/update", (req, res) => {
  const id = Number(req.body?.id);
  const existing = getExam(id);
  if (!existing) return res.status(404).json({ error: "Exam nahi mila" });

  const title = req.body?.title === undefined ? existing.title : String(req.body.title).trim();
  const duration = req.body?.duration_minutes === undefined ? existing.duration_minutes : Number(req.body.duration_minutes);
  const active = req.body?.active === undefined ? existing.active : (req.body.active ? 1 : 0);
  const violationLimit = req.body?.violation_limit === undefined ? existing.violation_limit : Number(req.body.violation_limit);

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  db.prepare("UPDATE exams SET title = ?, duration_minutes = ?, active = ?, violation_limit = ? WHERE id = ?")
    .run(title, duration, active, violationLimit, id);
  res.json({ done: true });
});

// ---- admin report & reset ----
app.get("/api/admin/report", (req, res) => {
  const examId = Number(req.query.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });

  const users = db.prepare("SELECT username FROM users WHERE role = 'student'").all();
  const attempts = db.prepare("SELECT username, score, violation_count, auto_submitted FROM attempts WHERE exam_id = ?").all(examId);
  const rawEvents = db.prepare("SELECT * FROM logs WHERE exam_id = ? ORDER BY id DESC").all(examId);
  const totalQuestions = getQuestions(examId).length;

  const attemptMap = new Map(attempts.map((a) => [a.username, a]));
  const eventsByUser = new Map();
  const events = rawEvents.map((e) => {
    const item = { ...e, time: formatIST(e.time), isViolation: isViolation(e.what) };
    if (!eventsByUser.has(e.username)) eventsByUser.set(e.username, []);
    eventsByUser.get(e.username).push(item);
    return item;
  });

  const names = new Set([
    ...users.map((u) => u.username),
    ...attempts.map((a) => a.username),
    ...rawEvents.map((e) => e.username),
  ]);

  const students = [...names].map((username) => {
    const attempt = attemptMap.get(username);
    const userLogs = eventsByUser.get(username) || [];
    const attemptViolations = attempt ? (attempt.violation_count || 0) : 0;
    const totalViolationLogs = userLogs.filter((e) => e.isViolation).length;
    return {
      username,
      score: attempt ? attempt.score : null,
      total: totalQuestions,
      // Report aur CSV mein wahi ginti jo auto-submit ke liye use hoti hai
      violations: attemptViolations,
      attemptViolations,
      totalViolationLogs,
      autoSubmitted: Boolean(attempt?.auto_submitted),
      status: getAttemptStatus(attempt),
      logs: userLogs,
    };
  });

  res.json({ exam, results: attempts, events, students, totalQuestions });
});

app.post("/api/admin/reset", (req, res) => {
  const username = String(req.body?.username || "");
  const examId = Number(req.body?.examId || defaultExamId);
  // Sirf attempt delete hota hai (ginti 0 ho jati hai); purane logs safe rehte hain
  db.prepare("DELETE FROM attempts WHERE username = ? AND exam_id = ?").run(username, examId);
  res.json({ done: true });
});

// ---- admin questions ----
app.get("/api/admin/questions", (req, res) => {
  const examId = Number(req.query.examId || defaultExamId);
  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  res.json(getQuestions(examId));
});

app.post("/api/admin/questions", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  const text = String(req.body?.text || "").trim();
  const options = (Array.isArray(req.body?.options) ? req.body.options : [])
    .map((o) => String(o).trim()).filter(Boolean);
  const answer = String(req.body?.answer || "").trim();

  if (!text || options.length < 2 || new Set(options).size !== options.length || !options.includes(answer)) {
    return res.status(400).json({ error: "Question, 2 alag options aur sahi jawab zaroori hai" });
  }
  addQuestion(examId, text, options, answer);
  res.json({ done: true });
});

app.post("/api/admin/questions/delete", (req, res) => {
  db.prepare("DELETE FROM questions WHERE id = ?").run(Number(req.body?.id));
  res.json({ done: true });
});

// ---- admin se students ----
app.get("/api/admin/users", (req, res) => {
  res.json(db.prepare("SELECT username FROM users WHERE role = 'student'").all());
});

app.post("/api/admin/users", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!/^[a-z0-9_.-]{3,30}$/i.test(username) || password.length < 8) {
    return res.status(400).json({ error: "Naam 3+ akshar (bina space), password 8+ akshar" });
  }
  if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
    return res.status(400).json({ error: "Yeh naam pehle se hai" });
  }
  const salt = randomUUID();
  db.prepare("INSERT INTO users VALUES (?, ?, ?, 'student')")
    .run(username, salt, hashPassword(password, salt));
  res.json({ done: true });
});

app.post("/api/admin/users/delete", (req, res) => {
  const name = String(req.body?.username || "");
  const user = db.prepare("SELECT role FROM users WHERE username = ?").get(name);
  if (user?.role !== "student") return res.status(400).json({ error: "Student nahi mila" });
  for (const table of ["tokens", "attempts", "users"]) {
    db.prepare(`DELETE FROM ${table} WHERE username = ?`).run(name);
  }
  res.json({ done: true });
});

// build kiya hua frontend isi server se dikhao
app.use(express.static(path.join(__dirname, "../frontend/dist")));

const PORT = Number(process.env.PORT) || 5000;
app.listen(PORT, (error) => {
  if (error) throw error;
  console.log(`Server: http://localhost:${PORT}`);
});
