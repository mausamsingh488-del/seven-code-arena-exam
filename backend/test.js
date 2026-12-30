const BASE = "http://localhost:5000/api/";

async function call(url, token, body) {
  const res = await fetch(BASE + url, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return { status: res.status, data: await res.json() };
}

function check(name, ok) {
  console.log(ok ? "PASS" : "FAIL", "-", name);
}

async function run() {
  const student = await call("login", "", { username: "mausam", password: "test123" });
  check("student login", student.status === 200);

  const admin = await call("login", "", { username: "admin", password: process.env.ADMIN_PASS });
  check("admin login", admin.status === 200);

  const questions = await call("questions", student.data.token);
  check("student ko answer nahi dikhta", questions.data.every((q) => !("answer" in q)));

  const blocked = await call("admin/report", student.data.token);
  check("student admin report nahi dekh sakta", blocked.status === 403);

  const noLogin = await call("questions", "galat-token");
  check("bina login kuch nahi milta", noLogin.status === 401);

  const report = await call("admin/report", admin.data.token);
  check("admin report milti hai", report.status === 200);
}

run().catch((error) => console.log("Test ruk gaya:", error.message));