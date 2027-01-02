const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "proctor-test-"));
const dbPath = path.join(tempDir, "test.db");
const legacyDbPath = path.join(tempDir, "legacy.db");
const port = 5055 + Math.floor(Math.random() * 400);
const BASE = `http://localhost:${port}/api/`;

const adminUser = "adm_" + randomBytes(4).toString("hex");
const adminPass = randomBytes(12).toString("hex");
const studentUser = "stu_" + randomBytes(4).toString("hex");
const studentPass = randomBytes(12).toString("hex");
const lockUser = "lock_" + randomBytes(4).toString("hex");
const lockPass = randomBytes(12).toString("hex");
const lateUser = "late_" + randomBytes(4).toString("hex");
const latePass = randomBytes(12).toString("hex");

let server;
let adminToken;
let studentToken;

async function call(url, token, body) {
  const res = await fetch(BASE + url, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://localhost:${port}/`);
      if (r.ok || r.status === 404) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Test server start nahi hua");
}

function removeTempDir() {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

before(async () => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: dbPath,
      ADMIN_USER: adminUser,
      ADMIN_PASS: adminPass,
      DEMO_USER: studentUser,
      DEMO_PASS: studentPass,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForServer();

  const adm = await call("login", "", { username: adminUser, password: adminPass });
  assert.equal(adm.status, 200);
  assert.equal(adm.data.role, "admin");
  adminToken = adm.data.token;

  const stu = await call("login", "", { username: studentUser, password: studentPass });
  assert.equal(stu.status, 200);
  assert.equal(stu.data.role, "student");
  studentToken = stu.data.token;
});

after(async () => {
  if (server && !server.killed) {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
  removeTempDir();
});

describe("Login aur access control", () => {
  it("galat password par 401 aur 5 galat koshish ke baad 429 lock", async () => {
    await call("admin/users", adminToken, { username: lockUser, password: lockPass });

    for (let i = 0; i < 5; i++) {
      const fail = await call("login", "", { username: lockUser, password: "wrong-" + i });
      assert.equal(fail.status, 401);
    }

    // Sahi password par bhi lock rehna chahiye
    const locked = await call("login", "", { username: lockUser, password: lockPass });
    assert.equal(locked.status, 429);
  });

  it("bina valid token ke API 401 deti hai", async () => {
    const res = await call("questions?examId=1", "galat-token");
    assert.equal(res.status, 401);
  });

  it("student ko admin APIs par 403 milta hai", async () => {
    assert.equal((await call("admin/report?examId=1", studentToken)).status, 403);
    assert.equal((await call("admin/exams", studentToken)).status, 403);
    assert.equal((await call("admin/questions?examId=1", studentToken)).status, 403);
    assert.equal((await call("admin/users", studentToken)).status, 403);
    assert.equal((await call("admin/reset", studentToken, { username: studentUser, examId: 1 })).status, 403);
  });

  it("student bina start kiye questions nahi dekh sakta, admin dekh sakta hai", async () => {
    const blocked = await call("questions?examId=1", studentToken);
    assert.equal(blocked.status, 403);

    const adminQs = await call("questions?examId=1", adminToken);
    assert.equal(adminQs.status, 200);
    assert.ok(adminQs.data.length >= 2);
    assert.ok(adminQs.data.every((q) => !("answer" in q)));
  });

  it("start karne ke baad student ko questions milte hain par answer nahi dikhta", async () => {
    const start1 = await call("start", studentToken, { examId: 1 });
    assert.equal(start1.status, 200);

    const qs = await call("questions?examId=1", studentToken);
    assert.equal(qs.status, 200);
    assert.ok(qs.data.length >= 2);
    assert.ok(qs.data.every((q) => !("answer" in q)));
  });
});

describe("Exam save, submit aur time khatam hone par lock", () => {
  it("save, reload, submit aur double-submit safety", async () => {
    const start1 = await call("start", studentToken, { examId: 1 });
    assert.equal(start1.status, 200);
    assert.ok(start1.data.timeLeft > 0 && start1.data.timeLeft <= 300);

    const qs = await call("questions?examId=1", studentToken);
    const adminQs = await call("admin/questions?examId=1", adminToken);
    const q1 = adminQs.data[0];

    const answers = { [q1.id]: q1.answer };
    const saved = await call("save", studentToken, { examId: 1, answers });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.saved, true);

    const reload = await call("start", studentToken, { examId: 1 });
    assert.deepEqual(reload.data.answers, answers);

    const submitted = await call("submit", studentToken, { examId: 1, answers });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.score, 1);
    assert.equal(submitted.data.total, qs.data.length);

    // Dobara submit se score nahi badalna chahiye
    const submittedAgain = await call("submit", studentToken, { examId: 1, answers: {} });
    assert.equal(submittedAgain.status, 200);
    assert.equal(submittedAgain.data.score, 1);

    // Submit ke baad save band
    const lateSave = await call("save", studentToken, { examId: 1, answers: {} });
    assert.equal(lateSave.status, 400);
  });

  it("time khatam hone ke baad save band aur submit last saved answers se hota hai", async () => {
    await call("admin/users", adminToken, { username: lateUser, password: latePass });
    const login = await call("login", "", { username: lateUser, password: latePass });
    assert.equal(login.status, 200);

    const adminQs = await call("admin/questions?examId=1", adminToken);
    const q1 = adminQs.data[0];
    const q2 = adminQs.data[1];

    await call("start", login.data.token, { examId: 1 });
    // Sirf q1 sahi save karo
    await call("save", login.data.token, { examId: 1, answers: { [q1.id]: q1.answer } });

    // Temp DB mein time ko past mein set karo (5s grace window ke bahar)
    const testDb = new DatabaseSync(dbPath);
    testDb.prepare("UPDATE attempts SET ends = ? WHERE username = ? AND exam_id = 1")
      .run(Date.now() - 10_000, lateUser);
    testDb.close();

    const blockedSave = await call("save", login.data.token, {
      examId: 1,
      answers: { [q1.id]: q1.answer, [q2.id]: q2.answer },
    });
    assert.equal(blockedSave.status, 400);
    assert.equal(blockedSave.data.saved, false);

    // Submit body mein q2 bhi bhejo — server ko sirf saved q1 hi ginna chahiye
    const lateSubmit = await call("submit", login.data.token, {
      examId: 1,
      answers: { [q1.id]: q1.answer, [q2.id]: q2.answer },
    });
    assert.equal(lateSubmit.status, 200);
    assert.equal(lateSubmit.data.score, 1);
  });
});

