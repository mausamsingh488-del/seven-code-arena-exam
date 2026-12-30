const { DatabaseSync } = require("node:sqlite");
const { scryptSync } = require("node:crypto");

// online DB_PATH se, laptop par exam.db
const db = new DatabaseSync(process.env.DB_PATH || "exam.db");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT);
  CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, username TEXT, expires INTEGER);
  CREATE TABLE IF NOT EXISTS attempts (username TEXT PRIMARY KEY, ends INTEGER, score INTEGER, answers TEXT);
  CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, username TEXT, what TEXT, time TEXT);
`);

const hashPassword = (password, salt) => scryptSync(password, salt, 32).toString("hex");

module.exports = { db, hashPassword };