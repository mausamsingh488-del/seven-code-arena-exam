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

  async function shareScreen() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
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

  // timer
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

  // tab aur fullscreen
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

  // screen share band hua to
  useEffect(() => {
    if (!screen) return;
    screen.getVideoTracks()[0].onended = () => {
      setScreen(null);
      if (exam && !result) log("Screen share band");
    };
  }, [screen, exam, result]);

  // submit ke baad sharing aur fullscreen band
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

  return (
    <div>
      <h1>JavaScript Test</h1>
      <h2>Time: {timeLeft} sec</h2>
      {!result && <Webcam />}
      {!result && screen && <p>Screen share: ON ✓</p>}
      {!result && !screen && (
        <p>
          Screen share band hai. <button onClick={shareScreen}>Dobara share karo</button>
        </p>
      )}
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