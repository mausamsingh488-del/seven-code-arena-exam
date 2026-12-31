import { useEffect, useState } from "react";
import { api } from "./api";

export default function Students() {
  const [list, setList] = useState([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");

  const load = () =>
    api("admin/users")
      .then(setList)
      .catch((e) => {
        setMsgType("error");
        setMessage(e.message);
      });
  useEffect(() => { load(); }, []);

  async function send(url, body, done) {
    try {
      await api(url, body);
      setMsgType("success");
      setMessage(done);
      load();
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

  return (
    <section className="card">
      <h2>Students ({list.length})</h2>
      <div className="form-row">
        <input placeholder="Student ka naam" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input placeholder="Password (8+)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button onClick={() => send("admin/users", { username, password }, "Student ban gaya ✓")}>
          Student banao
        </button>
      </div>
      {message && <p className={"msg " + msgType}>{message}</p>}

      {list.length === 0 ? (
        <p className="empty-text" style={{ marginTop: 12 }}>Abhi koi student nahi hai</p>
      ) : (
        <div className="list-stack">
          {list.map((s) => (
            <div className="list-item" key={s.username}>
              <div className="list-item-main">
                <div className="list-item-title">{s.username}</div>
              </div>
              <button className="btn-danger btn-sm" onClick={() => send("admin/users/delete", { username: s.username }, "Delete ho gaya")}>
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
