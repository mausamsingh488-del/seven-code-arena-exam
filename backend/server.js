const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, randomInt } = require("node:crypto");
const { db, hashPassword, defaultExamId } = require("./db");
const {
  DEFAULT_KEEP,
  listAutoBackups,
  resolveDefaultBackupDir,
  runBackup,
} = require("./backup");

const app = express();
if (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true") {
  app.set("trust proxy", 1);
}
const jsonDefault = express.json({ limit: "200kb" });
const jsonMedia = express.json({ limit: "512kb" });
app.use((req, res, next) => {
  if (
    req.path === "/api/face/verify-start" ||
    req.path === "/api/face/snapshot" ||
    req.path === "/api/admin/face/register"
  ) {
    return jsonMedia(req, res, next);
  }
  return jsonDefault(req, res, next);
});

const MAX_TRIES = 5;
const LOCK_TIME = 5 * 60 * 1000;
const VIOLATION_COOLDOWN_MS = 4000; // ek hi ghatna (tab + fullscreen) ko do baar na gino
const EXPIRE_SWEEP_MS = 30 * 1000;
const CAMERA_CHECK_TTL_MS = 2 * 60 * 1000; // start se pehle 2 min ke andar live camera + face check valid
const FACE_EMBEDDING_LENGTH = 1024;
const FACE_MATCH_THRESHOLD = (() => {
  const n = Number(process.env.FACE_MATCH_THRESHOLD);
  return Number.isFinite(n) && n >= 0.1 && n <= 0.99 ? n : 0.5;
})();
const FACE_CHALLENGE_TTL_MS = 90 * 1000;
const FACE_SNAPSHOT_TOKEN_TTL_MS = 30 * 1000;
const FACE_SNAPSHOT_MAX_BYTES = 250 * 1024;
const FACE_MISMATCH_TRIGGER_STREAK = 3;
const dbFullPath = path.resolve(process.env.DB_PATH || "exam.db");
const SNAPSHOT_DIR = path.resolve(process.env.SNAPSHOT_DIR || path.join(path.dirname(dbFullPath), "snapshots"));
fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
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
  "Face verify pass",
  "Face mismatch (admin review)",
  "Face allow kiya",
  "Face register kiya",
  "Face data delete",
  "Password reset",
];
const isReviewFlag = (what) => String(what || "").startsWith("Face mismatch (admin review)");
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
const getBatch = (id) => db.prepare("SELECT * FROM batches WHERE id = ?").get(Number(id));
const getBatchByName = (name) =>
  db.prepare("SELECT * FROM batches WHERE LOWER(name) = LOWER(?)").get(String(name || "").trim());
const canAccessExamBatch = (user, exam) => {
  if (!user || !exam) return false;
  if (user.role === "admin" || exam.batch_id === null || exam.batch_id === undefined) return true;
  return Number(user.batch_id) === Number(exam.batch_id);
};

