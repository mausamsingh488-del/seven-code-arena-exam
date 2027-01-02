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
const snapshotDir = path.join(tempDir, "snapshots");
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

async function call(url, token, body, extraHeaders = {}) {
  const res = await fetch(BASE + url, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function grantParentConsent(username) {
  const res = await call("admin/parent-consent", adminToken, {
    username,
    parentName: "Test Parent",
    method: "Signed Paper Form",
    consentDate: "2027-01-02",
  });
  assert.equal(res.status, 200);
  return res;
}

async function markCameraReady(token, examId) {
  const res = await call("camera-ready", token, {
    examId,
    cameraOn: true,
    faceDetectionReady: true,
  });
  assert.equal(res.status, 200);
  return res;
}

async function startWithCamera(token, examId) {
  await markCameraReady(token, examId);
  return call("start", token, { examId });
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
      SNAPSHOT_DIR: snapshotDir,
      TRUST_PROXY: "1",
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
  await grantParentConsent(studentUser);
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
    assert.equal((await call("admin/parent-consent", studentToken, {
      username: studentUser,
      parentName: "P",
      method: "Email",
      consentDate: "2027-01-02",
    })).status, 403);
    assert.equal((await call("admin/parent-consent/revoke", studentToken, { username: studentUser })).status, 403);
    assert.equal((await call("admin/camera-exempt", studentToken, { username: studentUser, examId: 1, reason: "test" })).status, 403);
    assert.equal((await call("admin/camera-exempt/revoke", studentToken, { username: studentUser, examId: 1 })).status, 403);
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
    const start1 = await startWithCamera(studentToken, 1);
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
    await grantParentConsent(lateUser);
    const login = await call("login", "", { username: lateUser, password: latePass });
    assert.equal(login.status, 200);

    const adminQs = await call("admin/questions?examId=1", adminToken);
    const q1 = adminQs.data[0];
    const q2 = adminQs.data[1];

    await startWithCamera(login.data.token, 1);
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

    const start = await startWithCamera(studentToken, examId);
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

  it("violation_limit = 0 par violations ginte hain par auto-submit band rehta hai", async () => {
    const created = await call("admin/exams", adminToken, {
      title: "Practice Exam",
      duration_minutes: 5,
      violation_limit: 0,
    });
    const examId = created.data.id;
    await startWithCamera(studentToken, examId);
    const ev = await call("event", studentToken, { examId, what: "Tab chhoda" });
    assert.equal(ev.data.counted, true);
    assert.equal(ev.data.violations, 1);
    assert.equal(ev.data.autoSubmitted, false);
    assert.equal(ev.data.limit, 0);
    assert.equal(ev.data.remaining, null);

    const rep = await call("admin/report?examId=" + examId, adminToken);
    const stuRow = rep.data.students.find((s) => s.username === studentUser);
    assert.equal(stuRow.violations, 1);
    assert.equal(stuRow.status, "chal raha hai");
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

describe("Random questions, options aur question_limit", () => {
  it("invalid question_limit par 400 deta hai", async () => {
    assert.equal((await call("admin/exams", adminToken, {
      title: "Bad Limit 1",
      duration_minutes: 5,
      question_limit: -1,
    })).status, 400);
    assert.equal((await call("admin/exams", adminToken, {
      title: "Bad Limit 2",
      duration_minutes: 5,
      question_limit: 2.5,
    })).status, 400);
    assert.equal((await call("admin/exams", adminToken, {
      title: "Bad Limit 3",
      duration_minutes: 5,
      question_limit: 501,
    })).status, 400);
  });

  it("order reload par same rehta hai, question_limit aur scoring sahi kaam karte hain", async () => {
    const created = await call("admin/exams", adminToken, {
      title: "Random Bank Test",
      duration_minutes: 10,
      violation_limit: 5,
      question_limit: 4,
    });
    assert.equal(created.status, 200);
    const examId = created.data.id;

    // 10 questions aur 4 options each add karo
    for (let i = 1; i <= 10; i++) {
      const added = await call("admin/questions", adminToken, {
        examId,
        text: `Bank Q${i}`,
        options: [`Opt${i}_A`, `Opt${i}_B`, `Opt${i}_C`, `Opt${i}_D`],
        answer: `Opt${i}_B`,
      });
      assert.equal(added.status, 200);
    }

    // Student list mein effective count (4) aur bankCount (10) dikhna chahiye
    const listBefore = await call("exams", studentToken);
    const exInfo = listBefore.data.find((e) => e.id === examId);
    assert.equal(exInfo.questionCount, 4);
    assert.equal(exInfo.bankCount, 10);

    // 3 students ke orders compare karo (random subset / order check)
    const tokens = [studentToken];
    const extraUsers = [];
    for (let i = 0; i < 2; i++) {
      const u = "rnd_" + randomBytes(4).toString("hex");
      const p = randomBytes(12).toString("hex");
      await call("admin/users", adminToken, { username: u, password: p });
      await grantParentConsent(u);
      const lg = await call("login", "", { username: u, password: p });
      assert.equal(lg.status, 200);
      tokens.push(lg.data.token);
      extraUsers.push(u);
    }

    const signatures = [];
    const firstOrders = [];
    for (const tk of tokens) {
      const st = await startWithCamera(tk, examId);
      assert.equal(st.status, 200);
      assert.equal(st.data.total, 4);
      const q1 = await call("questions?examId=" + examId, tk);
      assert.equal(q1.status, 200);
      assert.equal(q1.data.length, 4);
      assert.ok(q1.data.every((q) => !("answer" in q) && q.options.length === 4));

      // Reload simulation: start + questions dobara call karo -> bilkul same order
      await call("start", tk, { examId });
      const q2 = await call("questions?examId=" + examId, tk);
      assert.deepEqual(q2.data, q1.data);

      signatures.push(JSON.stringify(q1.data.map((q) => ({ id: q.id, options: q.options }))));
      firstOrders.push(q1.data);
    }
    assert.ok(new Set(signatures).size > 1, "Students ko alag random order milna chahiye");

    // Admin bank se answer map lo aur verify karo ki sirf assigned 4 sawaal hi score hon
    const bank = (await call("admin/questions?examId=" + examId, adminToken)).data;
    const bankMap = new Map(bank.map((q) => [q.id, q]));
    const assigned = firstOrders[0];
    const assignedIds = new Set(assigned.map((q) => q.id));
    const unassigned = bank.filter((q) => !assignedIds.has(q.id));
    assert.ok(unassigned.length === 6);

    // 2 assigned sahi, 2 assigned galat + saare unassigned sahi bhejo -> score = 2, total = 4
    const payload = {
      [assigned[0].id]: bankMap.get(assigned[0].id).answer,
      [assigned[1].id]: bankMap.get(assigned[1].id).answer,
      [assigned[2].id]: assigned[2].options.find((o) => o !== bankMap.get(assigned[2].id).answer),
      [assigned[3].id]: assigned[3].options.find((o) => o !== bankMap.get(assigned[3].id).answer),
    };
    for (const uq of unassigned) {
      payload[uq.id] = uq.answer;
    }

    const saved = await call("save", studentToken, { examId, answers: payload });
    assert.equal(saved.status, 200);
    const reloaded = await call("start", studentToken, { examId });
    assert.equal(Object.keys(reloaded.data.answers).length, 4);

    const submitted = await call("submit", studentToken, { examId, answers: payload });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.score, 2);
    assert.equal(submitted.data.total, 4);

    const rep = await call("admin/report?examId=" + examId, adminToken);
    const stuRow = rep.data.students.find((s) => s.username === studentUser);
    assert.equal(stuRow.score, 2);
    assert.equal(stuRow.total, 4);
    assert.equal(rep.data.totalQuestions, 10);

    // question_limit badha kar bank se bada karo (e.g. 50) -> naya student saare 10 paaye, purane ka 4 safe
    await call("admin/exams/update", adminToken, { id: examId, question_limit: 50 });
    const fullUser = "full_" + randomBytes(4).toString("hex");
    const fullPass = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: fullUser, password: fullPass });
    await grantParentConsent(fullUser);
    const fullLogin = await call("login", "", { username: fullUser, password: fullPass });
    await startWithCamera(fullLogin.data.token, examId);
    const fullQs = await call("questions?examId=" + examId, fullLogin.data.token);
    assert.equal(fullQs.data.length, 10);

    const oldReload = await call("questions?examId=" + examId, studentToken);
    assert.deepEqual(oldReload.data, assigned);
  });
});

describe("Single active login per student", () => {
  it("naya login purana token band karta hai, attempt aur saved answers bachte hain, report mein log aata hai", async () => {
    const u = "sng_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    await grantParentConsent(u);

    const created = await call("admin/exams", adminToken, {
      title: "Single Login Exam",
      duration_minutes: 10,
      violation_limit: 5,
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, {
      examId,
      text: "1 + 1 = ?",
      options: ["1", "2", "3"],
      answer: "2",
    });

    // Pehla login -> exam start + answer save
    const login1 = await call("login", "", { username: u, password: p });
    assert.equal(login1.status, 200);
    const token1 = login1.data.token;

    const start1 = await startWithCamera(token1, examId);
    assert.equal(start1.status, 200);
    const qs1 = await call("questions?examId=" + examId, token1);
    const savedAnswers = { [qs1.data[0].id]: "2" };
    assert.equal((await call("save", token1, { examId, answers: savedAnswers })).status, 200);

    // Doosra login -> token1 band, token2 active, attempt + saved answers safe
    const login2 = await call("login", "", { username: u, password: p });
    assert.equal(login2.status, 200);
    const token2 = login2.data.token;

    assert.equal((await call("exams", token1)).status, 401);
    assert.equal((await call("questions?examId=" + examId, token1)).status, 401);
    assert.equal((await call("save", token1, { examId, answers: {} })).status, 401);

    const resume = await call("start", token2, { examId });
    assert.equal(resume.status, 200);
    assert.equal(resume.data.result, null);
    assert.deepEqual(resume.data.answers, savedAnswers);
    const qs2 = await call("questions?examId=" + examId, token2);
    assert.deepEqual(qs2.data, qs1.data);

    // Report mein "Doosri jagah se login" log hona chahiye (attempt auto-submit nahi)
    const rep = await call("admin/report?examId=" + examId, adminToken);
    const stuRow = rep.data.students.find((s) => s.username === u);
    assert.equal(stuRow.status, "chal raha hai");
    const loginLogs = stuRow.logs.filter((l) => l.what === "Doosri jagah se login");
    assert.equal(loginLogs.length, 1);
    assert.equal(loginLogs[0].isViolation, true);

    // Normal logout ke baad naya login -> extra "Doosri jagah se login" log nahi aana chahiye
    assert.equal((await call("logout", token2, {})).status, 200);
    assert.equal((await call("exams", token2)).status, 401);
    const login3 = await call("login", "", { username: u, password: p });
    assert.equal(login3.status, 200);
    const repAfterLogout = await call("admin/report?examId=" + examId, adminToken);
    const stuRowAfter = repAfterLogout.data.students.find((s) => s.username === u);
    assert.equal(stuRowAfter.logs.filter((l) => l.what === "Doosri jagah se login").length, 1);

    // Admin ke multiple logins ek saath chal sakte hain
    const adminLogin2 = await call("login", "", { username: adminUser, password: adminPass });
    assert.equal(adminLogin2.status, 200);
    assert.equal((await call("admin/exams", adminToken)).status, 200);
    assert.equal((await call("admin/exams", adminLogin2.data.token)).status, 200);
  });

  it("bina active attempt ke doosra login default exam report mein log hota hai", async () => {
    const u = "idle_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });

    const l1 = await call("login", "", { username: u, password: p });
    assert.equal(l1.status, 200);
    const l2 = await call("login", "", { username: u, password: p });
    assert.equal(l2.status, 200);

    assert.equal((await call("exams", l1.data.token)).status, 401);
    assert.equal((await call("exams", l2.data.token)).status, 200);

    const rep = await call("admin/report?examId=1", adminToken);
    const stuRow = rep.data.students.find((s) => s.username === u);
    assert.ok(stuRow.logs.some((l) => l.what === "Doosri jagah se login"));
  });
});

describe("Bug fixes regression checks", () => {
  it("time khatam hone par server bina /api/submit ke saved answers se score banata hai", async () => {
    const u = "exp_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    await grantParentConsent(u);
    const lg = await call("login", "", { username: u, password: p });

    const created = await call("admin/exams", adminToken, {
      title: "Auto Score Exam",
      duration_minutes: 5,
      violation_limit: 5,
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, { examId, text: "Q1", options: ["A", "B"], answer: "A" });
    await call("admin/questions", adminToken, { examId, text: "Q2", options: ["C", "D"], answer: "D" });

    await startWithCamera(lg.data.token, examId);
    const qs = (await call("questions?examId=" + examId, lg.data.token)).data;
    const q1 = qs.find((q) => q.text === "Q1");
    await call("save", lg.data.token, { examId, answers: { [q1.id]: "A" } });

    const testDb = new DatabaseSync(dbPath);
    testDb.prepare("UPDATE attempts SET ends = ? WHERE username = ? AND exam_id = ?")
      .run(Date.now() - 10_000, u, examId);
    testDb.close();

    // Seedha report maango (koi submit call nahi hui) -> server khud score bana de
    const rep = await call("admin/report?examId=" + examId, adminToken);
    const row = rep.data.students.find((s) => s.username === u);
    assert.equal(row.status, "submit ho gaya");
    assert.equal(row.score, 1);
    assert.equal(row.total, 2);
  });

  it("attempt start par questions ka snapshot save hota hai (delete/edit ke baad bhi safe)", async () => {
    const u = "snap_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    await grantParentConsent(u);
    const lg = await call("login", "", { username: u, password: p });

    const created = await call("admin/exams", adminToken, {
      title: "Snapshot Exam",
      duration_minutes: 5,
      violation_limit: 5,
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, { examId, text: "Original Q1", options: ["Yes", "No"], answer: "Yes" });
    await call("admin/questions", adminToken, { examId, text: "Original Q2", options: ["Red", "Blue"], answer: "Blue" });

    await startWithCamera(lg.data.token, examId);
    const beforeQs = (await call("questions?examId=" + examId, lg.data.token)).data;
    const q1 = beforeQs.find((q) => q.text === "Original Q1");
    const q2 = beforeQs.find((q) => q.text === "Original Q2");
    assert.ok(beforeQs.every((q) => !("answer" in q)));

    // Bank se Q2 delete karo aur Q1 ka text & answer badal do
    await call("admin/questions/delete", adminToken, { id: q2.id });
    const testDb = new DatabaseSync(dbPath);
    testDb.prepare("UPDATE questions SET text = ?, answer = ? WHERE id = ?")
      .run("Edited Q1", "No", q1.id);
    testDb.close();

    // Student ko reload par purana snapshot hi dikhe aur scoring purane answer se ho
    const afterQs = (await call("questions?examId=" + examId, lg.data.token)).data;
    assert.deepEqual(afterQs, beforeQs);

    const submitted = await call("submit", lg.data.token, {
      examId,
      answers: { [q1.id]: "Yes", [q2.id]: "Blue" },
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.data.score, 2);
    assert.equal(submitted.data.total, 2);
  });

  it("login lock naam + IP par lagta hai", async () => {
    const u = "iplock_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });

    const u2 = "other_" + randomBytes(4).toString("hex");
    const p2 = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u2, password: p2 });

    const ip1 = { "X-Forwarded-For": "203.0.113.10" };
    const ip2 = { "X-Forwarded-For": "203.0.113.20" };

    for (let i = 0; i < 5; i++) {
      assert.equal((await call("login", "", { username: u, password: "wrong-" + i }, ip1)).status, 401);
    }
    // Same user + same IP locked
    assert.equal((await call("login", "", { username: u, password: p }, ip1)).status, 429);
    // Same user + alag IP unlocked
    assert.equal((await call("login", "", { username: u, password: p }, ip2)).status, 200);
    // Alag user + same IP1 unlocked
    assert.equal((await call("login", "", { username: u2, password: p2 }, ip1)).status, 200);
  });

  it("logout par server token database se delete hota hai", async () => {
    const u = "lout_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    const lg = await call("login", "", { username: u, password: p });
    const tk = lg.data.token;

    const testDb1 = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(testDb1.prepare("SELECT COUNT(*) as c FROM tokens WHERE token = ?").get(tk).c, 1);
    testDb1.close();

    assert.equal((await call("logout", tk, {})).status, 200);
    assert.equal((await call("exams", tk)).status, 401);

    const testDb2 = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(testDb2.prepare("SELECT COUNT(*) as c FROM tokens WHERE token = ?").get(tk).c, 0);
    testDb2.close();
  });

  it("student delete ke baad purane logs naye same-naam account mein nahi dikhte", async () => {
    const sameName = "reuse_" + randomBytes(3).toString("hex");
    const pass1 = randomBytes(12).toString("hex");
    const pass2 = randomBytes(12).toString("hex");

    await call("admin/users", adminToken, { username: sameName, password: pass1 });
    await grantParentConsent(sameName);
    const lg1 = await call("login", "", { username: sameName, password: pass1 });
    await startWithCamera(lg1.data.token, 1);
    await call("event", lg1.data.token, { examId: 1, what: "Tab chhoda" });

    // Student delete karo -> purane logs DB mein safe par user deleted
    assert.equal((await call("admin/users/delete", adminToken, { username: sameName })).status, 200);

    // Same naam se naya student banao
    assert.equal((await call("admin/users", adminToken, { username: sameName, password: pass2 })).status, 200);

    const rep = await call("admin/report?examId=1", adminToken);
    const activeRow = rep.data.students.find((s) => s.username === sameName && !s.deleted);
    const deletedRow = rep.data.students.find((s) => s.username === sameName && s.deleted);

    assert.ok(activeRow);
    assert.equal(activeRow.logs.length, 0);
    assert.equal(activeRow.status, "shuru nahi hua");
    assert.ok(deletedRow);
    assert.equal(deletedRow.logs.filter((l) => l.isViolation).length, 1);
    assert.ok(deletedRow.logs.some((l) => l.what === "Tab chhoda"));
    assert.ok(deletedRow.logs.some((l) => l.what.startsWith("Parent consent darj") && !l.isViolation));
  });
});

describe("Camera aur face detection gate + admin chhoot", () => {
  it("camera aur face detection ke bina exam start 403 hota hai, chhoot aur valid check se khulta hai", async () => {
    const u1 = "cam_" + randomBytes(4).toString("hex");
    const u2 = "exm_" + randomBytes(4).toString("hex");
    const p1 = randomBytes(12).toString("hex");
    const p2 = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u1, password: p1 });
    await call("admin/users", adminToken, { username: u2, password: p2 });
    await grantParentConsent(u1);
    await grantParentConsent(u2);
    const t1 = (await call("login", "", { username: u1, password: p1 })).data.token;
    const t2 = (await call("login", "", { username: u2, password: p2 })).data.token;

    const created = await call("admin/exams", adminToken, {
      title: "Camera Gate Exam",
      duration_minutes: 5,
      violation_limit: 2,
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, { examId, text: "Test?", options: ["A", "B"], answer: "A" });

    // 1. Bina camera-ready ya chhoot ke start blocked
    assert.equal((await call("start", t1, { examId })).status, 403);
    assert.equal((await call("camera-ready", t1, { examId, cameraOn: true, faceDetectionReady: false })).status, 400);
    assert.equal((await call("camera-ready", t1, { examId, cameraOn: false, faceDetectionReady: true })).status, 400);
    assert.equal((await call("start", t1, { examId })).status, 403);

    // 2. Expired camera check -> start blocked
    await markCameraReady(t1, examId);
    const testDb = new DatabaseSync(dbPath);
    testDb.prepare("UPDATE camera_checks SET checked_at = ? WHERE username = ? AND exam_id = ?")
      .run(Date.now() - 5 * 60 * 1000, u1, examId);
    testDb.close();
    assert.equal((await call("start", t1, { examId })).status, 403);

    // 3. Valid camera check -> start 200; reload after expiry still allowed
    assert.equal((await startWithCamera(t1, examId)).status, 200);
    const testDb2 = new DatabaseSync(dbPath);
    testDb2.prepare("UPDATE camera_checks SET checked_at = ? WHERE username = ? AND exam_id = ?")
      .run(Date.now() - 5 * 60 * 1000, u1, examId);
    testDb2.close();
    assert.equal((await call("start", t1, { examId })).status, 200);

    // 4. Admin chhoot validation aur non-violation log
    assert.equal((await call("admin/camera-exempt", adminToken, { username: u2, examId, reason: "a" })).status, 400);
    assert.equal((await call("admin/camera-exempt", adminToken, {
      username: u2,
      examId,
      reason: "Student ka webcam kharab hai",
    })).status, 200);

    const exList = (await call("exams", t2)).data;
    const exInfo = exList.find((e) => e.id === examId);
    assert.equal(exInfo.cameraExempt, true);
    assert.equal(exInfo.cameraExemptReason, "Student ka webcam kharab hai");

    // Bina camera check ke bhi exempt student start kar sake
    assert.equal((await call("start", t2, { examId })).status, 200);

    const rep = (await call("admin/report?examId=" + examId, adminToken)).data;
    const row2 = rep.students.find((s) => s.username === u2);
    assert.equal(row2.cameraExempt, true);
    assert.equal(row2.violations, 0);
    const grantLog = row2.logs.find((l) => l.what.startsWith("Camera chhoot di gayi"));
    assert.ok(grantLog);
    assert.equal(grantLog.isViolation, false);

    // 5. Reset + revoke ke baad dobara camera zaroori
    await call("admin/reset", adminToken, { username: u2, examId });
    await call("admin/camera-exempt/revoke", adminToken, { username: u2, examId });
    assert.equal((await call("start", t2, { examId })).status, 403);
    const repAfter = (await call("admin/report?examId=" + examId, adminToken)).data;
    const row2After = repAfter.students.find((s) => s.username === u2);
    assert.equal(row2After.cameraExempt, false);
    assert.ok(row2After.logs.some((l) => l.what.startsWith("Camera chhoot hatai gayi") && !l.isViolation));
  });
});

describe("Parent consent gate aur withdraw", () => {
  it("parent consent ke bina exam nahi khulta; darj, withdraw aur delete safe hain", async () => {
    const u = "pc_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    const token = (await call("login", "", { username: u, password: p })).data.token;

    const created = await call("admin/exams", adminToken, {
      title: "Consent Gate Exam",
      duration_minutes: 5,
      violation_limit: 2,
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, { examId, text: "Consent Q?", options: ["A", "B"], answer: "A" });

    // 1. Bina consent ke /api/exams mein false aur start/questions 403
    const list0 = (await call("exams", token)).data.find((e) => e.id === examId);
    assert.equal(list0.parentConsentOk, false);
    assert.equal(list0.parentConsentStatus, "missing");
    await markCameraReady(token, examId);
    assert.equal((await call("start", token, { examId })).status, 403);
    assert.equal((await call("questions?examId=" + examId, token)).status, 403);

    // 2. Validation checks
    assert.equal((await call("admin/parent-consent", adminToken, {
      username: u,
      parentName: "A",
      method: "Email",
      consentDate: "2027-01-02",
    })).status, 400);
    assert.equal((await call("admin/parent-consent", adminToken, {
      username: u,
      parentName: "Suresh Sharma",
      method: "Email",
      consentDate: "2027-02-31",
    })).status, 400);

    // 3. Valid parent consent save -> exam start aur questions 200
    assert.equal((await call("admin/parent-consent", adminToken, {
      username: u,
      parentName: "Suresh Sharma",
      method: "Signed Paper Form",
      consentDate: "2027-01-02",
    })).status, 200);

    const usersList = (await call("admin/users", adminToken)).data;
    const stuMeta = usersList.find((x) => x.username === u);
    assert.equal(stuMeta.parentConsent.parentName, "Suresh Sharma");
    assert.equal(stuMeta.parentConsent.method, "Signed Paper Form");
    assert.equal(stuMeta.parentConsent.consentDate, "2027-01-02");
    assert.equal(stuMeta.parentConsent.status, "active");

    const list1 = (await call("exams", token)).data.find((e) => e.id === examId);
    assert.equal(list1.parentConsentOk, true);
    assert.equal((await startWithCamera(token, examId)).status, 200);
    assert.equal((await call("questions?examId=" + examId, token)).status, 200);

    // 4. Consent wapas lo -> already-started attempt par bhi start/questions 403
    assert.equal((await call("admin/parent-consent/revoke", adminToken, {
      username: u,
      reason: "Parent request email",
    })).status, 200);

    const list2 = (await call("exams", token)).data.find((e) => e.id === examId);
    assert.equal(list2.parentConsentOk, false);
    assert.equal(list2.parentConsentStatus, "revoked");
    assert.equal((await call("start", token, { examId })).status, 403);
    assert.equal((await call("questions?examId=" + examId, token)).status, 403);

    // Non-violation logs check
    const rep1 = (await call("admin/report?examId=1", adminToken)).data;
    const uRow = rep1.students.find((s) => s.username === u);
    assert.ok(uRow.logs.some((l) => l.what.startsWith("Parent consent darj") && !l.isViolation));
    assert.ok(uRow.logs.some((l) => l.what.startsWith("Parent consent wapas") && !l.isViolation));

    // 5. Student delete + same-name recreate -> purana consent inherit na ho
    await grantParentConsent(u);
    await call("admin/users/delete", adminToken, { username: u });
    await call("admin/users", adminToken, { username: u, password: p });
    const usersAfter = (await call("admin/users", adminToken)).data;
    assert.equal(usersAfter.find((x) => x.username === u).parentConsent, null);
    const tNew = (await call("login", "", { username: u, password: p })).data.token;
    assert.equal((await call("start", tNew, { examId })).status, 403);
  });
});

describe("Face verification (@vladmandic/human), liveness, review aur privacy", () => {
  const makeVec = (val) => Array.from({ length: 1024 }, (_, i) => (i % 2 === 0 ? val : -val));
  const tinyJpeg = "data:image/jpeg;base64," + Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]).toString("base64");

  it("parent consent gate, register validation, liveness, match, mid-exam 3-mismatch review (auto-fail nahi) aur delete", async () => {
    const u = "face_" + randomBytes(4).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: u, password: p });
    const token = (await call("login", "", { username: u, password: p })).data.token;

    const created = await call("admin/exams", adminToken, {
      title: "Face Verify Exam",
      duration_minutes: 10,
      violation_limit: 1, // 1 par bhi face mismatch auto-submit/auto-fail NAHI hona chahiye!
    });
    const examId = created.data.id;
    await call("admin/questions", adminToken, { examId, text: "Face Q?", options: ["A", "B"], answer: "A" });

    const genuine = makeVec(0.05);
    const impostor = makeVec(0.95);

    // 1. Parent consent ke bina face register STRICTLY 403
    assert.equal((await call("admin/face/register", adminToken, {
      username: u,
      embeddings: [genuine, genuine, genuine],
      consentConfirmed: true,
    })).status, 403);

    // Parent consent do
    await grantParentConsent(u);

    // Student admin face routes par 403
    assert.equal((await call("admin/face/register", token, {
      username: u,
      embeddings: [genuine, genuine, genuine],
      consentConfirmed: true,
    })).status, 403);
    assert.equal((await call("admin/face/delete", token, { username: u })).status, 403);
    assert.equal((await call("admin/face/approve", token, { username: u, examId, reason: "hack" })).status, 403);

    // Register validations
    assert.equal((await call("admin/face/register", adminToken, {
      username: u,
      embeddings: [genuine, genuine],
      consentConfirmed: true,
    })).status, 400);
    assert.equal((await call("admin/face/register", adminToken, {
      username: u,
      embeddings: [genuine, genuine, genuine],
      consentConfirmed: false,
    })).status, 400);
    assert.equal((await call("admin/face/register", adminToken, {
      username: u,
      embeddings: [[1, 2, 3], genuine, genuine],
      consentConfirmed: true,
    })).status, 400);

    // Valid registration (3 samples)
    const reg = await call("admin/face/register", adminToken, {
      username: u,
      embeddings: [genuine, makeVec(0.052), makeVec(0.048)],
      consentConfirmed: true,
    });
    assert.equal(reg.status, 200);
    assert.equal(reg.data.sampleCount, 3);

    const uList = (await call("admin/users", adminToken)).data;
    assert.equal(uList.find((x) => x.username === u).faceSamples, 3);

    // Threshold test match (saves nothing)
    const tmGood = await call("admin/face/test-match", adminToken, { username: u, embedding: genuine });
    assert.equal(tmGood.status, 200);
    assert.equal(tmGood.data.matched, true);
    assert.equal(tmGood.data.similarity, 1);
    const tmBad = await call("admin/face/test-match", adminToken, { username: u, embedding: impostor });
    assert.equal(tmBad.status, 200);
    assert.equal(tmBad.data.matched, false);

    // Pre-exam camera ready par bhi face verify ke bina start 403
    await markCameraReady(token, examId);
    assert.equal((await call("start", token, { examId })).status, 403);

    // Liveness fail -> autoFail false, review log + snapshot saved, single-use challenge
    const ch1 = (await call("face/challenge", token, { examId })).data;
    assert.ok(ch1.challengeId);
    const lvFail = await call("face/verify-start", token, {
      examId,
      challengeId: ch1.challengeId,
      embedding: genuine,
      liveness: { blink: false, headTurn: true },
      snapshot: tinyJpeg,
    });
    assert.equal(lvFail.status, 200);
    assert.equal(lvFail.data.ok, false);
    assert.equal(lvFail.data.autoFail, false);
    // Reuse challenge -> 400
    assert.equal((await call("face/verify-start", token, {
      examId,
      challengeId: ch1.challengeId,
      embedding: genuine,
      liveness: { blink: true, headTurn: true },
    })).status, 400);

    // Impostor mismatch -> autoFail false, start still blocked
    const ch2 = (await call("face/challenge", token, { examId })).data;
    const mm = await call("face/verify-start", token, {
      examId,
      challengeId: ch2.challengeId,
      embedding: impostor,
      liveness: { blink: true, headTurn: true },
      snapshot: tinyJpeg,
    });
    assert.equal(mm.status, 200);
    assert.equal(mm.data.ok, false);
    assert.equal(mm.data.status, "mismatch");
    assert.equal(mm.data.autoFail, false);
    assert.equal((await call("start", token, { examId })).status, 403);

    // Admin manual allow -> exam start 200
    assert.equal((await call("admin/face/approve", adminToken, { username: u, examId, reason: "x" })).status, 400);
    assert.equal((await call("admin/face/approve", adminToken, {
      username: u,
      examId,
      reason: "Low light, verified on call",
    })).status, 200);
    assert.equal((await call("start", token, { examId })).status, 200);

    // Mid-exam 10s check: match reset, 1-2 mismatch no flag, 3rd mismatch flags admin review (NO auto-submit!)
    const okCheck = await call("face/check", token, { examId, embedding: genuine });
    assert.equal(okCheck.data.matched, true);
    assert.equal(okCheck.data.streak, 0);

    const m1 = await call("face/check", token, { examId, embedding: impostor });
    assert.equal(m1.data.streak, 1);
    assert.equal(m1.data.needSnapshot, false);

    // Ek match se streak reset ho jani chahiye
    assert.equal((await call("face/check", token, { examId, embedding: genuine })).data.streak, 0);

    assert.equal((await call("face/check", token, { examId, embedding: impostor })).data.streak, 1);
    assert.equal((await call("face/check", token, { examId, embedding: impostor })).data.streak, 2);
    const m3 = await call("face/check", token, { examId, embedding: impostor });
    assert.equal(m3.data.flagged, true);
    assert.equal(m3.data.needSnapshot, true);
    assert.equal(m3.data.autoFail, false);
    assert.ok(m3.data.snapshotToken);

    // Non-JPEG rejected
    assert.equal((await call("face/snapshot", token, {
      examId,
      snapshotToken: m3.data.snapshotToken,
      snapshot: "data:image/jpeg;base64," + Buffer.from("not-a-jpeg-file-12345").toString("base64"),
    })).status, 400);

    // Valid JPEG accepted; reuse token rejected
    const snap = await call("face/snapshot", token, {
      examId,
      snapshotToken: m3.data.snapshotToken,
      snapshot: tinyJpeg,
    });
    assert.equal(snap.status, 200);
    assert.ok(snap.data.snapshotId);
    assert.equal((await call("face/snapshot", token, {
      examId,
      snapshotToken: m3.data.snapshotToken,
      snapshot: tinyJpeg,
    })).status, 400);

    // Report mein exam STILL chal raha hai (violation_limit=1 par bhi auto-submit NAHI hua!)
    const rep = (await call("admin/report?examId=" + examId, adminToken)).data;
    const row = rep.students.find((s) => s.username === u);
    assert.equal(row.status, "chal raha hai");
    assert.equal(row.violations, 0);
    assert.ok(row.pendingReviews >= 1);
    assert.ok(row.logs.some((l) => l.needsReview && !l.isViolation));

    // Snapshot auth check (admin 200 image/jpeg, student 403, unauth 401, traversal 404)
    const imgAdmin = await fetch(`${BASE}admin/snapshots/${snap.data.snapshotId}`, {
      headers: { Authorization: "Bearer " + adminToken },
    });
    assert.equal(imgAdmin.status, 200);
    assert.equal(imgAdmin.headers.get("content-type"), "image/jpeg");
    assert.equal(imgAdmin.headers.get("cache-control"), "no-store");

    const imgStudent = await fetch(`${BASE}admin/snapshots/${snap.data.snapshotId}`, {
      headers: { Authorization: "Bearer " + token },
    });
    assert.equal(imgStudent.status, 403);

    const imgUnauth = await fetch(`${BASE}admin/snapshots/${snap.data.snapshotId}`);
    assert.equal(imgUnauth.status, 401);

    const imgTraversal = await fetch(`${BASE}admin/snapshots/..%2F..%2Fpackage.json`, {
      headers: { Authorization: "Bearer " + adminToken },
    });
    assert.equal(imgTraversal.status, 404);

    // Snapshot review & delete + face delete cleans disk files
    assert.equal((await call("admin/snapshots/review", adminToken, {
      id: snap.data.snapshotId,
      reviewStatus: "ok",
      note: "Checked with student",
    })).status, 200);
    assert.equal((await call("admin/face/delete", adminToken, { username: u })).status, 200);
    const uListAfter = (await call("admin/users", adminToken)).data;
    assert.equal(uListAfter.find((x) => x.username === u).faceSamples, 0);
    assert.equal(fs.readdirSync(snapshotDir).length, 0);
  });
});

