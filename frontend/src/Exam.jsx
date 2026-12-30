import { useEffect, useState } from "react";
import { api } from "./api";
import Webcam from "./Webcam";

const log = (what) => api("event", { what }).catch(() => {});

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

  if (!exam) {
    return (
      <div>
        <h1>JavaScript Test</h1>
        <p>Exam mein camera aur screen share on rahenge. Tab badalna record hoga.</p>
        <button onClick={shareScreen}>{screen ? "Screen shared ✓" : "Screen share karo"}</button>
        <button onClick={start} disabled={!screen}>Exam shuru karo</button>
        <p>{message}</p>
      </div>
    );
  }

  if (result) {
    return (
      <div>
        <h1>Exam submit ho gaya</h1>
        <h2>Score: {result.score} / {result.total}</h2>
      </div>
    );
  }

  const q = exam.questions[current];
  if (!q) return <p>Abhi koi question nahi hai</p>;

  const color = (item) =>
    marked[item.id] ? "#d97706" : answers[item.id] ? "#16a34a" : "#4b5563";

  return (
    <div>
      <h1>JavaScript Test</h1>
      <h2>Time: {timeLeft} sec</h2>
      <Webcam />
      {screen ? (
        <p>Screen share: ON ✓</p>
      ) : (
        <p>
          Screen share band hai. <button onClick={shareScreen}>Dobara share karo</button>
        </p>
      )}

      <div>
        {exam.questions.map((item, i) => (
          <button
            key={item.id}
            onClick={() => setCurrent(i)}
            style={{ background: color(item), outline: i === current ? "3px solid white" : "none" }}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <p>Hara: jawab diya, Narangi: review, Slaty: khali</p>

      <h2>Question {current + 1} / {exam.questions.length}</h2>
      <p>{q.text}</p>
      {q.options.map((option) => (
        <label key={option}>
          <input
            type="radio"
            name={"q" + q.id}
            checked={answers[q.id] === option}
            onChange={() => save({ ...answers, [q.id]: option })}
          />
          {option}
        </label>
      ))}
      <p>{message}</p>

      <div>
        <button onClick={() => setCurrent(current - 1)} disabled={current === 0}>Previous</button>
        <button onClick={() => setCurrent(current + 1)} disabled={current === exam.questions.length - 1}>Next</button>
        <button onClick={() => setMarked({ ...marked, [q.id]: !marked[q.id] })}>
          {marked[q.id] ? "Review hatao" : "Mark for Review"}
        </button>
        <button onClick={() => clearAnswer(q.id)} disabled={!answers[q.id]}>Clear Response</button>
      </div>
      <button onClick={submit}>Submit</button>
    </div>
  );
}