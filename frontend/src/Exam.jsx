import { useEffect, useState } from "react";
import { api } from "./api";
import Webcam from "./Webcam";

export default function Exam() {
  const [exam, setExam] = useState(null);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [message, setMessage] = useState("");

  async function start() {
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

  async function choose(id, option) {
    const next = { ...answers, [id]: option };
    setAnswers(next);
    try {
      await api("save", { answers: next });
      setMessage("Saved ✓");
    } catch {
      setMessage("Save nahi hua");
    }
  }

  async function submit() {
    try {
      setResult(await api("submit", { answers }));
    } catch (e) {
      setMessage(e.message);
    }
  }

  useEffect(() => {
    if (!exam || result || timeLeft === 0) return;
    const id = setTimeout(
      () => setTimeLeft(Math.max(0, Math.ceil((exam.endsAt - Date.now()) / 1000))),
      500
    );
    return () => clearTimeout(id);
  });

  useEffect(() => {
    if (exam && !result && timeLeft === 0) submit();
  }, [timeLeft]);

  useEffect(() => {
    if (!exam || result) return;
    const onChange = () =>
      api("event", { what: document.hidden ? "Tab chhoda" : "Wapas aaya" }).catch(() => {});
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [exam, result]);

  if (!exam) {
    return (
      <div>
        <h1>JavaScript Test</h1>
        <p>Time 5 minute hai. Exam mein camera on rahega aur tab badalna record hoga.</p>
        <button onClick={start}>Exam shuru karo</button>
        <p>{message}</p>
      </div>
    );
  }

  return (
    <div>
      <h1>JavaScript Test</h1>
      <h2>Time: {timeLeft} sec</h2>
      {!result && <Webcam />}
      {exam.questions.map((q) => (
        <div key={q.id}>
          <p>{q.text}</p>
          {q.options.map((option) => (
            <label key={option}>
              <input
                type="radio"
                name={"q" + q.id}
                checked={answers[q.id] === option}
                disabled={result !== null}
                onChange={() => choose(q.id, option)}
              />
              {option}
            </label>
          ))}
        </div>
      ))}
      <p>{message}</p>
      <button onClick={submit} disabled={result !== null}>Submit</button>
      {result && <h2>Score: {result.score} / {result.total}</h2>}
    </div>
  );
}