describe("Batches, question edit, CSV import aur password reset", () => {
  it("exam sirf chune hue batch ko dikhta hai, aur batch delete protection kaam karta hai", async () => {
    const bA = await call("admin/batches", adminToken, { name: "Class 10-A" });
    const bB = await call("admin/batches", adminToken, { name: "Class 10-B" });
    assert.equal(bA.status, 200);
    assert.equal(bB.status, 200);
    assert.equal((await call("admin/batches", adminToken, { name: "class 10-a" })).status, 400);
    assert.equal((await call("admin/batches", studentToken, { name: "Hack" })).status, 403);

    const uA = "bA_" + randomBytes(3).toString("hex");
    const uB = "bB_" + randomBytes(3).toString("hex");
    const p = randomBytes(12).toString("hex");
    await call("admin/users", adminToken, { username: uA, password: p, batch_id: bA.data.id });
    await call("admin/users", adminToken, { username: uB, password: p, batch_id: bB.data.id });
    await grantParentConsent(uA);
    await grantParentConsent(uB);

    const tA = (await call("login", "", { username: uA, password: p })).data.token;
    const tB = (await call("login", "", { username: uB, password: p })).data.token;

    const ex = await call("admin/exams", adminToken, {
      title: "Batch A Only Exam",
      duration_minutes: 10,
      violation_limit: 5,
      batch_id: bA.data.id,
    });
    assert.equal(ex.status, 200);
    const examId = ex.data.id;
    await call("admin/questions", adminToken, { examId, text: "BA Q?", options: ["X", "Y"], answer: "X" });

    // Batch A student ko dikhe aur start ho
    assert.ok((await call("exams", tA)).data.some((e) => e.id === examId && e.batchName === "Class 10-A"));
    // Batch B student ko na dikhe aur start/questions/challenge 403
    assert.ok(!(await call("exams", tB)).data.some((e) => e.id === examId));
    assert.equal((await call("start", tB, { examId })).status, 403);
    assert.equal((await call("questions?examId=" + examId, tB)).status, 403);
    assert.equal((await call("face/challenge", tB, { examId })).status, 403);

    // Report mein sirf Batch A student default list mein aaye
    const rep = (await call("admin/report?examId=" + examId, adminToken)).data;
    assert.ok(rep.students.some((s) => s.username === uA));
    assert.ok(!rep.students.some((s) => s.username === uB));

    // Exam juda hone par batch delete 400
    assert.equal((await call("admin/batches/delete", adminToken, { id: bA.data.id })).status, 400);

    // Batch A student start kar sakta hai
    assert.equal((await startWithCamera(tA, examId)).status, 200);

    // Exam ko Sabhi batches par shift karo -> ab Batch B delete aur Batch A delete safe
    assert.equal((await call("admin/exams/update", adminToken, { id: examId, batch_id: null })).status, 200);
    assert.equal((await call("admin/batches/delete", adminToken, { id: bA.data.id })).status, 200);
    const usersAfter = (await call("admin/users", adminToken)).data;
    assert.equal(usersAfter.find((x) => x.username === uA).batch_id, null);
  });

  it("sawaal edit validation aur naye attempts par updated question deta hai", async () => {
    const ex = await call("admin/exams", adminToken, {
      title: "Question Edit Exam",
      duration_minutes: 5,
      violation_limit: 5,
    });
    const examId = ex.data.id;
    await call("admin/questions", adminToken, { examId, text: "Old Q", options: ["1", "2"], answer: "1" });
    const q = (await call("admin/questions?examId=" + examId, adminToken)).data[0];

    assert.equal((await call("admin/questions/update", adminToken, {
      id: q.id,
      text: "Bad Q",
      options: ["1", "1"],
      answer: "1",
    })).status, 400);
    assert.equal((await call("admin/questions/update", adminToken, {
      id: q.id,
      text: "New Q",
      options: ["10", "20", "30"],
      answer: "30",
    })).status, 200);

    const updated = (await call("admin/questions?examId=" + examId, adminToken)).data[0];
    assert.equal(updated.text, "New Q");
    assert.deepEqual(updated.options, ["10", "20", "30"]);
    assert.equal(updated.answer, "30");
  });

  it("CSV se students import auto-batch aur row error reporting ke saath chalta hai", async () => {
    const s1 = "csv1_" + randomBytes(3).toString("hex");
    const s2 = "csv2_" + randomBytes(3).toString("hex");
    const bName = "CSV_Batch_" + randomBytes(2).toString("hex");
    const csv = `\uFEFFusername,password,batch\n${s1},Pass12345,${bName}\n${s2},Pass67890,${bName}\nbad name,Pass12345,${bName}\n${s1},Pass99999,${bName}\nshortp,123,${bName}`;

    const res = await call("admin/users/import", adminToken, { csv });
    assert.equal(res.status, 200);
    assert.equal(res.data.imported, 2);
    assert.equal(res.data.skipped, 3);
    assert.deepEqual(res.data.createdBatches, [bName]);
    assert.equal(res.data.errors.length, 3);

    const users = (await call("admin/users", adminToken)).data;
    assert.equal(users.find((x) => x.username === s1).batchName, bName);
    assert.equal(users.find((x) => x.username === s2).batchName, bName);
  });

  it("admin password reset purana login/password band karta hai aur logs/consent safe rakhta hai", async () => {
    const u = "rst_" + randomBytes(4).toString("hex");
    const oldPass = "OldPass_" + randomBytes(4).toString("hex");
    const newPass = "NewPass_" + randomBytes(4).toString("hex");
    await call("admin/users", adminToken, { username: u, password: oldPass });
    await grantParentConsent(u);

    const oldToken = (await call("login", "", { username: u, password: oldPass })).data.token;
    assert.equal((await call("admin/users/reset-password", adminToken, { username: u, newPassword: "123" })).status, 400);
    assert.equal((await call("admin/users/reset-password", adminToken, { username: u, newPassword: newPass })).status, 200);

    // Purana token aur purana password band
    assert.equal((await call("exams", oldToken)).status, 401);
    assert.equal((await call("login", "", { username: u, password: oldPass })).status, 401);
    // Naya password kaam kare aur consent safe rahe
    const newLogin = await call("login", "", { username: u, password: newPass });
    assert.equal(newLogin.status, 200);
    const meta = (await call("admin/users", adminToken)).data.find((x) => x.username === u);
    assert.equal(meta.parentConsent.status, "active");

    const rep = (await call("admin/report?examId=1", adminToken)).data;
    const row = rep.students.find((s) => s.username === u);
    assert.ok(row.logs.some((l) => l.what.startsWith("Password reset kiya") && !l.isViolation));
  });
});

