const express = require("express");
const { randomUUID } = require("node:crypto");
const { db, hashPassword } = require("./db");

const app = express();
app.use(express.json());

const DURATION = 300;
const questions = [
  { id: 1, text: "2 + 2 = ?", options: ["3", "4", "5"], answer: "4" },
  { id: 2, text: "JS mein constant kaise banate hain?", options: ["var", "let", "const"], answer: "const" },
];

const getAttempt = (name) => db.prepare("SELECT * FROM attempts WHERE username = ?").get(name);
const isLate = (a) => Date.now() > a.ends + 5000;

app.post("/api/login", (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(String(username));
  if (!user || hashPassword(String(password), user.salt) !== user.hash) {
    return res.status(401).json({ error: "Naam ya password galat hai" });
  }
  const token = randomUUID();
  db.prepare("INSERT INTO tokens VALUES (?, ?, ?)")
    .run(token, user.username, Date.now() + 8 * 60 * 60 * 1000);
  res.json({ token, role: user.role });
});

// iske neeche har route ke liye login zaroori
app.use("/api", (req, res, next) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  req.user = db.prepare(`SELECT users.username, users.role FROM tokens
    JOIN users ON users.username = tokens.username
    WHERE token = ? AND expires > ?`).get(token, Date.now());
  if (!req.user) return res.status(401).json({ error: "Pehle login karo" });
  next();
});

app.get("/api/questions", (req, res) => {
  res.json(questions.map(({ answer, ...rest }) => rest));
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
    result: a.score === null ? null : { score: a.score, total: questions.length },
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

// sirf admin
app.use("/api/admin", (req, res, next) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sirf admin" });
  next();
});

app.get("/api/admin/report", (req, res) => {
  res.json({
    results: db.prepare("SELECT username, score FROM attempts").all(),
    events: db.prepare("SELECT * FROM logs").all(),
  });
});

app.post("/api/admin/reset", (req, res) => {
  db.prepare("DELETE FROM attempts WHERE username = ?").run(String(req.body?.username));
  res.json({ done: true });
});

app.listen(5000, (error) => {
  if (error) throw error;
  console.log("Server: http://localhost:5000");
});
