const express = require("express");
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");

const app = express();
app.use(express.json());

const db = new DatabaseSync("exam.db");
db.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, what TEXT, time TEXT)");
db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, ends INTEGER, score INTEGER)");
db.exec("CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, answers TEXT)"); // naya

const DURATION = 300;
const questions = [
  { id: 1, text: "2 + 2 = ?", options: ["3", "4", "5"], answer: "4" },
  { id: 2, text: "JS mein constant kaise banate hain?", options: ["var", "let", "const"], answer: "const" },
];

const find = (id) => db.prepare("SELECT * FROM sessions WHERE id = ?").get(String(id || ""));
const isLate = (s) => Date.now() > s.ends + 5000;
const saved = (id) => {
  const row = db.prepare("SELECT answers FROM drafts WHERE id = ?").get(id);
  return row ? JSON.parse(row.answers) : {};
};

app.get("/questions", (req, res) => {
  res.json(questions.map(({ answer, ...rest }) => rest));
});

app.post("/submit/start", (req, res) => {
  let s = find(req.body?.id);
  if (!s) {
    s = { id: randomUUID(), ends: Date.now() + DURATION * 1000, score: null };
    db.prepare("INSERT INTO sessions (id, ends) VALUES (?, ?)").run(s.id, s.ends);
  }
  res.json({
    id: s.id,
    timeLeft: Math.max(0, Math.ceil((s.ends - Date.now()) / 1000)),
    answers: saved(s.id),
    result: s.score === null ? null : { score: s.score, total: questions.length },
  });
});

// jawab save karo
app.post("/submit/save", (req, res) => {
  const s = find(req.body?.id);
  if (!s || s.score !== null || isLate(s)) return res.status(400).json({ saved: false });

  db.prepare("INSERT OR REPLACE INTO drafts (id, answers) VALUES (?, ?)")
    .run(s.id, JSON.stringify(req.body.answers || {}));
  res.json({ saved: true });
});

app.post("/submit", (req, res) => {
  const s = find(req.body?.id);
  if (!s) return res.status(400).json({ error: "Exam shuru nahi hua" });

  let score = s.score;
  if (score === null) {
    // der ho gayi to sirf time par save hue jawab gine jayenge
    const answers = isLate(s) ? saved(s.id) : req.body.answers || {};
    score = questions.filter((q) => answers[q.id] === q.answer).length;
    db.prepare("UPDATE sessions SET score = ? WHERE id = ?").run(score, s.id);
  }
  res.json({ score, total: questions.length });
});

app.post("/submit/event", (req, res) => {
  db.prepare("INSERT INTO events (what, time) VALUES (?, ?)")
    .run(String(req.body?.what || ""), new Date().toLocaleString());
  res.json({ saved: true });
});

app.get("/events", (req, res) => {
  res.json(db.prepare("SELECT * FROM events").all());
});

app.listen(5000, (error) => {
  if (error) throw error;
  console.log("Server: http://localhost:5000");
});