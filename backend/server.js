const express = require("express");
const path = require("node:path");
const { randomUUID, randomInt } = require("node:crypto");
const { db, hashPassword, defaultExamId } = require("./db");

const app = express();
if (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true") {
  app.set("trust proxy", 1);
}
app.use(express.json());

const MAX_TRIES = 5;
const LOCK_TIME = 5 * 60 * 1000;
const VIOLATION_COOLDOWN_MS = 4000; // ek hi ghatna (tab + fullscreen) ko do baar na gino
const EXPIRE_SWEEP_MS = 30 * 1000;
const CAMERA_CHECK_TTL_MS = 2 * 60 * 1000; // start se pehle 2 min ke andar live camera + face check valid
const fails = new Map(); // galat login ki ginti (naam + IP)

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

function getFailKey(username, req) {
  return `${username}\0${getClientIp(req)}`;
}

function cleanupExpiredFails(now = Date.now()) {
  for (const [k, v] of fails) {
    if (now > v.until) fails.delete(k);
  }
}

const NON_VIOLATIONS = new Set(["Wapas aaya", "Fullscreen on", "Chehra wapas theek"]);
const NON_VIOLATION_PREFIXES = [
  "Camera chhoot di gayi",
  "Camera chhoot hatai gayi",
  "Parent consent darj",
  "Parent consent wapas",
];
const isViolation = (what) => {
  const clean = String(what || "").trim();
  if (!clean || NON_VIOLATIONS.has(clean)) return false;
  return !NON_VIOLATION_PREFIXES.some((prefix) => clean.startsWith(prefix));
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
const getCameraExemption = (name, examId) =>
  db.prepare("SELECT * FROM camera_exemptions WHERE username = ? AND exam_id = ?").get(name, Number(examId));
const getParentConsentRow = (name) =>
  db.prepare("SELECT * FROM parent_consents WHERE username = ?").get(name);
function getParentConsentInfo(user) {
  if (!user) return { ok: false, status: "missing", record: null };
  if (user.role === "admin") return { ok: true, status: "active", record: null };
  const row = getParentConsentRow(user.username);
  if (!row || (user.user_id && row.user_id !== user.user_id)) {
    return { ok: false, status: "missing", record: null };
  }
  return {
    ok: row.status === "active",
    status: row.status === "active" ? "active" : "revoked",
    record: row,
  };
}
function isValidIsoDate(value) {
  const s = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const getCameraCheck = (name, examId) =>
  db.prepare("SELECT * FROM camera_checks WHERE username = ? AND exam_id = ?").get(name, Number(examId));
const hasValidCameraCheck = (name, examId) => {
  const check = getCameraCheck(name, examId);
  return Boolean(
    check &&
    check.camera_ok === 1 &&
    check.face_ok === 1 &&
    Date.now() - Number(check.checked_at || 0) <= CAMERA_CHECK_TTL_MS
  );
};
const isLate = (a) => Date.now() > a.ends + 5000;

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getEffectiveQuestionCount(bankCount, questionLimit) {
  const limit = Number(questionLimit || 0);
  return limit > 0 ? Math.min(limit, bankCount) : bankCount;
}

function buildQuestionOrderAndSnapshot(examId, questionLimit) {
  const questions = getQuestions(examId);
  const shuffled = shuffle(questions);
  const limit = getEffectiveQuestionCount(shuffled.length, questionLimit);
  const snapshot = shuffled.slice(0, limit).map((q) => ({
    id: q.id,
    text: q.text,
    options: shuffle(q.options),
    answer: q.answer,
  }));
  const order = snapshot.map((q) => ({ id: q.id, options: q.options }));
  return { order, snapshot };
}

function parseJsonArray(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getAttemptQuestions(examId, attempt) {
  // Attempt ke saath save kiya hua frozen snapshot pehle use karo
  const snapshot = parseJsonArray(attempt?.question_snapshot);
  if (snapshot) {
    return snapshot.map((q) => ({
      id: Number(q.id),
      exam_id: Number(examId),
      text: q.text,
      options: Array.isArray(q.options) ? q.options : [],
      answer: q.answer,
    }));
  }

  // Purane attempts (sirf question_order wale ya dono NULL) ke liye fallback
  const all = getQuestions(examId);
  const order = parseJsonArray(attempt?.question_order);
  if (!order) return all;

  const byId = new Map(all.map((q) => [q.id, q]));
  const ordered = [];
  for (const entry of order) {
    const q = byId.get(Number(entry?.id));
    if (!q) continue;
    const options = Array.isArray(entry.options) ? entry.options : q.options;
    ordered.push({ ...q, options });
  }
  return ordered;
}

function getAttemptTotal(examId, attempt, bankCount, questionLimit) {
  if (attempt) return getAttemptQuestions(examId, attempt).length;
  return getEffectiveQuestionCount(bankCount, questionLimit);
}

function gradeAttempt(examId, answersObj, attempt) {
  const questions = getAttemptQuestions(examId, attempt);
  const safeAnswers = answersObj && typeof answersObj === "object" ? answersObj : {};
  const score = questions.filter((q) => safeAnswers[q.id] === q.answer).length;
  return { score, total: questions.length };
}

function finalizeAttemptIfExpired(attempt) {
  if (!attempt || attempt.score !== null || !isLate(attempt)) return attempt;
  const savedAnswers = JSON.parse(attempt.answers || "{}");
  const graded = gradeAttempt(attempt.exam_id, savedAnswers, attempt);
  db.prepare("UPDATE attempts SET score = ? WHERE username = ? AND exam_id = ? AND score IS NULL")
    .run(graded.score, attempt.username, attempt.exam_id);
  return getAttempt(attempt.username, attempt.exam_id);
}

function finalizeAllExpiredAttempts() {
  const expired = db
    .prepare("SELECT * FROM attempts WHERE score IS NULL AND ends + 5000 < ?")
    .all(Date.now());
  for (const attempt of expired) {
    finalizeAttemptIfExpired(attempt);
  }
}

finalizeAllExpiredAttempts();
setInterval(finalizeAllExpiredAttempts, EXPIRE_SWEEP_MS).unref();

function getAttemptStatus(attempt) {
  if (!attempt) return "shuru nahi hua";
  if (attempt.score === null) return "chal raha hai";
  return attempt.auto_submitted ? "auto-submit" : "submit ho gaya";
}

app.post("/api/login", (req, res) => {
  const username = String(req.body?.username || "");
  const password = String(req.body?.password || "");
  const now = Date.now();
  cleanupExpiredFails(now);
  const failKey = getFailKey(username, req);

  let record = fails.get(failKey);
  if (record && now > record.until) {
    fails.delete(failKey);
    record = undefined;
  }
  if (record && record.count >= MAX_TRIES) {
    return res.status(429).json({ error: "Bahut galat koshish. 5 minute baad aana" });
  }

  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || hashPassword(password, user.salt) !== user.hash) {
    fails.set(failKey, { count: (record?.count || 0) + 1, until: now + LOCK_TIME });
    return res.status(401).json({ error: "Naam ya password galat hai" });
  }

  fails.delete(failKey);

  if (user.role === "student") {
    const hadActiveLogin = db
      .prepare("SELECT COUNT(*) as c FROM tokens WHERE username = ? AND expires > ?")
      .get(user.username, now).c > 0;
    // Purana token band karo (attempt aur saved answers safe rehte hain)
    db.prepare("DELETE FROM tokens WHERE username = ?").run(user.username);

    if (hadActiveLogin) {
      const activeAttempts = db
        .prepare("SELECT exam_id FROM attempts WHERE username = ? AND score IS NULL")
        .all(user.username);
      const targetExamIds = activeAttempts.length > 0
        ? activeAttempts.map((a) => a.exam_id)
        : [defaultExamId];
      const insertLog = db.prepare(
        "INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)"
      );
      const logTime = formatIST(now);
      for (const eid of targetExamIds) {
        insertLog.run(user.username, eid, "Doosri jagah se login", logTime, user.user_id);
      }
    }
  }

  const token = randomUUID();
  db.prepare("INSERT INTO tokens VALUES (?, ?, ?)")
    .run(token, user.username, now + 8 * 60 * 60 * 1000);
  res.json({ token, role: user.role });
});

app.use("/api", (req, res, next) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  req.token = token;
  req.user = db.prepare(`SELECT users.username, users.role, users.user_id FROM tokens
    JOIN users ON users.username = tokens.username
    WHERE token = ? AND expires > ?`).get(token, Date.now());
  if (!req.user) return res.status(401).json({ error: "Pehle login karo" });
  next();
});

app.post("/api/logout", (req, res) => {
  db.prepare("DELETE FROM tokens WHERE token = ?").run(req.token);
  res.json({ done: true });
});

// ---- student exams ----
app.get("/api/exams", (req, res) => {
  finalizeAllExpiredAttempts();
  const consent = getParentConsentInfo(req.user);
  const exams = db.prepare("SELECT * FROM exams WHERE active = 1 ORDER BY id").all();
  const list = exams.map((ex) => {
    const bankCount = db.prepare("SELECT COUNT(*) as c FROM questions WHERE exam_id = ?").get(ex.id).c;
    const attempt = getAttempt(req.user.username, ex.id);
    const exemption = getCameraExemption(req.user.username, ex.id);
    const effectiveCount = getAttemptTotal(ex.id, attempt, bankCount, ex.question_limit);
    return {
      id: ex.id,
      title: ex.title,
      duration_minutes: ex.duration_minutes,
      violation_limit: ex.violation_limit,
      question_limit: ex.question_limit || 0,
      bankCount,
      questionCount: effectiveCount,
      cameraExempt: Boolean(exemption),
      cameraExemptReason: exemption?.reason || null,
      parentConsentOk: consent.ok,
      parentConsentStatus: consent.status,
      status: getAttemptStatus(attempt),
      score: attempt ? attempt.score : null,
      total: effectiveCount,
      autoSubmitted: Boolean(attempt?.auto_submitted),
      timeLeft: attempt ? Math.max(0, Math.ceil((attempt.ends - Date.now()) / 1000)) : null,
    };
  });
  res.json(list);
});

app.post("/api/camera-ready", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });
  const attempt = getAttempt(req.user.username, examId);
  if (req.user.role !== "admin" && !exam.active && !attempt) {
    return res.status(403).json({ error: "Yeh exam band hai" });
  }
  const cameraOn = req.body?.cameraOn === true;
  const faceReady = req.body?.faceDetectionReady === true;
  if (!cameraOn || !faceReady) {
    return res.status(400).json({ error: "Camera aur face detection dono chalu hone chahiye" });
  }
  db.prepare(`
    INSERT OR REPLACE INTO camera_checks (username, exam_id, camera_ok, face_ok, checked_at)
    VALUES (?, ?, 1, 1, ?)
  `).run(req.user.username, examId, Date.now());
  res.json({ ready: true, expiresInSec: Math.round(CAMERA_CHECK_TTL_MS / 1000) });
});

