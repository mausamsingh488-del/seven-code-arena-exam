import { useEffect, useState } from "react";
import { api } from "./api";

const CONSENT_METHODS = [
  "Signed Paper Form",
  "Email",
  "Verified Call",
  "Digital Form",
  "In Person",
];

const todayISO = () => new Date().toISOString().slice(0, 10);

export default function Students() {
  const [list, setList] = useState([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");

  const [openConsent, setOpenConsent] = useState(null);
  const [parentName, setParentName] = useState("");
  const [method, setMethod] = useState(CONSENT_METHODS[0]);
  const [consentDate, setConsentDate] = useState(todayISO());
  const [revokeReason, setRevokeReason] = useState("");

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
      return true;
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
      return false;
    }
  }

  function toggleConsentPanel(student) {
    if (openConsent === student.username) {
      setOpenConsent(null);
      return;
    }
    const existing = student.parentConsent;
    setOpenConsent(student.username);
    setParentName(existing?.parentName || "");
    setMethod(existing?.method || CONSENT_METHODS[0]);
    setConsentDate(existing?.consentDate || todayISO());
    setRevokeReason("");
  }

  async function saveConsent(stuName) {
    const ok = await send(
      "admin/parent-consent",
      { username: stuName, parentName, method, consentDate },
      `${stuName} ka parent consent save ho gaya ✓`
    );
    if (ok) setOpenConsent(null);
  }

  async function revokeConsent(stuName) {
    const ok = await send(
      "admin/parent-consent/revoke",
      { username: stuName, reason: revokeReason },
      `${stuName} ka parent consent wapas le liya gaya`
    );
    if (ok) {
      setRevokeReason("");
      setOpenConsent(null);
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
          {list.map((s) => {
            const pc = s.parentConsent;
            const isActive = pc?.status === "active";
            const isRevoked = pc?.status === "revoked";
            const isOpen = openConsent === s.username;

            return (
              <div className="report-card" key={s.username}>
                <div className="list-item" style={{ border: "none", margin: 0 }}>
                  <div className="list-item-main">
                    <div className="list-item-title">
                      {s.username}{" "}
                      {isActive ? (
                        <span className="badge success" style={{ marginLeft: 6 }}>Parent consent ✓</span>
                      ) : isRevoked ? (
                        <span className="badge error" style={{ marginLeft: 6 }}>Consent wapas</span>
                      ) : (
                        <span className="badge warn" style={{ marginLeft: 6 }}>Consent baaki</span>
                      )}
                    </div>
                    {isActive && (
                      <div className="list-item-sub">
                        Parent: {pc.parentName} • Tareeka: {pc.method} • Tareekh: {pc.consentDate}
                      </div>
                    )}
                    {isRevoked && (
                      <div className="list-item-sub">
                        Wapas liya gaya ({pc.revokedAt}) — {pc.revokeReason}
                      </div>
                    )}
                  </div>
                  <div className="btn-group">
                    <button className="btn-secondary btn-sm" onClick={() => toggleConsentPanel(s)}>
                      {isOpen ? "Band karo" : "Parent consent"}
                    </button>
                    <button
                      className="btn-danger btn-sm"
                      onClick={() => send("admin/users/delete", { username: s.username }, "Delete ho gaya")}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="report-logs">
                    <h3>Parent / Guardian Consent — {s.username}</h3>
                    {isActive ? (
                      <div className="form-stack">
                        <p className="subtle">
                          Parent: <strong>{pc.parentName}</strong> • Tareeka: <strong>{pc.method}</strong> •{" "}
                          Tareekh: <strong>{pc.consentDate}</strong> (darj: {pc.recordedBy}, {pc.recordedAt})
                        </p>
                        <div className="form-row">
                          <input
                            placeholder="Wapas lene ki wajah (optional)"
                            value={revokeReason}
                            onChange={(e) => setRevokeReason(e.target.value)}
                          />
                          <button className="btn-danger btn-sm" onClick={() => revokeConsent(s.username)}>
                            Consent wapas lo
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="form-stack">
                        {isRevoked && (
                          <p className="msg warn">
                            Pichhla consent ({pc.parentName}, {pc.consentDate}) wapas liya gaya tha: {pc.revokeReason}
                          </p>
                        )}
                        <div className="form-row">
                          <input
                            placeholder="Parent / Guardian ka naam"
                            value={parentName}
                            onChange={(e) => setParentName(e.target.value)}
                          />
                          <select value={method} onChange={(e) => setMethod(e.target.value)}>
                            {CONSENT_METHODS.map((m) => (
                              <option key={m} value={m}>{m}</option>
                            ))}
                          </select>
                          <input
                            type="date"
                            value={consentDate}
                            onChange={(e) => setConsentDate(e.target.value)}
                            style={{ flex: "0 0 160px" }}
                          />
                          <button className="btn-success btn-sm" onClick={() => saveConsent(s.username)}>
                            Consent save karo
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
