import { useState } from "react";
import { api } from "./api";
import Exam from "./Exam";
import Admin from "./Admin";
import Students from "./Students";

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

  function logout() {
    sessionStorage.clear();
    location.reload();
  }

  if (!role) {
    return (
      <div>
        <h1>Login</h1>
        <input placeholder="Naam" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input placeholder="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button onClick={login}>Login</button>
        <p>{error}</p>
      </div>
    );
  }

  let page = (
    <>
      <Admin />
      <Students />
    </>
  );

  if (role !== "admin") {
    page = agreed ? (
      <Exam />
    ) : (
      <div>
        <h1>Exam se pehle padho</h1>
        <p>Camera aur screen share on rahenge. Inki video record ya upload nahi hoti.</p>
        <p>Chehre ki jaanch aapke browser mein hoti hai.</p>
        <p>Aapke jawab, score aur activity server par save hote hain. Inhe admin dekh sakta hai.</p>
        <label>
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          Maine padh liya hai aur main sehmat hoon
        </label>
        <br />
        <button onClick={() => setAgreed(true)} disabled={!checked}>Aage badho</button>
      </div>
    );
  }

  return (
    <div>
      <button onClick={logout}>Logout</button>
      {page}
    </div>
  );
}