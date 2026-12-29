import { useEffect, useState } from "react";
import Webcam from "./Webcam";

function post(url, data) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).then((res) => res.json());
}

export default function App() {
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [sessionId, setSessionId] = useState(null);
  const [endsAt, setEndsAt] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [events, setEvents] = useState([]);
  const [saveStatus, setSaveStatus] = useState("");

  useEffect(() => {
    fetch("/questions").then((res) => res.json()).then(setQuestions);

    post("/submit/start", { id: localStorage.getItem("examId") }).then((data) => {
      localStorage.setItem("examId", data.id);
      setSessionId(data.id);
      setEndsAt(Date.now() + data.timeLeft * 1000);
      setTimeLeft(data.timeLeft);
      setAnswers(data.answers);
      setResult(data.result);
    });
  }, []);

  async function choose(questionId, option) {
    const next = { ...answers, [questionId]: option };
    setAnswers(next);
    setSaveStatus("Saving...");
    const data = await post("/submit/save", { id: sessionId, answers: next });
    setSaveStatus(data.saved ? "Saved ✓" : "Save nahi hua");
  }

  async function submit() {
    setResult(await post("/submit", { id: sessionId, answers }));
  }

  useEffect(() => {
    if (result || timeLeft === null) return;
    if (timeLeft === 0) {
      submit();
      return;
    }
    const id = setTimeout(
      () => setTimeLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))),
      500
    );
    return () => clearTimeout(id);
  });

  useEffect(() => {
    if (result) return;

    function onChange() {
      const what = document.hidden ? "Tab chhoda" : "Wapas aaya";
      setEvents((old) => [...old, new Date().toLocaleTimeString() + " - " + what]);
      post("/submit/event", { what });
    }

    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [result]);

  function newTest() {
    localStorage.removeItem("examId");
    location.reload();
  }

  return (
    <div>
      <h1>JavaScript Test</h1>
      <h2>Time: {timeLeft} sec</h2>
      {!result && <Webcam />}

      {questions.map((q) => (
        <div key={q.id}>
          <p>{q.text}</p>
          {q.options.map((option) => (
            <label key={option}>
              <input
                type="radio"
                name={"q" + q.id}
                checked={answers[q.id] === option}
                disabled={result !== null || !sessionId}
                onChange={() => choose(q.id, option)}
              />
              {option}
            </label>
          ))}
        </div>
      ))}
      <p>{saveStatus}</p>

      <button onClick={submit} disabled={result !== null || !sessionId}>
        Submit
      </button>
      {result && <h2>Score: {result.score} / {result.total}</h2>}
      <button onClick={newTest}>Naya test (testing)</button>

      <h3>Activity</h3>
      {events.map((e, i) => (
        <p key={i}>{e}</p>
      ))}
    </div>
  );
}