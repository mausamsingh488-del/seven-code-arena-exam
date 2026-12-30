import { useEffect, useState } from "react";
import { api } from "./api";

export default function Students() {
  const [list, setList] = useState([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");

  const load = () => api("admin/users").then(setList).catch((e) => setMessage(e.message));
  useEffect(() => { load(); }, []);

  async function send(url, body, done) {
    try {
      await api(url, body);
      setMessage(done);
      load();
    } catch (e) {
      setMessage(e.message);
    }
  }

  return (
    <div>
      <h2>Students</h2>
      <input placeholder="Student ka naam" value={username} onChange={(e) => setUsername(e.target.value)} />
      <input placeholder="Password (8+)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button onClick={() => send("admin/users", { username, password }, "Student ban gaya ✓")}>
        Student banao
      </button>
      <p>{message}</p>
      {list.map((s) => (
        <p key={s.username}>
          {s.username}{" "}
          <button onClick={() => send("admin/users/delete", { username: s.username }, "Delete ho gaya")}>Delete</button>
        </p>
      ))}
    </div>
  );
}