describe("Multiple exams aur violation limit", () => {
  it("exam create/edit/band-chalu, student filter aur per-exam report/reset", async () => {
    const created = await call("admin/exams", adminToken, {
      title: "HTML Test",
      duration_minutes: 2,
      violation_limit: 2,
    });
    assert.equal(created.status, 200);
    const examId = created.data.id;

    // Band karo -> student ko nahi dikhna chahiye aur start 403
    await call("admin/exams/update", adminToken, {
      id: examId,
      title: "HTML Basics",
      duration_minutes: 3,
      active: false,
    });
    const hiddenList = await call("exams", studentToken);
    assert.ok(hiddenList.data.every((e) => e.id !== examId));
    assert.equal((await call("start", studentToken, { examId })).status, 403);
    assert.equal((await call("questions?examId=" + examId, studentToken)).status, 403);

    // Chalu karo aur question jodo
    await call("admin/exams/update", adminToken, { id: examId, active: true });
    await call("admin/questions", adminToken, {
      examId,
      text: "H1 tag kya hai?",
      options: ["heading", "image"],
      answer: "heading",
    });

    // Start se pehle student ko questions nahi milne chahiye (403)
    assert.equal((await call("questions?examId=" + examId, studentToken)).status, 403);

    const start = await call("start", studentToken, { examId });
    assert.equal(start.status, 200);
    assert.equal(start.data.title, "HTML Basics");
    assert.ok(start.data.timeLeft > 170 && start.data.timeLeft <= 180);
    assert.equal(start.data.violationLimit, 2);

    const qs = await call("questions?examId=" + examId, studentToken);
    assert.equal(qs.status, 200);
    assert.equal(qs.data.length, 1);
    assert.ok(!("answer" in qs.data[0]));

    // Answer save karo (auto-submit ke waqt yahi grade hona chahiye)
    await call("save", studentToken, { examId, answers: { [qs.data[0].id]: "heading" } });

    // Non-violations count nahi hone chahiye
    for (const nv of ["Wapas aaya", "Fullscreen on", "Chehra wapas theek"]) {
      const r = await call("event", studentToken, { examId, what: nv });
      assert.equal(r.data.counted, false);
      assert.equal(r.data.violations, 0);
    }

    // 1st violation count hoga
    const v1 = await call("event", studentToken, { examId, what: "Tab chhoda" });
    assert.equal(v1.data.counted, true);
    assert.equal(v1.data.violations, 1);
    assert.equal(v1.data.remaining, 1);
    assert.equal(v1.data.autoSubmitted, false);

    // Turant doosra event (burst/dedupe) double-count nahi hona chahiye
    const burst = await call("event", studentToken, { examId, what: "Fullscreen band" });
    assert.equal(burst.data.counted, false);
    assert.equal(burst.data.violations, 1);
    assert.equal(burst.data.autoSubmitted, false);

    // Report mein violations ki ginti auto-submit counter (1) ke barabar ho, logs dono rahein
    const repMid = await call("admin/report?examId=" + examId, adminToken);
    const rowMid = repMid.data.students.find((s) => s.username === studentUser);
    assert.equal(rowMid.violations, 1);
    assert.equal(rowMid.attemptViolations, 1);
    assert.equal(rowMid.totalViolationLogs, 2);
    assert.equal(repMid.data.events.length, 5);

    // Cooldown ke baad 2nd violation par auto-submit
    await new Promise((r) => setTimeout(r, 4200));
    const v2 = await call("event", studentToken, { examId, what: "Chehra nahi dikha" });
    assert.equal(v2.data.autoSubmitted, true);
    assert.equal(v2.data.result.score, 1);
    assert.equal(v2.data.result.total, 1);

    // Admin report mein auto-submit aur violations === attemptViolations === 2 dikhne chahiye
    const rep = await call("admin/report?examId=" + examId, adminToken);
    const stuRow = rep.data.students.find((s) => s.username === studentUser);
    assert.equal(stuRow.status, "auto-submit");
    assert.equal(stuRow.autoSubmitted, true);
    assert.equal(stuRow.violations, 2);
    assert.equal(stuRow.attemptViolations, 2);

    // Reset se attempt aur violations ginti 0 honi chahiye, par purane logs safe aur exam 1 safe
    await call("admin/reset", adminToken, { username: studentUser, examId });
    const repAfter = await call("admin/report?examId=" + examId, adminToken);
    const rowAfter = repAfter.data.students.find((s) => s.username === studentUser);
    assert.equal(rowAfter.status, "shuru nahi hua");
    assert.equal(rowAfter.violations, 0);
    assert.equal(rowAfter.attemptViolations, 0);
    assert.equal(repAfter.data.events.length, 6);

    const repExam1 = await call("admin/report?examId=1", adminToken);
    const rowExam1 = repExam1.data.students.find((s) => s.username === studentUser);
    assert.equal(rowExam1.status, "submit ho gaya");
  });

  it("violation_limit = 0 par auto-submit band rehta hai aur report violations 0 dikhata hai", async () => {
    const created = await call("admin/exams", adminToken, {
      title: "Practice Exam",
      duration_minutes: 5,
      violation_limit: 0,
    });
    const examId = created.data.id;
    await call("start", studentToken, { examId });
    const ev = await call("event", studentToken, { examId, what: "Tab chhoda" });
    assert.equal(ev.data.counted, false);
    assert.equal(ev.data.autoSubmitted, false);
    assert.equal(ev.data.limit, 0);

    const rep = await call("admin/report?examId=" + examId, adminToken);
    const stuRow = rep.data.students.find((s) => s.username === studentUser);
    assert.equal(stuRow.violations, 0);
    assert.equal(rep.data.events.length, 1);
  });

  it("logs ka time Asia/Kolkata (IST) mein save aur format hota hai", async () => {
    const istPattern = /^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2} (am|pm) IST$/i;
    await call("event", studentToken, { examId: 1, what: "Tab chhoda" });

    // Purana UTC ISO log directly DB mein daalo -> report usse IST (+05:30) mein dikhaye
    const testDb = new DatabaseSync(dbPath);
    testDb.prepare("INSERT INTO logs (username, exam_id, what, time) VALUES (?, 1, ?, ?)")
      .run(studentUser, "Fullscreen band", "2027-01-02T00:00:00.000Z");
    testDb.close();

    const rep = await call("admin/report?examId=1", adminToken);
    const freshLog = rep.data.events.find((e) => e.what === "Tab chhoda");
    const utcLog = rep.data.events.find((e) => e.what === "Fullscreen band");

    assert.match(freshLog.time, istPattern);
    assert.equal(utcLog.time, "02/01/2027, 05:30:00 am IST");
  });

  it("question add aur delete per exam kaam karta hai", async () => {
    const add = await call("admin/questions", adminToken, {
      examId: 1,
      text: "Temp Q?",
      options: ["A", "B"],
      answer: "A",
    });
    assert.equal(add.status, 200);
    const qs = await call("admin/questions?examId=1", adminToken);
    const found = qs.data.find((q) => q.text === "Temp Q?");
    assert.ok(found);
    const del = await call("admin/questions/delete", adminToken, { id: found.id });
    assert.equal(del.status, 200);
    const qsAfter = await call("admin/questions?examId=1", adminToken);
    assert.ok(!qsAfter.data.some((q) => q.id === found.id));
  });
});

