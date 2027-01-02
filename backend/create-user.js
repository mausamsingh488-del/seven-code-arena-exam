const { randomUUID } = require("node:crypto");
const { db, hashPassword } = require("./db");

const [username, password, role = "student"] = process.argv.slice(2);
if (!username || !password) {
  console.log("Aise likho: node create-user.js naam password admin");
  process.exit(1);
}

const existing = db.prepare("SELECT user_id FROM users WHERE username = ?").get(username);
const userId = existing?.user_id || randomUUID();
const salt = randomUUID();
db.prepare("INSERT OR REPLACE INTO users (username, salt, hash, role, user_id) VALUES (?, ?, ?, ?, ?)")
  .run(username, salt, hashPassword(password, salt), role, userId);
console.log("User ban gaya:", username, role);