function parseCsvRows(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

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

// @vladmandic/human 3.4.1 exact similarity formula (order=2, multiplier=25, min=0.2, max=0.8)
function faceSimilarity(d1, d2) {
  if (!Array.isArray(d1) || !Array.isArray(d2) || d1.length !== d2.length || d1.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < d1.length; i++) {
    const diff = d1[i] - d2[i];
    sum += diff * diff;
  }
  const dist = Math.round(100 * 25 * sum) / 100;
  if (dist === 0) return 1;
  const root = Math.sqrt(dist);
  const norm = (1 - root / 100 - 0.2) / (0.8 - 0.2);
  return Math.round(100 * Math.max(Math.min(norm, 1), 0)) / 100;
}

function isValidEmbedding(vec) {
  return Array.isArray(vec) && vec.length === FACE_EMBEDDING_LENGTH && vec.every((n) => typeof n === "number" && Number.isFinite(n));
}

function getFaceProfileForUser(username, userId) {
  const row = db.prepare("SELECT * FROM face_profiles WHERE username = ?").get(username);
  if (!row || (userId && row.user_id !== userId)) return null;
  try {
    const embeddings = JSON.parse(row.embeddings_json);
    if (!Array.isArray(embeddings) || embeddings.length === 0) return null;
    return { ...row, embeddings };
  } catch {
    return null;
  }
}

function bestFaceMatch(liveEmbedding, storedEmbeddings) {
  const sampleScores = storedEmbeddings.map((ref) => faceSimilarity(liveEmbedding, ref));
  const best = sampleScores.length > 0 ? Math.max(...sampleScores) : 0;
  return { similarity: best, matched: best >= FACE_MATCH_THRESHOLD, sampleScores };
}

function safeSnapshotPath(fileName) {
  if (!/^[a-f0-9-]+\.jpg$/i.test(String(fileName || ""))) return null;
  const resolved = path.resolve(SNAPSHOT_DIR, fileName);
  if (!resolved.startsWith(SNAPSHOT_DIR + path.sep)) return null;
  return resolved;
}

function decodeValidatedJpeg(dataUrl) {
  const raw = String(dataUrl || "");
  if (!raw) return null;
  const base64 = raw.startsWith("data:image/jpeg;base64,") ? raw.slice("data:image/jpeg;base64,".length) : raw;
  let buf;
  try {
    buf = Buffer.from(base64, "base64");
  } catch {
    return null;
  }
  if (buf.length < 16 || buf.length > FACE_SNAPSHOT_MAX_BYTES) return null;
  // JPEG magic bytes: FF D8 FF
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  return buf;
}

function saveSnapshotFile({ username, userId, examId, logId, kind, similarity, reason, dataUrl }) {
  const buf = decodeValidatedJpeg(dataUrl);
  if (!buf) return null;
  const fileName = `${randomUUID()}.jpg`;
  const target = safeSnapshotPath(fileName);
  if (!target) return null;
  fs.writeFileSync(target, buf);
  const info = db.prepare(`
    INSERT INTO face_snapshots (username, user_id, exam_id, log_id, kind, similarity, reason, file_name, review_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(username, userId, Number(examId), logId || null, kind, similarity ?? null, reason || null, fileName, formatIST());
  return Number(info.lastInsertRowid);
}

function deleteSnapshotFile(fileName) {
  const target = safeSnapshotPath(fileName);
  if (!target) return;
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {}
}

function deleteStudentFaceData(username) {
  const snaps = db.prepare("SELECT file_name FROM face_snapshots WHERE username = ?").all(username);
  for (const s of snaps) deleteSnapshotFile(s.file_name);
  for (const table of ["face_snapshots", "face_verifications", "face_challenges", "face_profiles"]) {
    db.prepare(`DELETE FROM ${table} WHERE username = ?`).run(username);
  }
}

const getFaceVerification = (username, examId) =>
  db.prepare("SELECT * FROM face_verifications WHERE username = ? AND exam_id = ?").get(username, Number(examId));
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

const BACKUP_CHECK_MS = 60 * 60 * 1000; // har ghante check: roz 1 IST backup, latest 7 rakho
const BACKUP_DIR = resolveDefaultBackupDir(dbFullPath);
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || DEFAULT_KEEP;

function runDailyBackupSafe() {
  if (process.env.DISABLE_AUTO_BACKUP === "1") return;
  try {
    const res = runBackup({ dbPath: dbFullPath, backupDir: BACKUP_DIR, keep: BACKUP_KEEP });
    if (!res.skipped) {
      console.log(`Auto backup saved: ${res.fileName} (kept: ${res.totalKept})`);
    }
  } catch (err) {
    console.error("Auto backup fail:", err.message);
  }
}

runDailyBackupSafe();
setInterval(runDailyBackupSafe, BACKUP_CHECK_MS).unref();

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
  req.user = db.prepare(`SELECT users.username, users.role, users.user_id, users.batch_id FROM tokens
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
  const exams = db.prepare("SELECT * FROM exams WHERE active = 1 ORDER BY id").all()
    .filter((ex) => canAccessExamBatch(req.user, ex) || Boolean(getAttempt(req.user.username, ex.id)));
  const batchMap = new Map(db.prepare("SELECT id, name FROM batches").all().map((b) => [b.id, b.name]));
  const list = exams.map((ex) => {
    const bankCount = db.prepare("SELECT COUNT(*) as c FROM questions WHERE exam_id = ?").get(ex.id).c;
    const attempt = getAttempt(req.user.username, ex.id);
    const exemption = getCameraExemption(req.user.username, ex.id);
    const faceProfile = getFaceProfileForUser(req.user.username, req.user.user_id);
    const fv = getFaceVerification(req.user.username, ex.id);
    const validFv = fv && fv.user_id === req.user.user_id ? fv : null;
    const effectiveCount = getAttemptTotal(ex.id, attempt, bankCount, ex.question_limit);
    return {
      id: ex.id,
      title: ex.title,
      duration_minutes: ex.duration_minutes,
      violation_limit: ex.violation_limit,
      question_limit: ex.question_limit || 0,
      batch_id: ex.batch_id ?? null,
      batchName: ex.batch_id ? (batchMap.get(ex.batch_id) || null) : null,
      bankCount,
      questionCount: effectiveCount,
      cameraExempt: Boolean(exemption),
      cameraExemptReason: exemption?.reason || null,
      parentConsentOk: consent.ok,
      parentConsentStatus: consent.status,
      faceRegistered: Boolean(faceProfile),
      faceVerifyStatus: validFv?.status || (faceProfile ? "pending" : "unregistered"),
      faceVerifyReason: validFv?.reason || null,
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
  if (req.user.role !== "admin" && !canAccessExamBatch(req.user, exam) && !attempt) {
    return res.status(403).json({ error: "Yeh exam aapke batch ke liye nahi hai" });
  }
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

// ---- student face verification (server-side matching, auto-fail nahi) ----
app.post("/api/face/challenge", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });
  if (req.user.role !== "admin" && !canAccessExamBatch(req.user, exam) && !getAttempt(req.user.username, examId)) {
    return res.status(403).json({ error: "Yeh exam aapke batch ke liye nahi hai" });
  }
  if (req.user.role !== "admin" && !getParentConsentInfo(req.user).ok) {
    return res.status(403).json({ error: "Parent consent ke bina face verification nahi chal sakta" });
  }
  const challengeId = randomUUID();
  const turn = randomInt(2) === 0 ? "turn_left" : "turn_right";
  const steps = randomInt(2) === 0 ? ["blink", turn] : [turn, "blink"];
  const expiresAt = Date.now() + FACE_CHALLENGE_TTL_MS;
  db.prepare("DELETE FROM face_challenges WHERE username = ? AND exam_id = ?").run(req.user.username, examId);
  db.prepare("INSERT INTO face_challenges (id, username, exam_id, steps_json, expires_at, used) VALUES (?, ?, ?, ?, ?, 0)")
    .run(challengeId, req.user.username, examId, JSON.stringify(steps), expiresAt);
  res.json({ challengeId, steps, expiresAt });
});

app.post("/api/face/verify-start", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  if (req.user.role !== "admin" && !getParentConsentInfo(req.user).ok) {
    return res.status(403).json({ error: "Parent consent zaroori hai" });
  }

  const challengeId = String(req.body?.challengeId || "");
  const challenge = db.prepare("SELECT * FROM face_challenges WHERE id = ? AND username = ? AND exam_id = ?")
    .get(challengeId, req.user.username, examId);
  if (!challenge || challenge.used || Date.now() > Number(challenge.expires_at)) {
    return res.status(400).json({ error: "Liveness challenge expire ho gaya. Dobara koshish karo." });
  }
  db.prepare("UPDATE face_challenges SET used = 1 WHERE id = ?").run(challengeId);

  const liveness = req.body?.liveness || {};
  const nowText = formatIST();
  if (!liveness.blink || !liveness.headTurn) {
    const reason = "Liveness check poora nahi hua (blink + sir ghumao zaroori)";
    const logInfo = db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(req.user.username, examId, `Face mismatch (admin review): ${reason}`, nowText, req.user.user_id);
    const snapshotId = saveSnapshotFile({
      username: req.user.username,
      userId: req.user.user_id,
      examId,
      logId: Number(logInfo.lastInsertRowid),
      kind: "pre_exam_mismatch",
      similarity: null,
      reason,
      dataUrl: req.body?.snapshot,
    });
    db.prepare(`
      INSERT OR REPLACE INTO face_verifications (username, exam_id, user_id, status, similarity, reason, snapshot_id, updated_at)
      VALUES (?, ?, ?, 'mismatch', NULL, ?, ?, ?)
    `).run(req.user.username, examId, req.user.user_id, reason, snapshotId, nowText);
    return res.json({ ok: false, status: "mismatch", reason, autoFail: false });
  }

  const embedding = req.body?.embedding;
  if (!isValidEmbedding(embedding)) {
    return res.status(400).json({ error: "Valid face data nahi mila. Dobara koshish karo." });
  }

  const profile = getFaceProfileForUser(req.user.username, req.user.user_id);
  if (!profile) {
    const reason = "Aapka face register nahi hai. Admin se register ya chhoot lein.";
    db.prepare(`
      INSERT OR REPLACE INTO face_verifications (username, exam_id, user_id, status, similarity, reason, snapshot_id, updated_at)
      VALUES (?, ?, ?, 'unregistered', NULL, ?, NULL, ?)
    `).run(req.user.username, examId, req.user.user_id, reason, nowText);
    return res.json({ ok: false, status: "unregistered", reason, autoFail: false });
  }

  const match = bestFaceMatch(embedding, profile.embeddings);
  if (match.matched) {
    db.prepare(`
      INSERT OR REPLACE INTO face_verifications (username, exam_id, user_id, status, similarity, reason, snapshot_id, updated_at)
      VALUES (?, ?, ?, 'verified', ?, NULL, NULL, ?)
    `).run(req.user.username, examId, req.user.user_id, match.similarity, nowText);
    db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(req.user.username, examId, "Face verify pass (exam start)", nowText, req.user.user_id);
    return res.json({ ok: true, status: "verified", autoFail: false });
  }

  const reason = "Chehra registered photo se match nahi hua (admin review ke liye bheja gaya)";
  const logInfo = db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(req.user.username, examId, "Face mismatch (admin review): Exam start verify", nowText, req.user.user_id);
  const snapshotId = saveSnapshotFile({
    username: req.user.username,
    userId: req.user.user_id,
    examId,
    logId: Number(logInfo.lastInsertRowid),
    kind: "pre_exam_mismatch",
    similarity: match.similarity,
    reason,
    dataUrl: req.body?.snapshot,
  });
  db.prepare(`
    INSERT OR REPLACE INTO face_verifications (username, exam_id, user_id, status, similarity, reason, snapshot_id, updated_at)
    VALUES (?, ?, ?, 'mismatch', ?, ?, ?, ?)
  `).run(req.user.username, examId, req.user.user_id, match.similarity, reason, snapshotId, nowText);
  return res.json({ ok: false, status: "mismatch", reason, autoFail: false });
});

app.post("/api/face/check", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const a = finalizeAttemptIfExpired(getAttempt(req.user.username, examId));
  if (!a || a.score !== null) {
    return res.json({ ok: true, skipped: true, autoFail: false });
  }
  if (getCameraExemption(req.user.username, examId)) {
    return res.json({ ok: true, skipped: true, autoFail: false });
  }
  const profile = getFaceProfileForUser(req.user.username, req.user.user_id);
  if (!profile) {
    return res.json({ ok: true, skipped: true, autoFail: false });
  }
  const embedding = req.body?.embedding;
  if (!isValidEmbedding(embedding)) {
    return res.status(400).json({ error: "Valid face embedding nahi mila" });
  }

  const match = bestFaceMatch(embedding, profile.embeddings);
  if (match.matched) {
    if ((a.face_mismatch_streak || 0) !== 0) {
      db.prepare("UPDATE attempts SET face_mismatch_streak = 0 WHERE username = ? AND exam_id = ?")
        .run(a.username, examId);
    }
    return res.json({ ok: true, matched: true, streak: 0, autoFail: false });
  }

  const nextStreak = (a.face_mismatch_streak || 0) + 1;
  if (nextStreak < FACE_MISMATCH_TRIGGER_STREAK) {
    db.prepare("UPDATE attempts SET face_mismatch_streak = ? WHERE username = ? AND exam_id = ?")
      .run(nextStreak, a.username, examId);
    return res.json({ ok: false, matched: false, streak: nextStreak, needSnapshot: false, autoFail: false });
  }

  // Lagataar 3 mismatches: sirf admin review ke liye log + snapshot request (auto-fail/auto-submit NAHI)
  const snapshotToken = randomUUID();
  const expires = Date.now() + FACE_SNAPSHOT_TOKEN_TTL_MS;
  const logInfo = db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(
      req.user.username,
      examId,
      "Face mismatch (admin review): Lagataar 3 baar chehra match nahi hua",
      formatIST(),
      req.user.user_id
    );
  db.prepare(`
    UPDATE attempts
    SET face_mismatch_streak = 0, pending_snapshot_token = ?, pending_snapshot_expires = ?,
        pending_snapshot_log_id = ?, pending_snapshot_similarity = ?
    WHERE username = ? AND exam_id = ?
  `).run(snapshotToken, expires, Number(logInfo.lastInsertRowid), match.similarity, a.username, examId);

  return res.json({
    ok: false,
    matched: false,
    streak: 0,
    flagged: true,
    needSnapshot: true,
    snapshotToken,
    autoFail: false,
    message: "Chehra match nahi hua — admin review ke liye log save ho gaya (exam band nahi hoga).",
  });
});

app.post("/api/face/snapshot", (req, res) => {
  const examId = Number(req.body?.examId || defaultExamId);
  const token = String(req.body?.snapshotToken || "");
  const a = getAttempt(req.user.username, examId);
  if (!a || !token || a.pending_snapshot_token !== token || Date.now() > Number(a.pending_snapshot_expires || 0)) {
    return res.status(400).json({ error: "Snapshot token galat ya expire ho gaya" });
  }
  const snapshotId = saveSnapshotFile({
    username: req.user.username,
    userId: req.user.user_id,
    examId,
    logId: a.pending_snapshot_log_id,
    kind: "mid_exam_mismatch",
    similarity: a.pending_snapshot_similarity,
    reason: "Lagataar 3 baar chehra match nahi hua",
    dataUrl: req.body?.snapshot,
  });
  if (!snapshotId) {
    return res.status(400).json({ error: "Sirf valid JPEG snapshot (max 250 KB) allowed hai" });
  }
  db.prepare(`
    UPDATE attempts
    SET pending_snapshot_token = NULL, pending_snapshot_expires = NULL,
        pending_snapshot_log_id = NULL, pending_snapshot_similarity = NULL
    WHERE username = ? AND exam_id = ?
  `).run(a.username, examId);
  res.json({ saved: true, snapshotId });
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
    if (!canAccessExamBatch(req.user, exam) && !attempt) {
      return res.status(403).json({ error: "Yeh exam aapke batch ke liye nahi hai" });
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
    if (req.user.role !== "admin" && !canAccessExamBatch(req.user, exam)) {
      return res.status(403).json({ error: "Yeh exam aapke batch ke liye nahi hai" });
    }
    if (req.user.role !== "admin") {
      const exemption = getCameraExemption(name, examId);
      if (!exemption && !hasValidCameraCheck(name, examId)) {
        return res.status(403).json({
          error: "Exam shuru karne se pehle camera aur face detection chalu karo (ya admin se chhoot lo)",
        });
      }
      const faceProfile = getFaceProfileForUser(name, req.user.user_id);
      if (!exemption && faceProfile) {
        const fv = getFaceVerification(name, examId);
        const passed = fv && fv.user_id === req.user.user_id && (fv.status === "verified" || fv.status === "manual_approved");
        if (!passed) {
          return res.status(403).json({
            error: "Exam shuru karne se pehle live face verify karo (ya admin allow ka intezaar karo)",
          });
        }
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
  const batchMap = new Map(db.prepare("SELECT id, name FROM batches").all().map((b) => [b.id, b.name]));
  res.json(exams.map((ex) => ({
    ...ex,
    batch_id: ex.batch_id ?? null,
    batchName: ex.batch_id ? (batchMap.get(ex.batch_id) || null) : null,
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
  const batchRaw = req.body?.batch_id;
  const batchId = batchRaw === undefined || batchRaw === null || batchRaw === "" ? null : Number(batchRaw);

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  if (!Number.isInteger(questionLimit) || questionLimit < 0 || questionLimit > 500) {
    return res.status(400).json({ error: "Question limit 0 se 500 ke beech poora number ho (0 = saare)" });
  }
  if (batchId !== null && (!Number.isInteger(batchId) || !getBatch(batchId))) {
    return res.status(400).json({ error: "Chuna hua batch nahi mila" });
  }
  const info = db.prepare("INSERT INTO exams (title, duration_minutes, active, violation_limit, question_limit, batch_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run(title, duration, active, violationLimit, questionLimit, batchId);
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
  const batchId = req.body?.batch_id === undefined
    ? (existing.batch_id ?? null)
    : (req.body.batch_id === null || req.body.batch_id === "" ? null : Number(req.body.batch_id));

  if (!title || !Number.isInteger(duration) || duration < 1 || duration > 300) {
    return res.status(400).json({ error: "Exam title aur duration (1-300 minute) sahi daalo" });
  }
  if (!Number.isInteger(violationLimit) || violationLimit < 0 || violationLimit > 100) {
    return res.status(400).json({ error: "Violation limit 0 se 100 ke beech poora number ho (0 = band)" });
  }
  if (!Number.isInteger(questionLimit) || questionLimit < 0 || questionLimit > 500) {
    return res.status(400).json({ error: "Question limit 0 se 500 ke beech poora number ho (0 = saare)" });
  }
  if (batchId !== null && (!Number.isInteger(batchId) || !getBatch(batchId))) {
    return res.status(400).json({ error: "Chuna hua batch nahi mila" });
  }
  db.prepare("UPDATE exams SET title = ?, duration_minutes = ?, active = ?, violation_limit = ?, question_limit = ?, batch_id = ? WHERE id = ?")
    .run(title, duration, active, violationLimit, questionLimit, batchId, id);
  res.json({ done: true });
});

// ---- admin report & reset ----
app.get("/api/admin/report", (req, res) => {
  finalizeAllExpiredAttempts();
  const examId = Number(req.query.examId || defaultExamId);
  const exam = getExam(examId);
  if (!exam) return res.status(404).json({ error: "Exam nahi mila" });

  const users = db.prepare("SELECT username, role, user_id, batch_id FROM users").all();
  const studentUsers = users.filter(
    (u) => u.role === "student" && (!exam.batch_id || Number(u.batch_id) === Number(exam.batch_id))
  );
  const userById = new Map(users.map((u) => [u.user_id, u]));
  const activeKeyByUsername = new Map(users.map((u) => [u.username, `user:${u.user_id}`]));

  const attempts = db
    .prepare("SELECT username, score, violation_count, auto_submitted, question_order, question_snapshot FROM attempts WHERE exam_id = ?")
    .all(examId);
  const exemptions = db
    .prepare("SELECT username, reason, granted_by, granted_at FROM camera_exemptions WHERE exam_id = ?")
    .all(examId);
  const exemptionMap = new Map(exemptions.map((ex) => [ex.username, ex]));
  const faceVerifications = db.prepare("SELECT * FROM face_verifications WHERE exam_id = ?").all(examId);
  const fvMap = new Map(faceVerifications.map((f) => [f.username, f]));
  const faceProfiles = db.prepare("SELECT username, user_id, sample_count FROM face_profiles").all();
  const fpMap = new Map(faceProfiles.map((p) => [p.username, p]));
  const rawSnapshots = db
    .prepare("SELECT id, username, user_id, exam_id, log_id, kind, similarity, reason, review_status, reviewed_by, reviewed_at, review_note, created_at FROM face_snapshots WHERE exam_id = ? ORDER BY id DESC")
    .all(examId);
  const snapsByUserId = new Map();
  for (const s of rawSnapshots) {
    if (!snapsByUserId.has(s.user_id)) snapsByUserId.set(s.user_id, []);
    snapsByUserId.get(s.user_id).push(s);
  }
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
    const item = { ...e, time: formatIST(e.time), isViolation: isViolation(e.what), needsReview: isReviewFlag(e.what) };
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
    const userObj = row.deleted ? null : users.find((u) => u.username === row.username);
    const fp = userObj ? fpMap.get(row.username) : null;
    const validFp = fp && fp.user_id === userObj.user_id ? fp : null;
    const fv = userObj ? fvMap.get(row.username) : null;
    const validFv = fv && fv.user_id === userObj.user_id ? fv : null;
    const userSnapshots = userObj ? (snapsByUserId.get(userObj.user_id) || []) : [];
    const userLogs = row.logs;
    const attemptViolations = attempt ? (attempt.violation_count || 0) : 0;
    const totalViolationLogs = userLogs.filter((e) => e.isViolation).length;
    const pendingReviews = userSnapshots.filter((sn) => sn.review_status === "pending").length;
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
      faceRegistered: Boolean(validFp),
      faceVerification: validFv
        ? {
            status: validFv.status,
            similarity: validFv.similarity,
            reason: validFv.reason,
            snapshotId: validFv.snapshot_id,
            reviewedBy: validFv.reviewed_by,
            reviewedAt: validFv.reviewed_at,
            reviewNote: validFv.review_note,
            updatedAt: validFv.updated_at,
          }
        : null,
      faceSnapshots: userSnapshots,
      pendingReviews,
      status: row.deleted ? "deleted" : getAttemptStatus(attempt),
      logs: userLogs,
    };
  });

  const results = attempts.map(({ question_order, question_snapshot, ...rest }) => rest);
  res.json({ exam, results, events, students, totalQuestions, faceThreshold: FACE_MATCH_THRESHOLD });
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
  db.prepare("DELETE FROM face_verifications WHERE username = ? AND exam_id = ?").run(username, examId);
  res.json({ done: true });
});

// ---- admin face register, delete, threshold test, manual allow & snapshots ----
app.post("/api/admin/face/register", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });

  // Parent consent ke bina face data lena STRICTLY band
  if (!getParentConsentInfo(user).ok) {
    return res.status(403).json({ error: "Parent consent ke bina face data register nahi kar sakte." });
  }
  if (req.body?.consentConfirmed !== true) {
    return res.status(400).json({ error: "Confirm karo ki student saamne maujood hai aur registration ke liye sehmat hai." });
  }
  const embeddings = req.body?.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length < 3 || embeddings.length > 5 || !embeddings.every(isValidEmbedding)) {
    return res.status(400).json({ error: "3 se 5 clear face samples (1024-d embeddings) zaroori hain." });
  }

  const nowText = formatIST();
  db.prepare(`
    INSERT OR REPLACE INTO face_profiles (username, user_id, embeddings_json, sample_count, registered_by, consent_confirmed, registered_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
  `).run(username, user.user_id, JSON.stringify(embeddings), embeddings.length, req.user.username, nowText);

  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, defaultExamId, `Face register kiya (${req.user.username}, ${embeddings.length} samples)`, nowText, user.user_id);
  res.json({ done: true, sampleCount: embeddings.length });
});

app.post("/api/admin/face/delete", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  deleteStudentFaceData(username);
  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, defaultExamId, `Face data delete kiya (${req.user.username})`, formatIST(), user.user_id);
  res.json({ done: true });
});

