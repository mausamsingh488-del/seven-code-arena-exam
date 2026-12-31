import { useEffect, useState } from "react";
import { api } from "./api";
import Webcam from "./Webcam";

const log = (what) => api("event", { what }).catch(() => {});
const formatTime = (sec) => {
  if (sec === null || sec === undefined) return "--:--";
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
};

export default function Exam() {
  const [exam, setExam] = useState(null);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [message, setMessage] = useState("");
  const [screen, setScreen] = useState(null);
  const [current, setCurrent] = useState(0); // kaunsa question khula hai
  const [marked, setMarked] = useState({}); // review wale

  async function shareScreen() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 } });
      const surface = stream.getVideoTracks()[0].getSettings().displaySurface;
      if (surface && surface !== "monitor") {
        stream.getTracks().forEach((t) => t.stop());
        setMessage("Entire Screen chuno, tab ya window nahi");
        return;
      }
      setScreen(stream);
      setMessage("");
    } catch (e) {
      setMessage("Screen share nahi hui: " + e.name);
    }
  }

  async function start() {
    document.documentElement.requestFullscreen?.().catch(() => {});
    try {
      const questions = await api("questions");
      const data = await api("start", {});
      setExam({ questions, endsAt: Date.now() + data.timeLeft * 1000 });
      setAnswers(data.answers);
      setResult(data.result);
      setTimeLeft(data.timeLeft);
    } catch (e) {
      setMessage(e.message);
    }
  }

  async function save(next) {
    setAnswers(next);
    try {
      await api("save", { answers: next });
      setMessage("Saved ✓");
    } catch {
      setMessage("Save nahi hua");
    }
  }

  function clearAnswer(id) {
    const next = { ...answers };
    delete next[id];
    save(next);
  }

  async function submit() {
    try {
      setResult(await api("submit", { answers }));
    } catch (e) {
      setMessage(e.message);
    }
  }

  useEffect(() => {
    if (!exam || result) return;
    const id = setInterval(
      () => setTimeLeft(Math.max(0, Math.ceil((exam.endsAt - Date.now()) / 1000))),
      500
    );
    return () => clearInterval(id);
  }, [exam, result]);

  useEffect(() => {
    if (exam && !result && timeLeft === 0) submit();
  }, [timeLeft]);

  useEffect(() => {
    if (!exam || result) return;
    const onTab = () => log(document.hidden ? "Tab chhoda" : "Wapas aaya");
    const onFull = () => log(document.fullscreenElement ? "Fullscreen on" : "Fullscreen band");
    document.addEventListener("visibilitychange", onTab);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      document.removeEventListener("visibilitychange", onTab);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, [exam, result]);

  useEffect(() => {
    if (!screen) return;
    screen.getVideoTracks()[0].onended = () => {
      setScreen(null);
      if (exam && !result) log("Screen share band");
    };
  }, [screen, exam, result]);

  useEffect(() => {
    if (!result) return;
    screen?.getTracks().forEach((t) => t.stop());
    if (document.fullscreenElement) document.exitFullscreen();
  }, [result]);

  const msgClass = message.includes("✓") ? "msg success" : "msg error";

  if (!exam) {
    return (
      <div className="card narrow-card">
        <h1>JavaScript Test</h1>
        <p>Exam mein camera aur screen share on rahenge. Tab badalna record hoga.</p>
        <div className="btn-group" style={{ marginTop: 16 }}>
          <button className={screen ? "btn-success" : "btn-secondary"} onClick={shareScreen}>
            {screen ? "Screen shared ✓" : "Screen share karo"}
          </button>
          <button onClick={start} disabled={!screen}>Exam shuru karo</button>
        </div>
        {message && <p className={msgClass}>{message}</p>}
      </div>
    );
  }

  if (result) {
    return (
      <div className="card narrow-card text-center">
        <h1>Exam submit ho gaya</h1>
        <p>Aapke jawab save ho gaye hain.</p>
        <div className="score-box">
          <div className="subtle">Aapka Score</div>
          <div className="score-value">{result.score} / {result.total}</div>
        </div>
      </div>
    );
  }

  const q = exam.questions[current];
  if (!q) return <div className="card narrow-card"><p className="empty-text">Abhi koi question nahi hai</p></div>;

  const paletteClass = (item, i) => {
    const cls = ["palette-btn"];
    if (marked[item.id]) cls.push("review");
    else if (answers[item.id]) cls.push("answered");
    if (i === current) cls.push("active");
    return cls.join(" ");
  };

  return (
    <div>
      <div className="exam-topbar">
        <h1 className="exam-title">JavaScript Test</h1>
        <div className="exam-status-row">
          {screen ? (
            <span className="badge success">Screen ON ✓</span>
          ) : (
            <button className="btn-warn btn-sm" onClick={shareScreen}>Screen dobara share karo</button>
          )}
          <div className={"timer-pill" + (timeLeft !== null && timeLeft <= 60 ? " low" : "")}>
            Time: {formatTime(timeLeft)}
          </div>
        </div>
      </div>

      <div className="exam-layout">
        <section className="card">
          <div className="question-meta">
            <span>Question {current + 1} / {exam.questions.length}</span>
            {marked[q.id] && <span className="badge warn">Marked for Review</span>}
          </div>
          <div className="question-text">{q.text}</div>

          <div className="options-list">
            {q.options.map((option) => (
              <label key={option} className="option-card">
                <input
                  type="radio"
                  name={"q" + q.id}
                  checked={answers[q.id] === option}
                  onChange={() => save({ ...answers, [q.id]: option })}
                />
                <span>{option}</span>
              </label>
            ))}
          </div>

          {message && <p className={msgClass}>{message}</p>}

          <div className="exam-actions">
            <button className="btn-secondary" onClick={() => setCurrent(current - 1)} disabled={current === 0}>
              Previous
            </button>
            <button className="btn-secondary" onClick={() => setCurrent(current + 1)} disabled={current === exam.questions.length - 1}>
              Next
            </button>
            <button className="btn-warn" onClick={() => setMarked({ ...marked, [q.id]: !marked[q.id] })}>
              {marked[q.id] ? "Review hatao" : "Mark for Review"}
            </button>
            <button className="btn-secondary" onClick={() => clearAnswer(q.id)} disabled={!answers[q.id]}>
              Clear Response
            </button>
          </div>

          <div className="submit-bar">
            <button className="btn-success" onClick={submit}>Submit Exam</button>
          </div>
        </section>

        <aside className="exam-side">
          <div className="card">
            <Webcam />
          </div>

          <div className="card">
            <h3>Question Palette</h3>
            <div className="palette-grid">
              {exam.questions.map((item, i) => (
                <button
                  key={item.id}
                  className={paletteClass(item, i)}
                  onClick={() => setCurrent(i)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <div className="legend">
              <span className="legend-item"><i className="legend-dot answered" /> Jawab</span>
              <span className="legend-item"><i className="legend-dot review" /> Review</span>
              <span className="legend-item"><i className="legend-dot empty" /> Khali</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
