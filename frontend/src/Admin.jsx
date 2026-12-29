import { useEffect, useState } from "react";
import { api } from "./api";

export default function Admin() {
  const [report, setReport] = useState({ results: [], events: [] });

  const load = () => api("admin/report").then(setReport);
  useEffect(() => { load(); }, []);

  async function reset(username) {
    await api("admin/reset", { username });
    load();
  }

  return (
    <div>
      <h1>Admin Dashboard</h1>
      <button onClick={load}>Refresh</button>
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