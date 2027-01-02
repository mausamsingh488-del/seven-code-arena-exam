import { useEffect, useState } from "react";
import { api, apiBlobUrl } from "./api";
import Students from "./Students";

const empty = ["", "", "", ""];

function csvCell(value) {
  let s = String(value ?? "");
  if (/^[\s]*[=+\-@]|^[\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function downloadCsv(rows, examTitle) {
  const header = ["Exam", "Naam", "Score", "Total", "Violations", "Status", "Logs"];
  const lines = [
    header.map(csvCell).join(","),
    ...rows.map((s) => {
      const scoreText = s.score === null ? "N/A" : s.score;
      const logText = (s.logs || [])
        .map((l) => `${l.time}: ${l.what}${l.isViolation ? " [violation]" : ""}`)
        .join(" | ");
      const displayName = s.deleted ? `${s.username} (deleted)` : s.username;
      return [examTitle, displayName, scoreText, s.total, s.violations, s.status, logText]
        .map(csvCell)
        .join(",");
    }),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeName = String(examTitle || "exam").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  a.download = `${safeName}-report.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const statusClass = (status) =>
  status === "auto-submit"
    ? "badge error"
    : status === "submit ho gaya"
      ? "badge success"
      : status === "chal raha hai"
        ? "badge warn"
        : "badge";

export default function Admin() {
  const [tab, setTab] = useState("report");
  const [exams, setExams] = useState([]);
  const [batches, setBatches] = useState([]);
  const [examId, setExamId] = useState(null);
  const [report, setReport] = useState({ exam: null, results: [], events: [], students: [], totalQuestions: 0 });
  const [questions, setQuestions] = useState([]);

  // question form
  const [text, setText] = useState("");
  const [options, setOptions] = useState(empty);
  const [correct, setCorrect] = useState(0);
  const [editingQ, setEditingQ] = useState(null);

  // exam form
  const [newTitle, setNewTitle] = useState("");
  const [newDuration, setNewDuration] = useState("10");
  const [newLimit, setNewLimit] = useState("5");
  const [newQuestionLimit, setNewQuestionLimit] = useState("0");
  const [newBatchId, setNewBatchId] = useState("");
  const [editing, setEditing] = useState(null);

  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("violations-desc");
  const [expanded, setExpanded] = useState(null);
  const [exemptReasons, setExemptReasons] = useState({});
  const [approveReasons, setApproveReasons] = useState({});
  const [snapUrls, setSnapUrls] = useState({});

  async function loadExamData(id) {
    const [rep, qs] = await Promise.all([
      api("admin/report?examId=" + id),
      api("admin/questions?examId=" + id),
    ]);
    setReport(rep);
    setQuestions(qs);
  }

  async function load(preferredId) {
    try {
      const [list, batchList] = await Promise.all([
        api("admin/exams"),
        api("admin/batches"),
      ]);
      setExams(list);
      setBatches(batchList);
      const targetId = preferredId || examId || list[0]?.id;
      if (targetId) {
        setExamId(targetId);
        await loadExamData(targetId);
      }
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  useEffect(() => { load(); }, []);

  async function pickExam(id) {
    const nextId = Number(id);
    setExamId(nextId);
    setExpanded(null);
    try {
      await loadExamData(nextId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function createExam() {
    try {
      const res = await api("admin/exams", {
        title: newTitle,
        duration_minutes: Number(newDuration),
        violation_limit: Number(newLimit),
        question_limit: Number(newQuestionLimit),
        batch_id: newBatchId ? Number(newBatchId) : null,
      });
      setNewTitle("");
      setNewDuration("10");
      setNewLimit("5");
      setNewQuestionLimit("0");
      setNewBatchId("");
      setMsgType("success");
      setMessage("Naya exam ban gaya ✓");
      await load(res.id);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function saveEdit() {
    try {
      await api("admin/exams/update", {
        id: editing.id,
        title: editing.title,
        duration_minutes: Number(editing.duration_minutes),
        violation_limit: Number(editing.violation_limit),
        question_limit: Number(editing.question_limit),
        batch_id: editing.batch_id ? Number(editing.batch_id) : null,
      });
      setEditing(null);
      setMsgType("success");
      setMessage("Exam update ho gaya ✓");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function toggleExam(ex) {
    try {
      await api("admin/exams/update", { id: ex.id, active: !ex.active });
      setMsgType("success");
      setMessage(ex.title + (ex.active ? " band ho gaya" : " chalu ho gaya ✓"));
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function add() {
    try {
      await api("admin/questions", { examId, text, options, answer: options[correct] });
      setText("");
      setOptions(empty);
      setCorrect(0);
      setMsgType("success");
      setMessage("Question jud gaya ✓");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function remove(id) {
    try {
      await api("admin/questions/delete", { id });
      setMsgType("success");
      setMessage("Question delete ho gaya");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  function startEditQuestion(q) {
    const padded = [...q.options];
    while (padded.length < 4) padded.push("");
    const ansIdx = Math.max(0, padded.indexOf(q.answer));
    setEditingQ({ id: q.id, text: q.text, options: padded, correct: ansIdx });
  }

  async function saveEditQuestion() {
    try {
      await api("admin/questions/update", {
        id: editingQ.id,
        text: editingQ.text,
        options: editingQ.options,
        answer: editingQ.options[editingQ.correct],
      });
      setEditingQ(null);
      setMsgType("success");
      setMessage("Question update ho gaya ✓ (purane attempts ka snapshot safe hai)");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function reset(username) {
    try {
      await api("admin/reset", { username, examId });
      setMsgType("success");
      setMessage(username + " ka attempt reset ho gaya (ginti 0, purane logs safe hain)");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function grantExemption(username) {
    const reason = String(exemptReasons[username] || "").trim();
    try {
      await api("admin/camera-exempt", { username, examId, reason });
      setExemptReasons((prev) => ({ ...prev, [username]: "" }));
      setMsgType("success");
      setMessage(username + " ko camera/face check se chhoot mil gayi ✓");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function revokeExemption(username) {
    try {
      await api("admin/camera-exempt/revoke", { username, examId });
      setMsgType("success");
      setMessage(username + " ki camera chhoot hata di gayi");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function approveFace(username) {
    const reason = String(approveReasons[username] || "").trim();
    try {
      await api("admin/face/approve", { username, examId, reason });
      setApproveReasons((prev) => ({ ...prev, [username]: "" }));
      setMsgType("success");
      setMessage(username + " ko face verification review ke baad allow kiya gaya ✓");
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function viewSnapshot(id) {
    if (snapUrls[id]) return;
    try {
      const url = await apiBlobUrl(`admin/snapshots/${id}`);
      setSnapUrls((prev) => ({ ...prev, [id]: url }));
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function reviewSnapshot(id, reviewStatus) {
    try {
      await api("admin/snapshots/review", { id, reviewStatus });
      setMsgType("success");
      setMessage(`Snapshot #${id} marked as ${reviewStatus} ✓`);
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function deleteSnapshot(id) {
    try {
      await api("admin/snapshots/delete", { id });
      if (snapUrls[id]) {
        URL.revokeObjectURL(snapUrls[id]);
        setSnapUrls((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
      setMsgType("success");
      setMessage(`Snapshot #${id} delete ho gaya`);
      await load(examId);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  const currentExam = exams.find((e) => e.id === examId) || report.exam;
  const query = search.trim().toLowerCase();
  const reportRows = (report.students || [])
    .filter((s) => !query || s.username.toLowerCase().includes(query))
    .sort((a, b) => {
      if (sortBy === "violations-desc") return b.violations - a.violations || a.username.localeCompare(b.username);
      if (sortBy === "violations-asc") return a.violations - b.violations || a.username.localeCompare(b.username);
      return a.username.localeCompare(b.username);
    });

  const examPicker = exams.length > 0 && (
    <div className="exam-picker">
      <span className="subtle">Exam chuno:</span>
      <select value={examId || ""} onChange={(e) => pickExam(e.target.value)}>
        {exams.map((ex) => (
          <option key={ex.id} value={ex.id}>
            {ex.title} ({ex.duration_minutes} min, limit: {ex.violation_limit === 0 ? "band" : ex.violation_limit}, sawaal: {ex.question_limit > 0 ? ex.question_limit : "saare"}){ex.active ? "" : " [Band]"}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div>
      <div className="section-head">
        <h1>Admin Dashboard</h1>
        <button className="btn-secondary btn-sm" onClick={() => load(examId)}>Refresh</button>
      </div>

      <div className="tabs">
        <button className={"tab-btn" + (tab === "report" ? " active" : "")} onClick={() => setTab("report")}>
          Report
        </button>
        <button className={"tab-btn" + (tab === "exams" ? " active" : "")} onClick={() => setTab("exams")}>
          Exams ({exams.length})
        </button>
        <button className={"tab-btn" + (tab === "questions" ? " active" : "")} onClick={() => setTab("questions")}>
          Questions ({questions.length})
        </button>
        <button className={"tab-btn" + (tab === "students" ? " active" : "")} onClick={() => setTab("students")}>
          Students
        </button>
      </div>

      {message && tab !== "students" && <p className={"msg " + msgType} style={{ marginBottom: 14 }}>{message}</p>}

      {tab === "report" && (
        <section className="card">
          <div className="section-head">
            <h2>Student Report ({reportRows.length})</h2>
            <button
              className="btn-success btn-sm"
              onClick={() => downloadCsv(reportRows, currentExam?.title || "exam")}
              disabled={reportRows.length === 0}
            >
              CSV Download
            </button>
          </div>

          {examPicker}

          <div className="report-toolbar">
            <input
              placeholder="Naam se khojo..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="violations-desc">Violations: Zyada pehle</option>
              <option value="violations-asc">Violations: Kam pehle</option>
              <option value="name-asc">Naam: A-Z</option>
            </select>
          </div>

          <p className="subtle" style={{ marginTop: 8 }}>
            Row par click karke logs dekho (time India time IST mein). Violations ki ginti wahi hai jo auto-submit ke liye use hoti hai. Reset se ginti 0 hoti hai, purane logs safe rehte hain.
          </p>

          {reportRows.length === 0 ? (
            <p className="empty-text" style={{ marginTop: 12 }}>Koi student record nahi mila</p>
          ) : (
            <div className="list-stack">
              {reportRows.map((s) => {
                const rowKey = s.rowKey || s.username;
                const isOpen = expanded === rowKey;
                return (
                  <div className="report-card" key={rowKey}>
                    <div
                      className="report-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpanded(isOpen ? null : rowKey)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpanded(isOpen ? null : rowKey);
                        }
                      }}
                    >
                      <div className="report-cell name">
                        <span className="report-arrow">{isOpen ? "▼" : "▶"}</span>
                        <strong>{s.username}</strong>
                        {s.deleted && <span className="badge" style={{ marginLeft: 6 }}>Deleted</span>}
                        {s.cameraExempt && (
                          <span className="badge warn" style={{ marginLeft: 6 }} title={s.cameraExemptReason || ""}>
                            Camera chhoot
                          </span>
                        )}
                        {(s.pendingReviews > 0 || s.faceVerification?.status === "mismatch") && (
                          <span className="badge warn" style={{ marginLeft: 6 }}>
                            Face review
                          </span>
                        )}
                      </div>
                      <div className="report-cell">
                        <span className={statusClass(s.status)}>{s.status}</span>
                      </div>
                      <div className="report-cell">
                        <span className="subtle">Score:</span>{" "}
                        <strong>{s.score === null ? "—" : `${s.score} / ${s.total}`}</strong>
                      </div>
                      <div className="report-cell">
                        <span className={s.violations > 0 ? "badge error" : "badge success"}>
                          {s.violations}{currentExam?.violation_limit > 0 ? ` / ${currentExam.violation_limit}` : ""} violation{s.violations === 1 ? "" : "s"}
                        </span>
                      </div>
                      <div className="report-cell actions">
                        <button
                          className="btn-danger btn-sm"
                          disabled={s.deleted || s.status === "shuru nahi hua"}
                          onClick={(e) => {
                            e.stopPropagation();
                            reset(s.username);
                          }}
                        >
                          Reset
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="report-logs">
                        {!s.deleted && (
                          <div style={{ marginBottom: 14, paddingBottom: 12, borderBottom: "1px solid var(--border, #e5e7eb)" }}>
                            <h3>Camera / Face Check Chhoot</h3>
                            {s.cameraExempt ? (
                              <div className="form-row" style={{ alignItems: "center", justifyContent: "space-between" }}>
                                <span className="subtle">
                                  Chhoot chalu hai — Wajah: <strong>{s.cameraExemptReason}</strong>{" "}
                                  ({s.cameraExemptBy}, {s.cameraExemptAt})
                                </span>
                                <button className="btn-danger btn-sm" onClick={() => revokeExemption(s.username)}>
                                  Chhoot hatao
                                </button>
                              </div>
                            ) : (
                              <div className="form-row">
                                <input
                                  placeholder="Chhoot ki wajah likho (e.g. Webcam kharab hai)"
                                  value={exemptReasons[s.username] || ""}
                                  onChange={(e) =>
                                    setExemptReasons((prev) => ({ ...prev, [s.username]: e.target.value }))
                                  }
                                />
                                <button
                                  className="btn-warn btn-sm"
                                  onClick={() => grantExemption(s.username)}
                                  disabled={!String(exemptReasons[s.username] || "").trim()}
                                >
                                  Chhoot do
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        {!s.deleted && (s.faceRegistered || s.faceVerification || (s.faceSnapshots || []).length > 0) && (
                          <div style={{ marginBottom: 14, paddingBottom: 12, borderBottom: "1px solid var(--border, #e5e7eb)" }}>
                            <h3>Face Verification &amp; Admin Review</h3>
                            <p className="subtle" style={{ marginBottom: 8 }}>
                              Status:{" "}
                              <strong>{s.faceVerification?.status || "pending"}</strong>
                              {s.faceVerification?.similarity !== null && s.faceVerification?.similarity !== undefined
                                ? ` • Score: ${s.faceVerification.similarity} (threshold: ${report.faceThreshold ?? 0.5})`
                                : ""}
                              {s.faceVerification?.reason ? ` • ${s.faceVerification.reason}` : ""}
                            </p>
                            {s.faceVerification?.status !== "verified" && s.faceVerification?.status !== "manual_approved" && (
                              <div className="form-row" style={{ marginBottom: 10 }}>
                                <input
                                  placeholder="Allow karne ki wajah likho (e.g. Low light, confirmed on call)"
                                  value={approveReasons[s.username] || ""}
                                  onChange={(e) =>
                                    setApproveReasons((prev) => ({ ...prev, [s.username]: e.target.value }))
                                  }
                                />
                                <button
                                  className="btn-success btn-sm"
                                  disabled={!String(approveReasons[s.username] || "").trim()}
                                  onClick={() => approveFace(s.username)}
                                >
                                  Allow karo
                                </button>
                              </div>
                            )}
                            {(s.faceSnapshots || []).length > 0 && (
                              <div className="log-list">
                                {s.faceSnapshots.map((sn) => (
                                  <div className="log-item" key={sn.id} style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                      <div className="log-main">
                                        <span className={sn.review_status === "pending" ? "badge warn" : sn.review_status === "ok" ? "badge success" : "badge error"}>
                                          {sn.review_status}
                                        </span>
                                        <span className="log-what">
                                          {sn.kind === "pre_exam_mismatch" ? "Exam start mismatch" : "Mid-exam mismatch"}
                                          {sn.similarity !== null && sn.similarity !== undefined ? ` (score: ${sn.similarity})` : ""}
                                        </span>
                                      </div>
                                      <span className="log-time">{sn.created_at}</span>
                                    </div>
                                    <div className="btn-group">
                                      {!snapUrls[sn.id] && (
                                        <button className="btn-secondary btn-sm" onClick={() => viewSnapshot(sn.id)}>
                                          Snapshot dekho
                                        </button>
                                      )}
                                      <button className="btn-success btn-sm" onClick={() => reviewSnapshot(sn.id, "ok")}>
                                        OK mark
                                      </button>
                                      <button className="btn-warn btn-sm" onClick={() => reviewSnapshot(sn.id, "suspicious")}>
                                        Suspicious
                                      </button>
                                      <button className="btn-danger btn-sm" onClick={() => deleteSnapshot(sn.id)}>
                                        Delete
                                      </button>
                                    </div>
                                    {snapUrls[sn.id] && (
                                      <img
                                        src={snapUrls[sn.id]}
                                        alt="Mismatch snapshot"
                                        style={{ maxWidth: 260, borderRadius: 6, border: "1px solid var(--border, #e5e7eb)" }}
                                      />
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        <h3>Logs ({s.logs.length})</h3>
                        {s.logs.length === 0 ? (
                          <p className="subtle">Is student ka koi log nahi hai.</p>
                        ) : (
                          <div className="log-list">
                            {s.logs.map((l) => (
                              <div className="log-item" key={l.id}>
                                <div className="log-main">
                                  <span className={l.needsReview ? "badge warn" : l.isViolation ? "badge error" : "badge"}>
                                    {l.needsReview ? "Review" : l.isViolation ? "Violation" : "Normal"}
                                  </span>
                                  <span className="log-what">{l.what}</span>
                                </div>
                                <span className="log-time">{l.time}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === "exams" && (
        <>
          <section className="card">
            <h2>Naya exam banao</h2>
            <div className="form-row">
              <input
                placeholder="Exam ka naam (e.g. HTML Test)"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <input
                type="number"
                min="1"
                max="300"
                placeholder="Min"
                title="Duration (minutes)"
                value={newDuration}
                onChange={(e) => setNewDuration(e.target.value)}
                style={{ flex: "0 0 110px" }}
              />
              <input
                type="number"
                min="0"
                max="100"
                placeholder="Limit"
                title="Violation limit (0 = band)"
                value={newLimit}
                onChange={(e) => setNewLimit(e.target.value)}
                style={{ flex: "0 0 110px" }}
              />
              <input
                type="number"
                min="0"
                max="500"
                placeholder="Sawaal"
                title="Bank se kitne sawaal aayenge (0 = saare)"
                value={newQuestionLimit}
                onChange={(e) => setNewQuestionLimit(e.target.value)}
                style={{ flex: "0 0 110px" }}
              />
              <select
                value={newBatchId}
                onChange={(e) => setNewBatchId(e.target.value)}
                title="Kis batch ko dikhe"
              >
                <option value="">Sabhi batches</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
              <button onClick={createExam}>Exam banao</button>
            </div>
            <p className="subtle" style={{ marginTop: 8 }}>
              Duration minutes mein hai. Violation limit default 5 hai (0 = auto-submit band). Sawaal limit 0 matlab question bank ke saare sawaal random order mein aayenge.
            </p>
          </section>

          <section className="card">
            <h2>Saare Exams ({exams.length})</h2>
            <div className="list-stack">
              {exams.map((ex) => {
                const isEditing = editing?.id === ex.id;
                return (
                  <div className="list-item" key={ex.id}>
                    {isEditing ? (
                      <div className="form-row" style={{ width: "100%" }}>
                        <input
                          value={editing.title}
                          onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                        />
                        <input
                          type="number"
                          min="1"
                          max="300"
                          title="Duration (minutes)"
                          value={editing.duration_minutes}
                          onChange={(e) => setEditing({ ...editing, duration_minutes: e.target.value })}
                          style={{ flex: "0 0 100px" }}
                        />
                        <input
                          type="number"
                          min="0"
                          max="100"
                          title="Violation limit (0 = band)"
                          value={editing.violation_limit}
                          onChange={(e) => setEditing({ ...editing, violation_limit: e.target.value })}
                          style={{ flex: "0 0 100px" }}
                        />
                        <input
                          type="number"
                          min="0"
                          max="500"
                          title="Bank se kitne sawaal (0 = saare)"
                          value={editing.question_limit}
                          onChange={(e) => setEditing({ ...editing, question_limit: e.target.value })}
                          style={{ flex: "0 0 100px" }}
                        />
                        <select
                          value={editing.batch_id}
                          onChange={(e) => setEditing({ ...editing, batch_id: e.target.value })}
                          title="Kis batch ko dikhe"
                        >
                          <option value="">Sabhi batches</option>
                          {batches.map((b) => (
                            <option key={b.id} value={String(b.id)}>{b.name}</option>
                          ))}
                        </select>
                        <button className="btn-success btn-sm" onClick={saveEdit}>Save</button>
                        <button className="btn-secondary btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    ) : (
                      <>
                        <div className="list-item-main">
                          <div className="list-item-title">
                            {ex.title}{" "}
                            <span className={ex.active ? "badge success" : "badge error"} style={{ marginLeft: 6 }}>
                              {ex.active ? "Chalu" : "Band"}
                            </span>
                            <span className="badge" style={{ marginLeft: 6 }}>
                              {ex.batchName ? `Batch: ${ex.batchName}` : "Sabhi batches"}
                            </span>
                          </div>
                          <div className="list-item-sub">
                            {ex.duration_minutes} min • Bank: {ex.questionCount} questions • Per student:{" "}
                            {ex.question_limit > 0 ? ex.question_limit : `Saare (${ex.questionCount})`} •{" "}
                            {ex.attemptCount} attempts • Limit:{" "}
                            {ex.violation_limit === 0 ? "Band" : ex.violation_limit}
                          </div>
                        </div>
                        <div className="btn-group">
                          <button
                            className="btn-secondary btn-sm"
                            onClick={() => setEditing({
                              id: ex.id,
                              title: ex.title,
                              duration_minutes: String(ex.duration_minutes),
                              violation_limit: String(ex.violation_limit),
                              question_limit: String(ex.question_limit || 0),
                              batch_id: ex.batch_id ? String(ex.batch_id) : "",
                            })}
                          >
                            Edit
                          </button>
                          <button
                            className={ex.active ? "btn-danger btn-sm" : "btn-success btn-sm"}
                            onClick={() => toggleExam(ex)}
                          >
                            {ex.active ? "Band karo" : "Chalu karo"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {tab === "questions" && (
        <>
          <section className="card">
            <div className="section-head">
              <h2>Naya question</h2>
            </div>
            {examPicker}
            <div className="form-stack">
              <input placeholder="Question" value={text} onChange={(e) => setText(e.target.value)} />
              {options.map((option, i) => (
                <div className="option-input-row" key={i}>
                  <input type="radio" name="correct" checked={correct === i} onChange={() => setCorrect(i)} />
                  <input
                    placeholder={"Option " + (i + 1)}
                    value={option}
                    onChange={(e) => setOptions(options.map((o, j) => (j === i ? e.target.value : o)))}
                  />
                </div>
              ))}
              <button onClick={add} disabled={!examId}>Question add karo</button>
            </div>
          </section>

          <section className="card">
            <h2>
              {currentExam?.title || "Exam"} — Question Bank ({questions.length})
              {currentExam?.question_limit > 0 && (
                <span className="subtle" style={{ marginLeft: 8, fontWeight: "normal", fontSize: 14 }}>
                  (Har student ko {Math.min(currentExam.question_limit, questions.length)} random sawaal)
                </span>
              )}
            </h2>
            {questions.length === 0 ? (
              <p className="empty-text">Is exam mein abhi koi question nahi hai</p>
            ) : (
              <div className="list-stack">
                {questions.map((q) => {
                  const isEditingQ = editingQ?.id === q.id;
                  return (
                    <div className="list-item" key={q.id}>
                      {isEditingQ ? (
                        <div className="form-stack" style={{ width: "100%" }}>
                          <input
                            placeholder="Question"
                            value={editingQ.text}
                            onChange={(e) => setEditingQ({ ...editingQ, text: e.target.value })}
                          />
                          {editingQ.options.map((opt, i) => (
                            <div className="option-input-row" key={i}>
                              <input
                                type="radio"
                                name={"edit-correct-" + q.id}
                                checked={editingQ.correct === i}
                                onChange={() => setEditingQ({ ...editingQ, correct: i })}
                              />
                              <input
                                placeholder={"Option " + (i + 1)}
                                value={opt}
                                onChange={(e) =>
                                  setEditingQ({
                                    ...editingQ,
                                    options: editingQ.options.map((o, j) => (j === i ? e.target.value : o)),
                                  })
                                }
                              />
                            </div>
                          ))}
                          <div className="btn-group">
                            <button className="btn-success btn-sm" onClick={saveEditQuestion}>Save</button>
                            <button className="btn-secondary btn-sm" onClick={() => setEditingQ(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="list-item-main">
                            <div className="list-item-title">{q.text}</div>
                            <div className="list-item-sub">
                              Options: {q.options.join(" | ")} • Sahi jawab: <strong>{q.answer}</strong>
                            </div>
                          </div>
                          <div className="btn-group">
                            <button className="btn-secondary btn-sm" onClick={() => startEditQuestion(q)}>Edit</button>
                            <button className="btn-danger btn-sm" onClick={() => remove(q.id)}>Delete</button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {tab === "students" && <Students batches={batches} onBatchesChanged={() => load(examId)} />}
    </div>
  );
}
