import { useEffect, useState } from "react";
import { api } from "./api";
import Students from "./Students";

const empty = ["", "", "", ""];

export default function Admin() {
  const [tab, setTab] = useState("report");
  const [report, setReport] = useState({ results: [], events: [] });
  const [questions, setQuestions] = useState([]);
  const [text, setText] = useState("");
  const [options, setOptions] = useState(empty);
  const [correct, setCorrect] = useState(0);
  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");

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
        <>
          <section className="card">
            <h2>Results ({report.results.length})</h2>
            {report.results.length === 0 ? (
              <p className="empty-text">Abhi koi attempt nahi hai</p>
            ) : (
              <div className="list-stack">
                {report.results.map((r) => (
                  <div className="list-item" key={r.username}>
                    <div className="list-item-main">
                      <div className="list-item-title">{r.username}</div>
                      <div className="list-item-sub">
                        Score: {r.score ?? "Submit nahi kiya"}
                      </div>
                    </div>
                    <button className="btn-danger btn-sm" onClick={() => reset(r.username)}>Reset</button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <h2>Activity Logs ({report.events.length})</h2>
            {report.events.length === 0 ? (
              <p className="empty-text">Abhi koi activity log nahi hai</p>
            ) : (
              <div className="list-stack">
                {report.events.map((e) => (
                  <div className="list-item" key={e.id}>
                    <div className="list-item-main">
                      <div className="list-item-title">{e.username} — {e.what}</div>
                      <div className="list-item-sub">{e.time}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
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
