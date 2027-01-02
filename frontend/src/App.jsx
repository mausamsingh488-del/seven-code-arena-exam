import { useState } from "react";
import { api } from "./api";
import Exam from "./Exam";
import Admin from "./Admin";

export default function App() {
  const [role, setRole] = useState(sessionStorage.getItem("role"));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [agreed, setAgreed] = useState(false);

  async function login() {
    try {
      const data = await api("login", { username, password });
      sessionStorage.setItem("token", data.token);
      sessionStorage.setItem("role", data.role);
      setRole(data.role);
    } catch (e) {
      setError(e.message);
    }
  }

  async function logout() {
    try {
      await api("logout", {});
    } catch {
      // token pehle se band ho to bhi local logout karo
    }
    sessionStorage.clear();
    location.reload();
  }

  if (!role) {
    return (
      <div className="center-screen">
        <div className="card auth-card">
          <h1>Online Proctoring</h1>
          <p className="subtle">Aage badhne ke liye apna login daalo</p>
          <div className="form-stack">
            <input placeholder="Naam" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input placeholder="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn-full" onClick={login}>Login</button>
          </div>
          {error && <p className="msg error">{error}</p>}
        </div>
      </div>
    );
  }

  let page = <Admin />;

  if (role !== "admin") {
    page = agreed ? (
      <Exam />
    ) : (
      <div className="card narrow-card">
        <h1>Exam se pehle padho</h1>
        <div className="consent-list">
          <p>Camera aur screen share on rahenge. Inki lagataar video ya audio record/upload nahi hoti.</p>
          <p>Face detection aapke browser mein chalta hai. Agar aapka face registered hai, to identity match ke liye numeric face embeddings server par bheje jaate hain.</p>
          <p>Exam start verify fail hone ya exam ke beech lagataar 3 baar mismatch hone par sirf admin review ke liye ek snapshot photo save hoti hai (auto-fail nahi hota).</p>
          <p>Aapke jawab, score aur activity logs server par save hote hain. Admin face data aur snapshots delete kar sakta hai.</p>
        </div>
        <label className="check-label">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>Maine padh liya hai aur main sehmat hoon</span>
        </label>
        <button className="btn-full" onClick={() => setAgreed(true)} disabled={!checked}>Aage badho</button>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">Online Proctoring</div>
        <div className="topbar-right">
          <span className="role-chip">{role}</span>
          <button className="btn-secondary btn-sm" onClick={logout}>Logout</button>
        </div>
      </header>
      <main>{page}</main>
    </div>
  );
}