describe("Database migration (idempotent)", () => {
  it("purani schema ko do baar migrate karne par bhi data safe rehta hai", () => {
    const legacy = new DatabaseSync(legacyDbPath);
    legacy.exec(`
      CREATE TABLE users (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT);
      CREATE TABLE tokens (token TEXT PRIMARY KEY, username TEXT, expires INTEGER);
      CREATE TABLE attempts (username TEXT PRIMARY KEY, ends INTEGER, score INTEGER, answers TEXT);
      CREATE TABLE logs (id INTEGER PRIMARY KEY, username TEXT, what TEXT, time TEXT);
      CREATE TABLE questions (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, options TEXT, answer TEXT);
      CREATE TABLE events (id INTEGER PRIMARY KEY, what TEXT, time TEXT);
    `);
    legacy.prepare("INSERT INTO users VALUES ('old_stu', 's', 'h', 'student')").run();
    legacy.prepare("INSERT INTO questions (text, options, answer) VALUES ('Q?', '[\"1\",\"2\"]', '1')").run();
    legacy.prepare("INSERT INTO attempts VALUES ('old_stu', 123456, 1, '{}')").run();
    legacy.prepare("INSERT INTO logs (username, what, time) VALUES ('old_stu', 'Tab chhoda', 'now')").run();
    legacy.prepare("INSERT INTO events (what, time) VALUES ('legacy', 'now')").run();
    legacy.close();

    // Do baar migration chalao
    for (let i = 0; i < 2; i++) {
      execFileSync(process.execPath, ["-e", "require('./db.js')"], {
        cwd: __dirname,
        env: { ...process.env, DB_PATH: legacyDbPath },
      });
    }

    const migrated = new DatabaseSync(legacyDbPath, { readOnly: true });
    const exams = migrated.prepare("SELECT * FROM exams").all();
    assert.equal(exams.length, 1);
    assert.equal(exams[0].title, "JavaScript Test");
    assert.equal(exams[0].duration_minutes, 5);
    assert.equal(exams[0].active, 1);
    assert.equal(exams[0].violation_limit, 5);

    assert.equal(migrated.prepare("SELECT COUNT(*) as c FROM users").get().c, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) as c FROM questions WHERE exam_id = ?").get(exams[0].id).c, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) as c FROM logs WHERE exam_id = ?").get(exams[0].id).c, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) as c FROM attempts WHERE exam_id = ? AND score = 1").get(exams[0].id).c, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) as c FROM events").get().c, 1);

    const attCols = migrated.prepare("PRAGMA table_info(attempts)").all();
    const pkCols = attCols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    assert.deepEqual(pkCols, ["username", "exam_id"]);
    assert.ok(attCols.some((c) => c.name === "violation_count"));
    assert.ok(attCols.some((c) => c.name === "auto_submitted"));
    assert.ok(attCols.some((c) => c.name === "last_violation_at"));
    migrated.close();
  });
});
