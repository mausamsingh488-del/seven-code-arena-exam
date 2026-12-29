import { useState } from "react";
import { api } from "./api";
import Exam from "./Exam";
import Admin from "./Admin";

export default function App() {
  const [role, setRole] = useState(sessionStorage.getItem("role"));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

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

  return (
    <div>
      <button onClick={logout}>Logout</button>
      {role === "admin" ? <Admin /> : <Exam />}
    </div>
  );
}