describe("Automatic daily backup, 7-day retention aur restore verification", () => {
  it("roz 1 backup banta hai, latest 7 rakhta hai, public folder reject karta hai aur restore verified hota hai", async () => {
    const backupMod = require("./backup");
    const bDir = path.join(tempDir, "auto-backups-test");

    // 1. Public/dist folder ke andar backup STRICTLY rejected
    assert.throws(() => backupMod.runBackup({
      dbPath,
      backupDir: path.resolve(__dirname, "../frontend/public/backups"),
    }));
    assert.throws(() => backupMod.runBackup({
      dbPath,
      backupDir: path.resolve(__dirname, "../frontend/dist/backups"),
    }));

    // 2. 10 alag dinon ke backup banao -> sirf latest 7 bachne chahiye (manual backup safe)
    fs.mkdirSync(bDir, { recursive: true });
    const manualFile = path.join(bDir, "exam-backup-manual.db");
    fs.writeFileSync(manualFile, "keep-me");
    for (let day = 1; day <= 10; day++) {
      const ds = `2027-01-${String(day).padStart(2, "0")}`;
      const r = backupMod.runBackup({ dbPath, backupDir: bDir, keep: 7, dateStr: ds });
      assert.equal(r.skipped, false);
    }

    const kept = backupMod.listAutoBackups(bDir);
    assert.equal(kept.length, 7);
    assert.equal(kept[0].name, "exam-auto-2027-01-10.db");
    assert.equal(kept[6].name, "exam-auto-2027-01-04.db");
    assert.ok(fs.existsSync(manualFile));

    // Same date dobara run -> duplicate skip
    const dup = backupMod.runBackup({ dbPath, backupDir: bDir, keep: 7, dateStr: "2027-01-10" });
    assert.equal(dup.skipped, true);
    assert.equal(backupMod.listAutoBackups(bDir).length, 7);

    // 3. Full restore verification -> restored DB integrity & exact row counts match live DB
    const liveCounts = backupMod.getTableCounts(dbPath);
    const verify = backupMod.verifyRestore(kept[0].fullPath);
    assert.equal(verify.ok, true);
    assert.deepEqual(verify.counts, liveCounts);

    // Real target restore test (creates .bak safety copy before overwriting)
    const restoreTarget = path.join(tempDir, "restored-copy.db");
    fs.writeFileSync(restoreTarget, "old-placeholder");
    const restored = backupMod.restoreBackupTo(kept[0].fullPath, restoreTarget);
    assert.ok(restored.safetyCopy && fs.existsSync(restored.safetyCopy));
    assert.equal(backupMod.checkIntegrity(restoreTarget), true);
    assert.deepEqual(restored.counts, liveCounts);

    // Admin API returns metadata only (no raw paths), student 403
    const admB = await call("admin/backups", adminToken);
    assert.equal(admB.status, 200);
    assert.equal(admB.data.keep, 7);
    assert.ok(admB.data.backups.length >= 1);
    assert.ok(!("fullPath" in admB.data.backups[0]));
    assert.equal((await call("admin/backups", studentToken)).status, 403);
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
    assert.equal(exams[0].question_limit, 0);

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
    assert.ok(attCols.some((c) => c.name === "question_order"));
    assert.ok(attCols.some((c) => c.name === "question_snapshot"));
    assert.ok(attCols.some((c) => c.name === "face_mismatch_streak"));

    const userCols = migrated.prepare("PRAGMA table_info(users)").all();
    assert.ok(userCols.some((c) => c.name === "user_id"));
    assert.ok(userCols.some((c) => c.name === "batch_id"));
    const examCols = migrated.prepare("PRAGMA table_info(exams)").all();
    assert.ok(examCols.some((c) => c.name === "batch_id"));
    const oldUser = migrated.prepare("SELECT user_id FROM users WHERE username = 'old_stu'").get();
    assert.ok(oldUser.user_id);
    const oldLog = migrated.prepare("SELECT user_id FROM logs WHERE username = 'old_stu'").get();
    assert.equal(oldLog.user_id, oldUser.user_id);
    migrated.close();
  });
});