app.get("/api/questions", (req, res) => {
  const examId = Number(req.query.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });
  const attempt = finalizeAttemptIfExpired(getAttempt(req.user.username, examId));
  if (req.user.role !== "admin") {
    const consent = getParentConsentInfo(req.user);
    if (!consent.ok) {
      return res.status(403).json({
        error: consent.status === "revoked"
          ? "Parent consent wapas liya gaya hai. Exam abhi nahi khul sakta."
          : "Parent consent zaroori hai. Admin se parent consent darj karwayein.",
      });
    }
    if (!exam.active && !attempt) {
      return res.status(403).json({ error: "Yeh exam band hai" });
    }
    if (!attempt) {
      return res.status(403).json({ error: "Pehle exam shuru karo" });
    }
    return res.json(getAttemptQuestions(examId, attempt).map(({ answer, ...rest }) => rest));
  }
  res.json(getQuestions(examId).map(({ answer, ...rest }) => rest));
});

app.post("/api/start", (req, res) => {
  const name = req.user.username;
  const examId = Number(req.body?.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });

  if (req.user.role !== "admin") {
    const consent = getParentConsentInfo(req.user);
    if (!consent.ok) {
      return res.status(403).json({
        error: consent.status === "revoked"
          ? "Parent consent wapas liya gaya hai. Exam abhi nahi khul sakta."
          : "Parent consent zaroori hai. Admin se parent consent darj karwayein.",
      });
    }
  }

  let a = finalizeAttemptIfExpired(getAttempt(name, examId));
  if (!a) {
    if (!exam.active) return res.status(403).json({ error: "Yeh exam band hai" });
    if (req.user.role !== "admin") {
      const exemption = getCameraExemption(name, examId);
      if (!exemption && !hasValidCameraCheck(name, examId)) {
        return res.status(403).json({
          error: "Exam shuru karne se pehle camera aur face detection chalu karo (ya admin se chhoot lo)",
        });
      }
    }
    const ends = Date.now() + exam.duration_minutes * 60 * 1000;
    const { order, snapshot } = buildQuestionOrderAndSnapshot(examId, exam.question_limit);
    db.prepare(`
      INSERT INTO attempts (username, exam_id, ends, score, answers, violation_count, auto_submitted, last_violation_at, question_order, question_snapshot)
      VALUES (?, ?, ?, NULL, '{}', 0, 0, 0, ?, ?)
    `).run(name, examId, ends, JSON.stringify(order), JSON.stringify(snapshot));
    a = getAttempt(name, examId);
  }

  const total = getAttemptQuestions(examId, a).length;
  res.json({
    examId,
    title: exam.title,
    duration_minutes: exam.duration_minutes,
    violationLimit: exam.violation_limit,
    questionLimit: exam.question_limit || 0,
    total,
    violationCount: a.violation_count || 0,
    timeLeft: Math.max(0, Math.ceil((a.ends - Date.now()) / 1000)),
    answers: JSON.parse(a.answers || "{}"),
    result: a.score === null ? null : { score: a.score, total, autoSubmitted: Boolean(a.auto_submitted) },
  });
});