app.post("/api/admin/face/test-match", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  const profile = getFaceProfileForUser(username, user.user_id);
  if (!profile) return res.status(404).json({ error: "Is student ka face register nahi hai" });
  const embedding = req.body?.embedding;
  if (!isValidEmbedding(embedding)) return res.status(400).json({ error: "Valid face embedding nahi mila" });
  const result = bestFaceMatch(embedding, profile.embeddings);
  res.json({ ...result, threshold: FACE_MATCH_THRESHOLD });
});

app.post("/api/admin/face/approve", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const examId = Number(req.body?.examId || defaultExamId);
  const reason = String(req.body?.reason || "").trim();
  if (!getExam(examId)) return res.status(404).json({ error: "Exam nahi mila" });
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  if (reason.length < 3 || reason.length > 300) {
    return res.status(400).json({ error: "Allow karne ki wajah likhna zaroori hai (3-300 akshar)" });
  }
  const nowText = formatIST();
  const existing = getFaceVerification(username, examId);
  db.prepare(`
    INSERT OR REPLACE INTO face_verifications
      (username, exam_id, user_id, status, similarity, reason, snapshot_id, reviewed_by, reviewed_at, review_note, updated_at)
    VALUES (?, ?, ?, 'manual_approved', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    username,
    examId,
    user.user_id,
    existing?.similarity ?? null,
    existing?.reason ?? reason,
    existing?.snapshot_id ?? null,
    req.user.username,
    nowText,
    reason,
    nowText
  );
  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, examId, `Face allow kiya (${req.user.username}): ${reason}`, nowText, user.user_id);
  res.json({ done: true });
});

app.get("/api/admin/backups", (req, res) => {
  const backups = listAutoBackups(BACKUP_DIR).map(({ name, sizeBytes, mtime }) => ({
    name,
    sizeBytes,
    mtime,
  }));
  res.json({ keep: BACKUP_KEEP, backups });
});

app.get("/api/admin/snapshots/:id", (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT file_name FROM face_snapshots WHERE id = ?").get(id);
  if (!row) return res.status(404).json({ error: "Snapshot nahi mila" });
  const filePath = safeSnapshotPath(row.file_name);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: "Snapshot file nahi mili" });
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  fs.createReadStream(filePath).pipe(res);
});

app.post("/api/admin/snapshots/review", (req, res) => {
  const id = Number(req.body?.id);
  const status = String(req.body?.reviewStatus || "");
  const note = String(req.body?.note || "").trim().slice(0, 300);
  if (!["ok", "suspicious"].includes(status)) {
    return res.status(400).json({ error: "Review status 'ok' ya 'suspicious' hona chahiye" });
  }
  const info = db.prepare(`
    UPDATE face_snapshots
    SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?
    WHERE id = ?
  `).run(status, req.user.username, formatIST(), note || null, id);
  if (info.changes === 0) return res.status(404).json({ error: "Snapshot nahi mila" });
  res.json({ done: true });
});

app.post("/api/admin/snapshots/delete", (req, res) => {
  const id = Number(req.body?.id);
  const row = db.prepare("SELECT file_name FROM face_snapshots WHERE id = ?").get(id);
  if (!row) return res.status(404).json({ error: "Snapshot nahi mila" });
  deleteSnapshotFile(row.file_name);
  db.prepare("DELETE FROM face_snapshots WHERE id = ?").run(id);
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

app.post("/api/admin/questions/update", (req, res) => {
  const id = Number(req.body?.id);
  const existing = db.prepare("SELECT * FROM questions WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "Question nahi mila" });

  const text = String(req.body?.text || "").trim();
  const options = (Array.isArray(req.body?.options) ? req.body.options : [])
    .map((o) => String(o).trim()).filter(Boolean);
  const answer = String(req.body?.answer || "").trim();

  if (!text || options.length < 2 || new Set(options).size !== options.length || !options.includes(answer)) {
    return res.status(400).json({ error: "Question, 2 alag options aur sahi jawab zaroori hai" });
  }
  db.prepare("UPDATE questions SET text = ?, options = ?, answer = ? WHERE id = ?")
    .run(text, JSON.stringify(options), answer, id);
  res.json({ done: true });
});

app.post("/api/admin/questions/delete", (req, res) => {
  db.prepare("DELETE FROM questions WHERE id = ?").run(Number(req.body?.id));
  res.json({ done: true });
});

// ---- admin batches / classes ----
app.get("/api/admin/batches", (req, res) => {
  const batches = db.prepare("SELECT * FROM batches ORDER BY name").all();
  res.json(batches.map((b) => ({
    ...b,
    studentCount: db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'student' AND batch_id = ?").get(b.id).c,
    examCount: db.prepare("SELECT COUNT(*) as c FROM exams WHERE batch_id = ?").get(b.id).c,
  })));
});

app.post("/api/admin/batches", (req, res) => {
  const name = String(req.body?.name || "").trim();
  if (name.length < 2 || name.length > 60) {
    return res.status(400).json({ error: "Batch ka naam 2 se 60 akshar ka hona chahiye" });
  }
  if (getBatchByName(name)) {
    return res.status(400).json({ error: "Yeh batch naam pehle se hai" });
  }
  const info = db.prepare("INSERT INTO batches (name, created_at) VALUES (?, ?)").run(name, formatIST());
  res.json({ done: true, id: Number(info.lastInsertRowid), name });
});

app.post("/api/admin/batches/delete", (req, res) => {
  const id = Number(req.body?.id);
  const batch = getBatch(id);
  if (!batch) return res.status(404).json({ error: "Batch nahi mila" });
  const examCount = db.prepare("SELECT COUNT(*) as c FROM exams WHERE batch_id = ?").get(id).c;
  if (examCount > 0) {
    return res.status(400).json({ error: "Is batch se exam jude hain. Pehle un exam ka batch badlo." });
  }
  db.prepare("UPDATE users SET batch_id = NULL WHERE batch_id = ?").run(id);
  db.prepare("DELETE FROM batches WHERE id = ?").run(id);
  res.json({ done: true });
});

// ---- admin se students ----
app.get("/api/admin/users", (req, res) => {
  const students = db.prepare("SELECT username, role, user_id, batch_id FROM users WHERE role = 'student' ORDER BY username").all();
  const batchMap = new Map(db.prepare("SELECT id, name FROM batches").all().map((b) => [b.id, b.name]));
  const consents = db.prepare("SELECT * FROM parent_consents").all();
  const consentMap = new Map(consents.map((c) => [c.username, c]));
  const profiles = db.prepare("SELECT username, user_id, sample_count, registered_by, registered_at FROM face_profiles").all();
  const profileMap = new Map(profiles.map((p) => [p.username, p]));
  res.json(students.map((s) => {
    const c = consentMap.get(s.username);
    const valid = c && c.user_id === s.user_id ? c : null;
    const fp = profileMap.get(s.username);
    const validFp = fp && fp.user_id === s.user_id ? fp : null;
    return {
      username: s.username,
      batch_id: s.batch_id ?? null,
      batchName: s.batch_id ? (batchMap.get(s.batch_id) || null) : null,
      faceSamples: validFp ? validFp.sample_count : 0,
      faceRegisteredAt: validFp ? validFp.registered_at : null,
      faceRegisteredBy: validFp ? validFp.registered_by : null,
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
  const batchRaw = req.body?.batch_id;
  const batchId = batchRaw === undefined || batchRaw === null || batchRaw === "" ? null : Number(batchRaw);
  if (!/^[a-z0-9_.-]{3,30}$/i.test(username) || password.length < 8) {
    return res.status(400).json({ error: "Naam 3+ akshar (bina space), password 8+ akshar" });
  }
  if (batchId !== null && (!Number.isInteger(batchId) || !getBatch(batchId))) {
    return res.status(400).json({ error: "Chuna hua batch nahi mila" });
  }
  if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
    return res.status(400).json({ error: "Yeh naam pehle se hai" });
  }
  const salt = randomUUID();
  const userId = randomUUID();
  db.prepare("INSERT INTO users (username, salt, hash, role, user_id, batch_id) VALUES (?, ?, ?, 'student', ?, ?)")
    .run(username, salt, hashPassword(password, salt), userId, batchId);
  res.json({ done: true });
});

app.post("/api/admin/users/batch", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const batchRaw = req.body?.batch_id;
  const batchId = batchRaw === undefined || batchRaw === null || batchRaw === "" ? null : Number(batchRaw);
  const user = db.prepare("SELECT username, role FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  if (batchId !== null && (!Number.isInteger(batchId) || !getBatch(batchId))) {
    return res.status(400).json({ error: "Chuna hua batch nahi mila" });
  }
  db.prepare("UPDATE users SET batch_id = ? WHERE username = ?").run(batchId, username);
  res.json({ done: true });
});

app.post("/api/admin/users/reset-password", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const newPassword = String(req.body?.newPassword || "");
  const user = db.prepare("SELECT username, role, user_id FROM users WHERE username = ?").get(username);
  if (!user || user.role !== "student") return res.status(404).json({ error: "Student nahi mila" });
  if (newPassword.length < 8) {
    return res.status(400).json({ error: "Naya password kam se kam 8 akshar ka hona chahiye" });
  }
  const salt = randomUUID();
  db.prepare("UPDATE users SET salt = ?, hash = ? WHERE username = ?")
    .run(salt, hashPassword(newPassword, salt), username);
  // Purane password wale active login tokens band karo
  db.prepare("DELETE FROM tokens WHERE username = ?").run(username);
  db.prepare("INSERT INTO logs (username, exam_id, what, time, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(username, defaultExamId, `Password reset kiya (${req.user.username})`, formatIST(), user.user_id);
  res.json({ done: true });
});

app.post("/api/admin/users/import", (req, res) => {
  const csv = String(req.body?.csv || "");
  if (!csv.trim()) return res.status(400).json({ error: "CSV text ya file daalo" });

  const rows = parseCsvRows(csv);
  if (rows.length === 0) return res.status(400).json({ error: "CSV khali hai" });
  if (rows.length > 501) return res.status(400).json({ error: "Ek baar mein maximum 500 students import kar sakte ho" });

  // Header row skip karo agar pehli row username/naam jaisi ho
  let startIdx = 0;
  const firstCell = String(rows[0][0] || "").toLowerCase();
  const secondCell = String(rows[0][1] || "").toLowerCase();
  if (["username", "naam", "name", "student"].includes(firstCell) && ["password", "pass"].includes(secondCell)) {
    startIdx = 1;
  }

  let imported = 0;
  let skipped = 0;
  const errors = [];
  const createdBatches = [];
  const insertUser = db.prepare(
    "INSERT INTO users (username, salt, hash, role, user_id, batch_id) VALUES (?, ?, ?, 'student', ?, ?)"
  );
  const existsStmt = db.prepare("SELECT 1 FROM users WHERE username = ?");

  for (let i = startIdx; i < rows.length; i++) {
    const rowNum = i + 1;
    const [rawName = "", rawPass = "", rawBatch = ""] = rows[i];
    const uname = rawName.trim();
    const pass = rawPass.trim();
    const batchName = rawBatch.trim();

    if (!/^[a-z0-9_.-]{3,30}$/i.test(uname)) {
      skipped++;
      errors.push(`Row ${rowNum}: naam galat hai (${uname || "khali"})`);
      continue;
    }
    if (pass.length < 8) {
      skipped++;
      errors.push(`Row ${rowNum} (${uname}): password 8+ akshar hona chahiye`);
      continue;
    }
    if (existsStmt.get(uname)) {
      skipped++;
      errors.push(`Row ${rowNum} (${uname}): naam pehle se hai`);
      continue;
    }

    let batchId = null;
    if (batchName) {
      if (batchName.length < 2 || batchName.length > 60) {
        skipped++;
        errors.push(`Row ${rowNum} (${uname}): batch naam 2-60 akshar ho`);
        continue;
      }
      let batch = getBatchByName(batchName);
      if (!batch) {
        const info = db.prepare("INSERT INTO batches (name, created_at) VALUES (?, ?)").run(batchName, formatIST());
        batch = { id: Number(info.lastInsertRowid), name: batchName };
        createdBatches.push(batchName);
      }
      batchId = batch.id;
    }

    const salt = randomUUID();
    insertUser.run(uname, salt, hashPassword(pass, salt), randomUUID(), batchId);
    imported++;
  }

  res.json({ imported, skipped, errors, createdBatches });
});

app.post("/api/admin/users/delete", (req, res) => {
  const name = String(req.body?.username || "");
  const user = db.prepare("SELECT role FROM users WHERE username = ?").get(name);
  if (user?.role !== "student") return res.status(400).json({ error: "Student nahi mila" });
  deleteStudentFaceData(name);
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
