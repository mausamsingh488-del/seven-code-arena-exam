const express = require("express");
const { randomUUID } = require("node:crypto");
const { db, hashPassword } = require("./db");

const app = express();
app.use(express.json());

const DURATION = 300;
const MAX_TRIES = 5;
const LOCK_TIME = 5 * 60 * 1000;
const fails = new Map(); // galat login ki ginti

db.exec("CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, options TEXT, answer TEXT)");

const addQuestion = (text, options, answer) =>
  db.prepare("INSERT INTO questions (text, options, answer) VALUES (?, ?, ?)")
    .run(text, JSON.stringify(options), answer);

const getQuestions = () =>
  db.prepare("SELECT * FROM questions").all()
    .map((q) => ({ ...q, options: JSON.parse(q.options) }));

if (getQuestions().length === 0) {
  addQuestion("2 + 2 = ?", ["3", "4", "5"], "4");
  addQuestion("JS mein constant kaise banate hain?", ["var", "let", "const"], "const");
}

const getAttempt = (name) => db.prepare("SELECT * FROM attempts WHERE username = ?").get(name);
const isLate = (a) => Date.now() > a.ends + 5000;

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

app.get("/api/questions", (req, res) => {
  res.json(getQuestions().map(({ answer, ...rest }) => rest));
});

app.post("/api/start", (req, res) => {
  const name = req.user.username;
  if (!getAttempt(name)) {
    db.prepare("INSERT INTO attempts (username, ends, answers) VALUES (?, ?, '{}')")
      .run(name, Date.now() + DURATION * 1000);
  }
  const a = getAttempt(name);
  res.json({
    timeLeft: Math.max(0, Math.ceil((a.ends - Date.now()) / 1000)),
    answers: JSON.parse(a.answers),
    result: a.score === null ? null : { score: a.score, total: getQuestions().length },
  });
});

app.post("/api/save", (req, res) => {
  const a = getAttempt(req.user.username);
  if (!a || a.score !== null || isLate(a)) return res.status(400).json({ saved: false });
  db.prepare("UPDATE attempts SET answers = ? WHERE username = ?")
    .run(JSON.stringify(req.body?.answers || {}), a.username);
  res.json({ saved: true });
});

app.post("/api/submit", (req, res) => {
  const a = getAttempt(req.user.username);
  if (!a) return res.status(400).json({ error: "Exam shuru nahi hua" });
  const questions = getQuestions();
  let score = a.score;
  if (score === null) {
    const answers = isLate(a) ? JSON.parse(a.answers) : req.body?.answers || {};
    score = questions.filter((q) => answers[q.id] === q.answer).length;
    db.prepare("UPDATE attempts SET score = ? WHERE username = ?").run(score, a.username);
  }
  res.json({ score, total: questions.length });
});

app.post("/api/event", (req, res) => {
  db.prepare("INSERT INTO logs (username, what, time) VALUES (?, ?, ?)")
    .run(req.user.username, String(req.body?.what || ""), new Date().toLocaleString());
  res.json({ saved: true });
});

app.use("/api/admin", (req, res, next) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sirf admin" });
  next();
});

const NON_VIOLATIONS = new Set(["Wapas aaya", "Fullscreen on", "Chehra wapas theek"]);
const isViolation = (what) => {
  const clean = String(what || "").trim();
  return clean.length > 0 && !NON_VIOLATIONS.has(clean);
};

app.get("/api/admin/report", (req, res) => {
  const users = db.prepare("SELECT username FROM users WHERE role = 'student'").all();
  const attempts = db.prepare("SELECT username, score FROM attempts").all();
  const rawEvents = db.prepare("SELECT * FROM logs ORDER BY id DESC").all();
  const totalQuestions = getQuestions().length;

  const attemptMap = new Map(attempts.map((a) => [a.username, a]));
  const eventsByUser = new Map();
  const events = rawEvents.map((e) => {
    const item = { ...e, isViolation: isViolation(e.what) };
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
    const violations = userLogs.filter((e) => e.isViolation).length;
    const status = !attempt
      ? "shuru nahi hua"
      : attempt.score === null
        ? "chal raha hai"
        : "submit ho gaya";
    return {
      username,
      score: attempt ? attempt.score : null,
      total: totalQuestions,
      violations,
      status,
      logs: userLogs,
    };
  });

  res.json({ results: attempts, events, students, totalQuestions });
});

app.post("/api/admin/reset", (req, res) => {
  db.prepare("DELETE FROM attempts WHERE username = ?").run(String(req.body?.username));
  res.json({ done: true });
});

app.get("/api/admin/questions", (req, res) => res.json(getQuestions()));

app.post("/api/admin/questions", (req, res) => {
  const text = String(req.body?.text || "").trim();
  const options = (Array.isArray(req.body?.options) ? req.body.options : [])
    .map((o) => String(o).trim()).filter(Boolean);
  const answer = String(req.body?.answer || "").trim();

  if (!text || options.length < 2 || new Set(options).size !== options.length || !options.includes(answer)) {
    return res.status(400).json({ error: "Question, 2 alag options aur sahi jawab zaroori hai" });
  }
  addQuestion(text, options, answer);
  res.json({ done: true });
});

app.post("/api/admin/questions/delete", (req, res) => {
  db.prepare("DELETE FROM questions WHERE id = ?").run(Number(req.body?.id));
  res.json({ done: true });
});

app.listen(5000, (error) => {
  if (error) throw error;
  console.log("Server: http://localhost:5000");
});

// build kiya hua frontend isi server se dikhao
app.use(express.static(require("node:path").join(__dirname, "../frontend/dist")));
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