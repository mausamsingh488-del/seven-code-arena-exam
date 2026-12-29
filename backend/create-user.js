const { randomUUID } = require("node:crypto");
const { db, hashPassword } = require("./db");

const [username, password, role = "student"] = process.argv.slice(2);
if (!username || !password) {
  console.log("Aise likho: node create-user.js naam password admin");
  process.exit(1);
}

const salt = randomUUID();
db.prepare("INSERT OR REPLACE INTO users VALUES (?, ?, ?, ?)")
  .run(username, salt, hashPassword(password, salt), role);
console.log("User ban gaya:", username, role);