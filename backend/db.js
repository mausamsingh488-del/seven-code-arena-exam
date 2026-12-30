const { DatabaseSync } = require("node:sqlite");
const { scryptSync, randomUUID } = require("node:crypto");

const db = new DatabaseSync(process.env.DB_PATH || "exam.db");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT);
  CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, username TEXT, expires INTEGER);
  CREATE TABLE IF NOT EXISTS attempts (username TEXT PRIMARY KEY, ends INTEGER, score INTEGER, answers TEXT);
  CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, username TEXT, what TEXT, time TEXT);
`);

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

module.exports = { db, hashPassword };
