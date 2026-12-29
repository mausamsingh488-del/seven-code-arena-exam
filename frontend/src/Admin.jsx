import { useEffect, useState } from "react";
import { api } from "./api";

const empty = ["", "", "", ""];

export default function Admin() {
  const [report, setReport] = useState({ results: [], events: [] });
  const [questions, setQuestions] = useState([]);
  const [text, setText] = useState("");
  const [options, setOptions] = useState(empty);
  const [correct, setCorrect] = useState(0);
  const [message, setMessage] = useState("");

  async function load() {
    setReport(await api("admin/report"));
    setQuestions(await api("admin/questions"));
  }
  useEffect(() => { load(); }, []);

  async function add() {
    try {
      await api("admin/questions", { text, options, answer: options[correct] });
      setText("");
      setOptions(empty);
      setCorrect(0);
      setMessage("Question jud gaya ✓");
      load();
    } catch (e) {
      setMessage(e.message);
    }
  }

  async function remove(id) {
    await api("admin/questions/delete", { id });
    load();
  }

  async function reset(username) {
    await api("admin/reset", { username });
    load();
  }

  return (
    <div>
      <h1>Admin Dashboard</h1>
      <button onClick={load}>Refresh</button>

      <h2>Naya question</h2>
      <input placeholder="Question" value={text} onChange={(e) => setText(e.target.value)} />
      {options.map((option, i) => (
        <div key={i}>
          <input type="radio" name="correct" checked={correct === i} onChange={() => setCorrect(i)} />
          <input
            placeholder={"Option " + (i + 1)}
            value={option}
            onChange={(e) => setOptions(options.map((o, j) => (j === i ? e.target.value : o)))}
          />
        </div>
      ))}
      <button onClick={add}>Question add karo</button>
      <p>{message}</p>

      <h2>Questions</h2>
      {questions.map((q) => (
        <p key={q.id}>
          {q.text} (Jawab: {q.answer}) <button onClick={() => remove(q.id)}>Delete</button>
        </p>
      ))}

      <h2>Results</h2>
      {report.results.map((r) => (
        <p key={r.username}>
          {r.username}: {r.score ?? "Submit nahi kiya"}{" "}
          <button onClick={() => reset(r.username)}>Reset</button>
        </p>
      ))}

      <h2>Activity</h2>
      {report.events.map((e) => (
        <p key={e.id}>{e.time} - {e.username} - {e.what}</p>
      ))}
    </div>
  );
}