app.post("/api/save", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const a = finalizeAttemptIfExpired(getAttempt(req.user.username, examId));
  if (!a || a.score !== null || isLate(a)) return res.status(400).json({ saved: false });
  const allowedIds = new Set(getAttemptQuestions(examId, a).map((q) => String(q.id)));
  const rawAnswers = req.body?.answers && typeof req.body.answers === "object" ? req.body.answers : {};
  const filteredAnswers = {};
  for (const [k, v] of Object.entries(rawAnswers)) {
    if (allowedIds.has(String(k))) filteredAnswers[k] = v;
  }
  db.prepare("UPDATE attempts SET answers = ? WHERE username = ? AND exam_id = ?")
    .run(JSON.stringify(filteredAnswers), a.username, examId);
  res.json({ saved: true });
});

app.post("/api/submit", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const a = finalizeAttemptIfExpired(getAttempt(req.user.username, examId));
  if (!a) return res.status(400).json({ error: "Exam shuru nahi hua" });
  const total = getAttemptQuestions(examId, a).length;
  let score = a.score;
  if (score === null) {
    const answers = isLate(a) ? JSON.parse(a.answers || "{}") : req.body?.answers || {};
    score = gradeAttempt(examId, answers, a).score;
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
  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(req.user.username, examId, what, formatIST(), req.user.user_id);

  const a = finalizeAttemptIfExpired(getAttempt(req.user.username, examId));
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

  // Limit 0 par bhi violation count hota rahega; sirf auto-submit band rahega
  if (violation && cooledDown) {
    count += 1;
    counted = true;
    db.prepare("UPDATE attempts SET violation_count = ?, last_violation_at = ? WHERE username = ? AND exam_id = ?")
      .run(count, now, a.username, examId);

    if (limit > 0 && count >= limit) {
      const savedAnswers = JSON.parse(a.answers || "{}");
      const graded = gradeAttempt(examId, savedAnswers, a);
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
  const questionLimit = req.body?.question_limit === undefined ? 0 : Number(req.body.question_limit);

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  if (!Number.isInteger(questionLimit) || questionLimit < 0 || questionLimit > 500) {
    return res.status(400).json({ error: "Question limit 0 se 500 ke beech poora number ho (0 = saare)" });
  }
  const info = db.prepare("INSERT INTO exams (title, duration_minutes, active, violation_limit, question_limit) VALUES (?, ?, ?, ?, ?)")
    .run(title, duration, active, violationLimit, questionLimit);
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
  const questionLimit = req.body?.question_limit === undefined ? (existing.question_limit || 0) : Number(req.body.question_limit);

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  if (!Number.isInteger(questionLimit) || questionLimit < 0 || questionLimit > 500) {
    return res.status(400).json({ error: "Question limit 0 se 500 ke beech poora number ho (0 = saare)" });
  }
  db.prepare("UPDATE exams SET title = ?, duration_minutes = ?, active = ?, violation_limit = ?, question_limit = ? WHERE id = ?")
    .run(title, duration, active, violationLimit, questionLimit, id);
  res.json({ done: true });
});

// ---- admin report & reset ----
app.get("/api/admin/report", (req, res) => {
  finalizeAllExpiredAttempts();
  const examId = Number(req.query.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });

  const users = db.prepare("SELECT username, role, user_id FROM users").all();
  const studentUsers = users.filter((u) => u.role === "student");
  const userById = new Map(users.map((u) => [u.user_id, u]));
  const activeKeyByUsername = new Map(users.map((u) => [u.username, `user:${u.user_id}`]));

  const attempts = db
    .prepare("SELECT username, score, violation_count, auto_submitted, question_order, question_snapshot FROM attempts WHERE exam_id = ?")
    .all(examId);
  const exemptions = db
    .prepare("SELECT username, reason, granted_by, granted_at FROM camera_exemptions WHERE exam_id = ?")
    .all(examId);
  const exemptionMap = new Map(exemptions.map((ex) => [ex.username, ex]));
  const rawEvents = db.prepare("SELECT * FROM logs WHERE exam_id = ? ORDER BY id DESC").all(examId);
  const totalQuestions = getQuestions(examId).length;

  const attemptMap = new Map(attempts.map((a) => [a.username, a]));
  const rowsMap = new Map();

  function ensureRow(rowKey, username, deleted) {
    if (!rowsMap.has(rowKey)) {
      rowsMap.set(rowKey, { rowKey, username, deleted, logs: [] });
    }
    return rowsMap.get(rowKey);
  }

  for (const u of studentUsers) {
    ensureRow(`user:${u.user_id}`, u.username, false);
  }
  for (const a of attempts) {
    const key = activeKeyByUsername.get(a.username) || `attempt:${a.username}`;
    ensureRow(key, a.username, !activeKeyByUsername.has(a.username));
  }

  const events = rawEvents.map((e) => {
    const item = { ...e, time: formatIST(e.time), isViolation: isViolation(e.what) };
    const matchedUser = e.user_id ? userById.get(e.user_id) : null;
    if (matchedUser) {
      ensureRow(`user:${matchedUser.user_id}`, matchedUser.username, false).logs.push(item);
    } else {
      // Deleted ya purane account ke logs naye same-naam account mein kabhi na juden
      const legacyKey = e.user_id ? `deleted:${e.user_id}` : `deleted:legacy:${e.username}`;
      ensureRow(legacyKey, e.username, true).logs.push(item);
    }
    return item;
  });

  const students = [...rowsMap.values()].map((row) => {
    const attempt = row.deleted ? null : attemptMap.get(row.username);
    const exemption = row.deleted ? null : exemptionMap.get(row.username);
    const userLogs = row.logs;
    const attemptViolations = attempt ? (attempt.violation_count || 0) : 0;
    const totalViolationLogs = userLogs.filter((e) => e.isViolation).length;
    return {
      rowKey: row.rowKey,
      username: row.username,
      deleted: row.deleted,
      score: attempt ? attempt.score : null,
      total: getAttemptTotal(examId, attempt, totalQuestions, exam.question_limit),
      // Report aur CSV mein wahi ginti jo auto-submit ke liye use hoti hai
      violations: attemptViolations,
      attemptViolations,
      totalViolationLogs,
      autoSubmitted: Boolean(attempt?.auto_submitted),
      cameraExempt: Boolean(exemption),
      cameraExemptReason: exemption?.reason || null,
      cameraExemptBy: exemption?.granted_by || null,
      cameraExemptAt: exemption?.granted_at || null,
      status: row.deleted ? "deleted" : getAttemptStatus(attempt),
      logs: userLogs,
    };
  });

  const results = attempts.map(({ question_order, question_snapshot, ...rest }) => rest);
  res.json({ exam, results, events, students, totalQuestions });
});

app.post("/api/admin/camera-exempt", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const examId = Number(req.body?.examId || defaultExamId);
  const reason = String(req.body?.reason || "").trim();

  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  if (reason.length < 3 || reason.length > 300) {
    return res.status(400).json({ error: "Chhoot ki wajah likhna zaroori hai (3 se 300 akshar)" });
  }

  const nowText = formatIST();
  db.prepare(`
    INSERT OR REPLACE INTO camera_exemptions (username, exam_id, reason, granted_by, granted_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(username, examId, reason, req.user.username, nowText);

  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, examId, `Camera chhoot di gayi (${req.user.username}): ${reason}`, nowText, user.user_id);
  res.json({ done: true });
});

app.post("/api/admin/camera-exempt/revoke", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const examId = Number(req.body?.examId || defaultExamId);

  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  db.prepare("DELETE FROM camera_exemptions WHERE username = ? AND exam_id = ?").run(username, examId);
  db.prepare("DELETE FROM camera_checks WHERE username = ? AND exam_id = ?").run(username, examId);

  if (user && user.role === "student") {
    db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(username, examId, `Camera chhoot hatai gayi (${req.user.username})`, formatIST(), user.user_id);
  }
  res.json({ done: true });
});

app.post("/api/admin/reset", (req, res) => {
  const username = String(req.body?.username || "");
  const examId = Number(req.body?.examId || defaultExamId);
  // Sirf attempt delete hota hai (ginti 0 ho jati hai); purane logs safe rehte hain
  db.prepare("DELETE FROM attempts WHERE username = ? AND exam_id = ?").run(username, examId);
  db.prepare("DELETE FROM camera_checks WHERE username = ? AND exam_id = ?").run(username, examId);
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
  const students = db.prepare("SELECT username, role, user_id FROM users WHERE role = 'student' ORDER BY username").all();
  const consents = db.prepare("SELECT * FROM parent_consents").all();
  const consentMap = new Map(consents.map((c) => [c.username, c]));
  res.json(students.map((s) => {
    const c = consentMap.get(s.username);
    const valid = c && c.user_id === s.user_id ? c : null;
    return {
      username: s.username,
      parentConsent: valid
        ? {
            parentName: valid.parent_name,
            method: valid.method,
            consentDate: valid.consent_date,
            status: valid.status,
            recordedBy: valid.recorded_by,
            recordedAt: valid.recorded_at,
            revokedBy: valid.revoked_by,
            revokedAt: valid.revoked_at,
            revokeReason: valid.revoke_reason,
          }
        : null,
    };
  }));
});

app.post("/api/admin/parent-consent", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const parentName = String(req.body?.parentName || "").trim();
  const method = String(req.body?.method || "").trim();
  const consentDate = String(req.body?.consentDate || "").trim();

  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  if (parentName.length < 2 || parentName.length > 100) {
    return res.status(400).json({ error: "Parent/Guardian ka sahi naam likho (2-100 akshar)" });
  }
  if (method.length < 2 || method.length > 60) {
    return res.status(400).json({ error: "Consent ka tareeka chuno ya likho" });
  }
  if (!isValidIsoDate(consentDate)) {
    return res.status(400).json({ error: "Sahi tareekh chuno (YYYY-MM-DD)" });
  }

  const nowText = formatIST();
  db.prepare(`
    INSERT OR REPLACE INTO parent_consents
      (username, user_id, parent_name, method, consent_date, status, recorded_by, recorded_at, revoked_by, revoked_at, revoke_reason)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL, NULL)
  `).run(username, user.user_id, parentName, method, consentDate, req.user.username, nowText);

  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, defaultExamId, `Parent consent darj (${parentName}, ${method}, ${consentDate})`, nowText, user.user_id);
  res.json({ done: true });
});

app.post("/api/admin/parent-consent/revoke", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const reason = String(req.body?.reason || "Parent dwara wapas liya gaya").trim().slice(0, 300) || "Parent dwara wapas liya gaya";

  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });

  const existing = getParentConsentRow(username);
  if (!existing || existing.user_id !== user.user_id) {
    return res.status(404).json({ error: "Is student ka parent consent record nahi mila" });
  }

  const nowText = formatIST();
  db.prepare(`
    UPDATE parent_consents
    SET status = 'revoked', revoked_by = ?, revoked_at = ?, revoke_reason = ?
    WHERE username = ?
  `).run(req.user.username, nowText, reason, username);

  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, defaultExamId, `Parent consent wapas liya gaya (${reason})`, nowText, user.user_id);
  res.json({ done: true });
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
  const userId = randomUUID();
  db.prepare("INSERT INTO users (username, salt, hash, role, user_id) VALUES (?, ?, ?, 'student', ?)")
    .run(username, salt, hashPassword(password, salt), userId);
  res.json({ done: true });
});

app.post("/api/admin/users/delete", (req, res) => {
  const name = String(req.body?.username || "");
  const user = db.prepare("SELECT role FROM users WHERE username = ?").get(name);
  if (user?.role !== "student") return res.status(400).json({ error: "Student nahi mila" });
  for (const table of ["tokens", "attempts", "camera_checks", "camera_exemptions", "parent_consents", "users"]) {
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
