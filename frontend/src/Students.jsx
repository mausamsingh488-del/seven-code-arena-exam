import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { checkSampleQuality, detectVideo } from "./faceService";

const CONSENT_METHODS = [
  "Signed Paper Form",
  "Email",
  "Verified Call",
  "Digital Form",
  "In Person",
];

const TEST_CONDITIONS = [
  "Normal light",
  "Low light",
  "Bright / Backlight",
  "With glasses (chashma)",
  "Without glasses",
  "Different person (impostor)",
];

const todayISO = () => new Date().toISOString().slice(0, 10);

export default function Students({ batches: propBatches = [], onBatchesChanged }) {
  const [list, setList] = useState([]);
  const [batches, setBatches] = useState(propBatches);
  const [newBatchName, setNewBatchName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [newUserBatch, setNewUserBatch] = useState("");
  const [message, setMessage] = useState("");
  const [msgType, setMsgType] = useState("success");

  // CSV import
  const [csvText, setCsvText] = useState("");
  const [importSummary, setImportSummary] = useState(null);

  // Password reset
  const [resetUser, setResetUser] = useState(null);
  const [resetPass, setResetPass] = useState("");

  const [openConsent, setOpenConsent] = useState(null);
  const [parentName, setParentName] = useState("");
  const [method, setMethod] = useState(CONSENT_METHODS[0]);
  const [consentDate, setConsentDate] = useState(todayISO());
  const [revokeReason, setRevokeReason] = useState("");

  // Face registration panel
  const [openFace, setOpenFace] = useState(null);
  const [regConfirm, setRegConfirm] = useState(false);
  const [samples, setSamples] = useState([]);
  const [camHint, setCamHint] = useState("");
  const [capturing, setCapturing] = useState(false);
  const regVideoRef = useRef(null);
  const regStreamRef = useRef(null);

  // Threshold calibration panel
  const [showCalib, setShowCalib] = useState(false);
  const [calibUser, setCalibUser] = useState("");
  const [calibCondition, setCalibCondition] = useState(TEST_CONDITIONS[0]);
  const [calibResults, setCalibResults] = useState([]);
  const [calibHint, setCalibHint] = useState("");
  const calibVideoRef = useRef(null);
  const calibStreamRef = useRef(null);

  const stopStream = (ref) => {
    ref.current?.getTracks().forEach((t) => t.stop());
    ref.current = null;
  };

  useEffect(() => {
    return () => {
      stopStream(regStreamRef);
      stopStream(calibStreamRef);
    };
  }, []);

  const load = () =>
    Promise.all([api("admin/users"), api("admin/batches")])
      .then(([users, batchList]) => {
        setList(users);
        setBatches(batchList);
      })
      .catch((e) => {
        setMsgType("error");
        setMessage(e.message);
      });
  useEffect(() => { load(); }, []);

  async function createBatch() {
    const ok = await send("admin/batches", { name: newBatchName }, "Batch ban gaya ✓");
    if (ok) {
      setNewBatchName("");
      onBatchesChanged?.();
    }
  }

  async function deleteBatch(id) {
    const ok = await send("admin/batches/delete", { id }, "Batch delete ho gaya");
    if (ok) onBatchesChanged?.();
  }

  async function assignBatch(stuName, batchId) {
    const ok = await send(
      "admin/users/batch",
      { username: stuName, batch_id: batchId ? Number(batchId) : null },
      `${stuName} ka batch update ho gaya ✓`
    );
    if (ok) onBatchesChanged?.();
  }

  async function doPasswordReset(stuName) {
    const ok = await send(
      "admin/users/reset-password",
      { username: stuName, newPassword: resetPass },
      `${stuName} ka password reset ho gaya ✓ (purana login band)`
    );
    if (ok) {
      setResetUser(null);
      setResetPass("");
    }
  }

  async function onCsvFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    e.target.value = "";
  }

  async function importCsv() {
    setImportSummary(null);
    try {
      const res = await api("admin/users/import", { csv: csvText });
      setImportSummary(res);
      setMsgType("success");
      setMessage(`${res.imported} student import hue, ${res.skipped} skip`);
      if (res.imported > 0) setCsvText("");
      load();
      onBatchesChanged?.();
    } catch (e) {
      setMsgType("error");
      setMessage(e.message);
    }
  }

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

  async function toggleFacePanel(student) {
    stopStream(regStreamRef);
    setSamples([]);
    setRegConfirm(false);
    setCamHint("");
    if (openFace === student.username) {
      setOpenFace(null);
      return;
    }
    setOpenFace(student.username);
    setCamHint("Camera start ho raha hai...");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      regStreamRef.current = stream;
      if (regVideoRef.current) regVideoRef.current.srcObject = stream;
      setCamHint("Camera ON — student seedha dekhe aur 3-5 samples lo.");
    } catch (e) {
      setCamHint("Camera nahi chala: " + e.name);
    }
  }

  async function captureSample() {
    if (!regVideoRef.current || regVideoRef.current.readyState < 2) {
      setCamHint("Camera ready hone ka intezaar karo");
      return;
    }
    if (samples.length >= 5) {
      setCamHint("Maximum 5 samples ho gaye");
      return;
    }
    setCapturing(true);
    try {
      const result = await detectVideo(regVideoRef.current);
      const q = checkSampleQuality(result, regVideoRef.current);
      if (!q.ok) {
        setCamHint("Sample reject: " + q.reason);
      } else {
        setSamples((prev) => [...prev, q.embedding]);
        setCamHint(`Sample ${samples.length + 1} captured ✓ (brightness: ${q.brightness})`);
      }
    } catch {
      setCamHint("Face model load nahi hua");
    } finally {
      setCapturing(false);
    }
  }

  async function saveFace(stuName) {
    const ok = await send(
      "admin/face/register",
      { username: stuName, embeddings: samples, consentConfirmed: regConfirm },
      `${stuName} ka face (${samples.length} samples) register ho gaya ✓`
    );
    if (ok) {
      stopStream(regStreamRef);
      setOpenFace(null);
      setSamples([]);
      setRegConfirm(false);
    }
  }

  async function deleteFace(stuName) {
    await send("admin/face/delete", { username: stuName }, `${stuName} ka face data delete ho gaya`);
  }

  async function toggleCalib() {
    if (showCalib) {
      stopStream(calibStreamRef);
      setShowCalib(false);
      return;
    }
    setShowCalib(true);
    setCalibHint("Camera start ho raha hai...");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      calibStreamRef.current = stream;
      if (calibVideoRef.current) calibVideoRef.current.srcObject = stream;
      setCalibHint("Camera ON — condition chun kar sample test karo (data save nahi hota).");
    } catch (e) {
      setCalibHint("Camera nahi chala: " + e.name);
    }
  }

  async function runCalibSample() {
    if (!calibUser) {
      setCalibHint("Pehle registered student chuno");
      return;
    }
    if (!calibVideoRef.current || calibVideoRef.current.readyState < 2) return;
    try {
      const res = await detectVideo(calibVideoRef.current);
      const face = res?.face?.[0];
      if (!face || !face.embedding || face.embedding.length !== 1024) {
        setCalibHint("Clear single face nahi mila");
        return;
      }
      const match = await api("admin/face/test-match", {
        username: calibUser,
        embedding: Array.from(face.embedding),
      });
      setCalibResults((prev) => [
        {
          id: Date.now(),
          user: calibUser,
          condition: calibCondition,
          similarity: match.similarity,
          threshold: match.threshold,
          matched: match.matched,
        },
        ...prev,
      ]);
      setCalibHint(`${calibCondition}: score ${match.similarity} (${match.matched ? "MATCH" : "MISMATCH"})`);
    } catch (e) {
      setCalibHint(e.message);
    }
  }

  const genuineScores = calibResults
    .filter((r) => !r.condition.includes("impostor"))
    .map((r) => r.similarity);
  const impostorScores = calibResults
    .filter((r) => r.condition.includes("impostor"))
    .map((r) => r.similarity);
  const registeredStudents = list.filter((s) => s.faceSamples > 0);

  return (
    <>
      <section className="card">
        <h2>Classes / Batches ({batches.length})</h2>
        <div className="form-row">
          <input
            placeholder="Naya batch naam (e.g. Class 10-A)"
            value={newBatchName}
            onChange={(e) => setNewBatchName(e.target.value)}
          />
          <button onClick={createBatch}>Batch banao</button>
        </div>
        {batches.length > 0 && (
          <div className="list-stack" style={{ marginTop: 10 }}>
            {batches.map((b) => (
              <div className="list-item" key={b.id}>
                <div className="list-item-main">
                  <div className="list-item-title">{b.name}</div>
                  <div className="list-item-sub">
                    {b.studentCount} student{b.studentCount === 1 ? "" : "s"} • {b.examCount} exam{b.examCount === 1 ? "" : "s"}
                  </div>
                </div>
                <button
                  className="btn-danger btn-sm"
                  disabled={b.examCount > 0}
                  title={b.examCount > 0 ? "Pehle exam ka batch badlo" : "Batch delete karo"}
                  onClick={() => deleteBatch(b.id)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <h2>Students ({list.length})</h2>
        <div className="form-row">
          <input placeholder="Student ka naam" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input placeholder="Password (8+)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <select value={newUserBatch} onChange={(e) => setNewUserBatch(e.target.value)} title="Batch chuno">
            <option value="">Koi batch nahi</option>
            {batches.map((b) => (
              <option key={b.id} value={String(b.id)}>{b.name}</option>
            ))}
          </select>
          <button
            onClick={async () => {
              const ok = await send(
                "admin/users",
                { username, password, batch_id: newUserBatch ? Number(newUserBatch) : null },
                "Student ban gaya ✓"
              );
              if (ok) {
                setUsername("");
                setPassword("");
                onBatchesChanged?.();
              }
            }}
          >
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
              const isFaceOpen = openFace === s.username;

              return (
                <div className="report-card" key={s.username}>
                  <div className="list-item" style={{ border: "none", margin: 0 }}>
                    <div className="list-item-main">
                      <div className="list-item-title">
                        {s.username}{" "}
                        {s.batchName && (
                          <span className="badge" style={{ marginLeft: 6 }}>{s.batchName}</span>
                        )}
                        {isActive ? (
                          <span className="badge success" style={{ marginLeft: 6 }}>Parent consent ✓</span>
                        ) : isRevoked ? (
                          <span className="badge error" style={{ marginLeft: 6 }}>Consent wapas</span>
                        ) : (
                          <span className="badge warn" style={{ marginLeft: 6 }}>Consent baaki</span>
                        )}
                        {s.faceSamples > 0 ? (
                          <span className="badge success" style={{ marginLeft: 6 }}>
                            Face ✓ ({s.faceSamples})
                          </span>
                        ) : (
                          <span className="badge" style={{ marginLeft: 6 }}>Face nahi</span>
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
                      <select
                        value={s.batch_id ? String(s.batch_id) : ""}
                        onChange={(e) => assignBatch(s.username, e.target.value)}
                        title="Student ka batch badlo"
                        style={{ padding: "4px 6px", fontSize: 13 }}
                      >
                        <option value="">No batch</option>
                        {batches.map((b) => (
                          <option key={b.id} value={String(b.id)}>{b.name}</option>
                        ))}
                      </select>
                      <button
                        className="btn-secondary btn-sm"
                        onClick={() => {
                          setResetUser(resetUser === s.username ? null : s.username);
                          setResetPass("");
                        }}
                      >
                        {resetUser === s.username ? "Cancel" : "Reset pass"}
                      </button>
                      <button className="btn-secondary btn-sm" onClick={() => toggleConsentPanel(s)}>
                        {isOpen ? "Band karo" : "Parent consent"}
                      </button>
                      <button
                        className="btn-secondary btn-sm"
                        disabled={!isActive}
                        title={!isActive ? "Pehle parent consent save karo" : "Face register karo"}
                        onClick={() => toggleFacePanel(s)}
                      >
                        {isFaceOpen ? "Face band" : s.faceSamples > 0 ? "Face dobara" : "Face register"}
                      </button>
                      {s.faceSamples > 0 && (
                        <button className="btn-danger btn-sm" onClick={() => deleteFace(s.username)}>
                          Face delete
                        </button>
                      )}
                      <button
                        className="btn-danger btn-sm"
                        onClick={() => send("admin/users/delete", { username: s.username }, "Delete ho gaya")}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {resetUser === s.username && (
                    <div className="report-logs">
                      <h3>Password Reset — {s.username}</h3>
                      <div className="form-row">
                        <input
                          type="password"
                          autoComplete="new-password"
                          placeholder="Naya password (8+ akshar)"
                          value={resetPass}
                          onChange={(e) => setResetPass(e.target.value)}
                        />
                        <button className="btn-success btn-sm" onClick={() => doPasswordReset(s.username)}>
                          Save Password
                        </button>
                        <button className="btn-secondary btn-sm" onClick={() => { setResetUser(null); setResetPass(""); }}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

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

                  {isFaceOpen && (
                    <div className="report-logs">
                      <h3>Face Register — {s.username} ({samples.length}/5 samples)</h3>
                      <p className="subtle">
                        Sirf numeric face embeddings save hongi — registration photos save nahi hoti.
                      </p>
                      <video
                        ref={regVideoRef}
                        autoPlay
                        playsInline
                        muted
                        className="webcam-video"
                        style={{ maxWidth: 300, marginTop: 8, marginBottom: 8 }}
                      />
                      <p className="subtle">{camHint}</p>
                      <label className="check-label" style={{ marginTop: 8 }}>
                        <input
                          type="checkbox"
                          checked={regConfirm}
                          onChange={(e) => setRegConfirm(e.target.checked)}
                        />
                        <span>Student saamne maujood hai aur parent consent ke saath face registration ke liye sehmat hai</span>
                      </label>
                      <div className="btn-group" style={{ marginTop: 10 }}>
                        <button
                          className="btn-secondary btn-sm"
                          onClick={captureSample}
                          disabled={capturing || samples.length >= 5}
                        >
                          {capturing ? "Checking..." : `Sample lo (${samples.length}/5)`}
                        </button>
                        <button
                          className="btn-success btn-sm"
                          onClick={() => saveFace(s.username)}
                          disabled={!regConfirm || samples.length < 3}
                        >
                          Save Face ({samples.length})
                        </button>
                        <button
                          className="btn-secondary btn-sm"
                          onClick={() => {
                            stopStream(regStreamRef);
                            setOpenFace(null);
                            setSamples([]);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="card">
        <h2>CSV se Students Import</h2>
        <p className="subtle" style={{ marginBottom: 8 }}>
          Format: <code>username,password,batch</code> (batch optional — naya batch naam apne aap ban jayega).
        </p>
        <div className="form-stack">
          <input type="file" accept=".csv,text/csv" onChange={onCsvFile} />
          <textarea
            rows={4}
            placeholder={"username,password,batch\nrahul01,Pass12345,Class 10-A\npriya02,Pass67890,Class 10-B"}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            style={{ width: "100%", padding: 8, borderRadius: 6, border: "1px solid var(--border, #d1d5db)" }}
          />
          <div>
            <button onClick={importCsv} disabled={!csvText.trim()}>Import CSV</button>
          </div>
        </div>
        {importSummary && (
          <div style={{ marginTop: 10 }}>
            <p className="msg success">
              Imported: {importSummary.imported} • Skipped: {importSummary.skipped}
              {importSummary.createdBatches?.length > 0
                ? ` • Naye batches: ${importSummary.createdBatches.join(", ")}`
                : ""}
            </p>
            {importSummary.errors?.length > 0 && (
              <div className="log-list" style={{ marginTop: 6 }}>
                {importSummary.errors.map((err, i) => (
                  <div className="log-item" key={i}>
                    <span className="log-what">{err}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <div className="section-head">
          <h2>Face Threshold Test (Calibration)</h2>
          <button className="btn-secondary btn-sm" onClick={toggleCalib}>
            {showCalib ? "Band karo" : "Test kholo"}
          </button>
        </div>
        <p className="subtle">
          Alag roshni aur chashme ke saath score check karo (koi test image save nahi hoti). Recommended env var: <code>FACE_MATCH_THRESHOLD</code>.
        </p>
        {showCalib && (
          <div style={{ marginTop: 12 }}>
            <video
              ref={calibVideoRef}
              autoPlay
              playsInline
              muted
              className="webcam-video"
              style={{ maxWidth: 300, marginBottom: 8 }}
            />
            <div className="form-row">
              <select value={calibUser} onChange={(e) => setCalibUser(e.target.value)}>
                <option value="">Student chuno...</option>
                {registeredStudents.map((s) => (
                  <option key={s.username} value={s.username}>{s.username}</option>
                ))}
              </select>
              <select value={calibCondition} onChange={(e) => setCalibCondition(e.target.value)}>
                {TEST_CONDITIONS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <button className="btn-sm" onClick={runCalibSample}>Score check karo</button>
            </div>
            {calibHint && <p className="subtle" style={{ marginTop: 8 }}>{calibHint}</p>}
            {genuineScores.length > 0 && impostorScores.length > 0 && (
              <p className="msg success" style={{ marginTop: 8 }}>
                Lowest genuine: {Math.min(...genuineScores)} • Highest impostor: {Math.max(...impostorScores)} •{" "}
                Suggested threshold: {((Math.min(...genuineScores) + Math.max(...impostorScores)) / 2).toFixed(2)}
              </p>
            )}
            {calibResults.length > 0 && (
              <div className="log-list" style={{ marginTop: 10 }}>
                {calibResults.map((r) => (
                  <div className="log-item" key={r.id}>
                    <div className="log-main">
                      <span className={r.matched ? "badge success" : "badge warn"}>
                        {r.matched ? "MATCH" : "MISMATCH"}
                      </span>
                      <span className="log-what">{r.user} — {r.condition}</span>
                    </div>
                    <span className="log-time">Score: {r.similarity} (threshold: {r.threshold})</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}
