import { useEffect, useState } from "react";
import { api } from "./api";
import Students from "./Students";

const empty = ["", "", "", ""];

function csvCell(value) {
  let s = String(value ?? "");
  if (/^[\s]*[=+\-@]|^[\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function downloadCsv(rows) {
  const header = ["Naam", "Score", "Total", "Violations", "Status", "Logs"];
  const lines = [
    header.map(csvCell).join(","),
    ...rows.map((s) => {
      const scoreText = s.score === null ? "N/A" : s.score;
      const logText = (s.logs || [])
        .map((l) => `${l.time}: ${l.what}${l.isViolation ? " [violation]" : ""}`)
        .join(" | ");
      return [s.username, scoreText, s.total, s.violations, s.status, logText]
        .map(csvCell)
        .join(",");
    }),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "exam-report.csv";
  a.click();
  URL.revokeObjectURL(url);
}

const statusClass = (status) =>
  status === "submit ho gaya" ? "badge success" : status === "chal raha hai" ? "badge warn" : "badge";

export default function Admin() {
  const [tab, setTab] = useState("report");
  const [report, setReport] = useState({ results: [], events: [], students: [], totalQuestions: 0 });
  const [questions, setQuestions] = useState([]);
  const [text, setText] = useState("");
  const [options, setOptions] = useState(empty);
  const [correct, setCorrect] = useState(0);
  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("violations-desc");
  const [expanded, setExpanded] = useState(null);

  async function load() {
    try {
      const [rep, qs] = await Promise.all([
        api("admin/report"),
        api("admin/questions"),
      ]);
      setReport(rep);
      setQuestions(qs);
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function add() {
    try {
      await api("admin/questions", { text, options, answer: options[correct] });
      setText("");
      setOptions(empty);
      setCorrect(0);
      setMsgType("success");
      setMessage("Question jud gaya ✓");
      load();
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
      load();
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  async function reset(username) {
    try {
      await api("admin/reset", { username });
      setMsgType("success");
      setMessage(username + " ka attempt reset ho gaya");
      load();
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  const query = search.trim().toLowerCase();
  const reportRows = (report.students || [])
    .filter((s) => !query || s.username.toLowerCase().includes(query))
    .sort((a, b) => {
      if (sortBy === "violations-desc") return b.violations - a.violations || a.username.localeCompare(b.username);
      if (sortBy === "violations-asc") return a.violations - b.violations || a.username.localeCompare(b.username);
      return a.username.localeCompare(b.username);
    });

  return (
    <div>
      <div className="section-head">
        <h1>Admin Dashboard</h1>
        <button className="btn-secondary btn-sm" onClick={load}>Refresh</button>
      </div>

      <div className="tabs">
        <button className={"tab-btn" + (tab === "report" ? " active" : "")} onClick={() => setTab("report")}>
          Report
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
            <button className="btn-success btn-sm" onClick={() => downloadCsv(reportRows)} disabled={reportRows.length === 0}>
              CSV Download
            </button>
          </div>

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
            Row par click karke logs dekho. &quot;Wapas aaya&quot;, &quot;Fullscreen on&quot;, aur &quot;Chehra wapas theek&quot; violation mein count nahi hote.
          </p>

          {reportRows.length === 0 ? (
            <p className="empty-text" style={{ marginTop: 12 }}>Koi student record nahi mila</p>
          ) : (
            <div className="list-stack">
              {reportRows.map((s) => {
                const isOpen = expanded === s.username;
                return (
                  <div className="report-card" key={s.username}>
                    <div
                      className="report-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpanded(isOpen ? null : s.username)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpanded(isOpen ? null : s.username);
                        }
                      }}
                    >
                      <div className="report-cell name">
                        <span className="report-arrow">{isOpen ? "▼" : "▶"}</span>
                        <strong>{s.username}</strong>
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
                          {s.violations} violation{s.violations === 1 ? "" : "s"}
                        </span>
                      </div>
                      <div className="report-cell actions">
                        <button
                          className="btn-danger btn-sm"
                          disabled={s.status === "shuru nahi hua"}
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
                        <h3>Logs ({s.logs.length})</h3>
                        {s.logs.length === 0 ? (
                          <p className="subtle">Is student ka koi log nahi hai.</p>
                        ) : (
                          <div className="log-list">
                            {s.logs.map((l) => (
                              <div className="log-item" key={l.id}>
                                <div className="log-main">
                                  <span className={l.isViolation ? "badge error" : "badge"}>
                                    {l.isViolation ? "Violation" : "Normal"}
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

      {tab === "questions" && (
        <>
          <section className="card">
            <h2>Naya question</h2>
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
              <button onClick={add}>Question add karo</button>
            </div>
          </section>

          <section className="card">
            <h2>Questions ({questions.length})</h2>
            {questions.length === 0 ? (
              <p className="empty-text">Abhi koi question nahi hai</p>
            ) : (
              <div className="list-stack">
                {questions.map((q) => (
                  <div className="list-item" key={q.id}>
                    <div className="list-item-main">
                      <div className="list-item-title">{q.text}</div>
                      <div className="list-item-sub">Sahi jawab: {q.answer}</div>
                    </div>
                    <button className="btn-danger btn-sm" onClick={() => remove(q.id)}>Delete</button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {tab === "students" && <Students />}
    </div>
  );
}
