import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import Webcam from "./Webcam";
import FaceVerify from "./FaceVerify";

const formatTime = (sec) => {
  if (sec === null || sec === undefined) return "--:--";
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
};

const statusClass = (status) =>
  status === "auto-submit"
    ? "badge error"
    : status === "submit ho gaya"
      ? "badge success"
      : status === "chal raha hai"
        ? "badge warn"
        : "badge";

export default function Exam() {
  const [exams, setExams] = useState([]);
  const [selected, setSelected] = useState(null);
  const [exam, setExam] = useState(null);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [message, setMessage] = useState("");
  const [warning, setWarning] = useState("");
  const [violationInfo, setViolationInfo] = useState({ count: 0, limit: 0 });
  const [screen, setScreen] = useState(null);
  const [cameraState, setCameraState] = useState({ camera: false, faceDetector: false, faceOk: false, error: "" });
  const [cameraCheckSynced, setCameraCheckSynced] = useState(false);
  const [faceVerifyState, setFaceVerifyState] = useState({ status: "", reason: "" });
  const [current, setCurrent] = useState(0); // kaunsa question khula hai
  const [marked, setMarked] = useState({}); // review wale

  // permission popup / screen share picker / fullscreen transition ke dauran galat violation mat banao
  const ignoreEventsUntilRef = useRef(0);
  const popupOpenRef = useRef(false);
  const resultRef = useRef(null);

  useEffect(() => {
    resultRef.current = result;
  }, [result]);

  const shouldIgnoreEvent = () => popupOpenRef.current || Date.now() < ignoreEventsUntilRef.current;

  function setPopupBusy(open) {
    popupOpenRef.current = open;
    if (!open) ignoreEventsUntilRef.current = Date.now() + 2000;
  }

  async function reportEvent(what) {
    if (!selected || resultRef.current) return;
    try {
      const data = await api("event", { examId: selected.id, what });
      setViolationInfo({ count: data.violations, limit: data.limit });
      if (data.autoSubmitted && data.result) {
        setWarning("");
        setResult(data.result);
      } else if (data.counted && data.limit > 0) {
        setWarning(
          `Warning: ${what} (${data.violations}/${data.limit}). Bachi hui chances: ${data.remaining}`
        );
      } else if (data.counted) {
        setWarning(
          `Warning: ${what} (Violation #${data.violations}). Auto-submit band hai.`
        );
      }
    } catch {
      // network error par exam mat todo
    }
  }

  async function loadExams() {
    try {
      setExams(await api("exams"));
    } catch (e) {
      setMessage(e.message);
    }
  }

  useEffect(() => { loadExams(); }, []);

  function backToList() {
    screen?.getTracks().forEach((t) => t.stop());
    if (document.fullscreenElement) document.exitFullscreen();
    setSelected(null);
    setExam(null);
    setAnswers({});
    setResult(null);
    setTimeLeft(null);
    setScreen(null);
    setCameraState({ camera: false, faceDetector: false, faceOk: false, error: "" });
    setCameraCheckSynced(false);
    setFaceVerifyState({ status: "", reason: "" });
    setCurrent(0);
    setMarked({});
    setMessage("");
    setWarning("");
    setViolationInfo({ count: 0, limit: 0 });
    loadExams();
  }

  function chooseExam(ex) {
    setSelected(ex);
    setCameraState({ camera: false, faceDetector: false, faceOk: false, error: "" });
    setCameraCheckSynced(false);
    setFaceVerifyState({ status: ex.faceVerifyStatus || "", reason: ex.faceVerifyReason || "" });
    setMessage("");
    setWarning("");
    if (ex.status === "submit ho gaya" || ex.status === "auto-submit") {
      setExam({ title: ex.title, questions: [], endsAt: Date.now() });
      setResult({ score: ex.score, total: ex.total, autoSubmitted: ex.autoSubmitted });
    }
  }

  async function refreshSelectedStatus() {
    if (!selected) return;
    try {
      const list = await api("exams");
      setExams(list);
      const updated = list.find((ex) => ex.id === selected.id);
      if (updated) {
        setSelected(updated);
        setFaceVerifyState({ status: updated.faceVerifyStatus || "", reason: updated.faceVerifyReason || "" });
        setMessage(updated.cameraExempt ? "Admin chhoot mil gayi ✓" : "Status refresh ho gaya");
      }
    } catch (e) {
      setMessage(e.message);
    }
  }

  useEffect(() => {
    if (!selected || exam) return;
    if (!cameraState.camera || !cameraState.faceDetector) {
      return;
    }
    let cancelled = false;
    const syncReady = async () => {
      try {
        await api("camera-ready", {
          examId: selected.id,
          cameraOn: true,
          faceDetectionReady: true,
        });
        if (!cancelled) setCameraCheckSynced(true);
      } catch {
        if (!cancelled) setCameraCheckSynced(false);
      }
    };
    syncReady();
    const id = setInterval(syncReady, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [selected, exam, cameraState.camera, cameraState.faceDetector]);

  async function shareScreen() {
    setPopupBusy(true);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 } });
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
    } finally {
      setPopupBusy(false);
    }
  }

  async function start() {
    ignoreEventsUntilRef.current = Date.now() + 2500;
    document.documentElement.requestFullscreen?.().catch(() => {});
    try {
      const data = await api("start", { examId: selected.id });
      const questions = await api("questions?examId=" + selected.id);
      setExam({ title: data.title, questions, endsAt: Date.now() + data.timeLeft * 1000 });
      setAnswers(data.answers);
      setResult(data.result);
      setTimeLeft(data.timeLeft);
      setViolationInfo({ count: data.violationCount || 0, limit: data.violationLimit || 0 });
      setWarning("");
      setCurrent(0);
      setMarked({});
      setMessage("");
    } catch (e) {
      setMessage(e.message);
    }
  }

  async function save(next) {
    setAnswers(next);
    try {
      await api("save", { examId: selected.id, answers: next });
      setMessage("Saved ✓");
    } catch {
      setMessage("Save nahi hua");
    }
  }

  function clearAnswer(id) {
    const next = { ...answers };
    delete next[id];
    save(next);
  }

  async function submit() {
    try {
      setResult(await api("submit", { examId: selected.id, answers }));
    } catch (e) {
      setMessage(e.message);
    }
  }

  useEffect(() => {
    if (!exam || result) return;
    const id = setInterval(
      () => setTimeLeft(Math.max(0, Math.ceil((exam.endsAt - Date.now()) / 1000))),
      500
    );
    return () => clearInterval(id);
  }, [exam, result]);

  useEffect(() => {
    if (exam && !result && timeLeft === 0) submit();
  }, [timeLeft]);

  useEffect(() => {
    if (!exam || result) return;
    const onTab = () => {
      if (document.hidden && shouldIgnoreEvent()) return;
      reportEvent(document.hidden ? "Tab chhoda" : "Wapas aaya");
    };
    const onFull = () => {
      if (!document.fullscreenElement && shouldIgnoreEvent()) return;
      reportEvent(document.fullscreenElement ? "Fullscreen on" : "Fullscreen band");
    };
    document.addEventListener("visibilitychange", onTab);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      document.removeEventListener("visibilitychange", onTab);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, [exam, result, selected]);

  useEffect(() => {
    if (!screen) return;
    screen.getVideoTracks()[0].onended = () => {
      setScreen(null);
      if (exam && !resultRef.current && !shouldIgnoreEvent()) {
        reportEvent("Screen share band");
      }
    };
  }, [screen, exam, result, selected]);

  useEffect(() => {
    if (!result) return;
    ignoreEventsUntilRef.current = Date.now() + 2000;
    screen?.getTracks().forEach((t) => t.stop());
    if (document.fullscreenElement) document.exitFullscreen();
  }, [result]);

  const msgClass = message.includes("✓") ? "msg success" : "msg error";

  if (!selected) {
    return (
      <section className="card narrow-card">
        <div className="section-head">
          <h1>Available Exams</h1>
          <button className="btn-secondary btn-sm" onClick={loadExams}>Refresh</button>
        </div>
        {message && <p className={msgClass}>{message}</p>}
        {exams.length === 0 ? (
          <p className="empty-text" style={{ marginTop: 12 }}>Abhi koi exam chalu nahi hai</p>
        ) : (
          <div className="list-stack">
            {exams.map((ex) => {
              const finished = ex.status === "submit ho gaya" || ex.status === "auto-submit";
              return (
                <div className="list-item" key={ex.id}>
                  <div className="list-item-main">
                    <div className="list-item-title">
                      {ex.title}
                      {ex.batchName && (
                        <span className="badge" style={{ marginLeft: 6 }}>{ex.batchName}</span>
                      )}
                    </div>
                    <div className="list-item-sub">
                      {ex.duration_minutes} min • {ex.questionCount} questions
                      {ex.bankCount > ex.questionCount ? ` (${ex.bankCount} mein se)` : ""}
                      {ex.violation_limit > 0 ? ` • Max ${ex.violation_limit} violations` : " • Limit band"}
                      {ex.score !== null && ` • Score: ${ex.score}/${ex.total}`}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <span className={statusClass(ex.status)}>{ex.status}</span>
                      {ex.parentConsentOk === false && (
                        <span className="badge error" style={{ marginLeft: 6 }}>
                          {ex.parentConsentStatus === "revoked" ? "Parent consent wapas" : "Parent consent baaki"}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    className={finished ? "btn-secondary btn-sm" : "btn-sm"}
                    onClick={() => chooseExam(ex)}
                  >
                    {finished
                      ? "Result dekho"
                      : ex.status === "chal raha hai"
                        ? "Jaari rakho"
                        : "Shuru karo"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  if (!exam) {
    const isResuming = selected.status === "chal raha hai";
    const consentOk = selected.parentConsentOk !== false;
    const cameraReady = cameraState.camera && cameraState.faceDetector && cameraCheckSynced;
    const needsFaceVerify = Boolean(selected.faceRegistered) && !selected.cameraExempt && !isResuming;
    const faceVerified =
      !needsFaceVerify ||
      faceVerifyState.status === "verified" ||
      faceVerifyState.status === "manual_approved";
    const canStart = Boolean(screen) && consentOk && (isResuming || selected.cameraExempt || (cameraReady && faceVerified));

    return (
      <div className="card narrow-card">
        <h1>{selected.title}</h1>
        <p>
          Duration: {selected.duration_minutes} min • Questions: {selected.questionCount}
          {selected.bankCount > selected.questionCount ? ` (${selected.bankCount} mein se random)` : ""}.{" "}
          {selected.violation_limit > 0
            ? `Violation limit: ${selected.violation_limit} (limit cross hone par auto-submit).`
            : "Violation limit band hai (violations phir bhi record honge)."}
        </p>
        <p>
          Har student ko questions aur options random order mein milenge. Exam shuru karne se pehle{" "}
          <strong>Parent consent</strong>, <strong>Entire Screen share</strong>, <strong>camera</strong> aur{" "}
          <strong>face check</strong> zaroori hai.
        </p>

        {!consentOk && (
          <p className="msg error" style={{ marginTop: 12 }}>
            {selected.parentConsentStatus === "revoked"
              ? "Parent consent wapas liya ja chuka hai. Exam abhi nahi khul sakta."
              : "Parent consent darj nahi hai. Exam shuru karne se pehle admin se parent consent jama karwayein."}
          </p>
        )}

        {selected.cameraExempt ? (
          <p className="msg success" style={{ marginTop: 12 }}>
            Admin ne aapko camera/face check se chhoot di hai. Wajah: {selected.cameraExemptReason}
          </p>
        ) : consentOk && needsFaceVerify && !faceVerified ? (
          <FaceVerify
            examId={selected.id}
            onPermission={setPopupBusy}
            onResult={(r) => {
              setFaceVerifyState({ status: r.status || (r.ok ? "verified" : "mismatch"), reason: r.reason || "" });
              if (r.ok) {
                setCameraState({ camera: true, faceDetector: true, faceOk: true, error: "" });
                api("camera-ready", { examId: selected.id, cameraOn: true, faceDetectionReady: true })
                  .then(() => setCameraCheckSynced(true))
                  .catch(() => {});
              }
            }}
          />
        ) : (
          <div style={{ marginTop: 14 }}>
            <Webcam
              onPermission={setPopupBusy}
              onReady={(st) => {
                setCameraState({
                  camera: Boolean(st.camera),
                  faceDetector: Boolean(st.faceDetector),
                  faceOk: Boolean(st.faceOk),
                  error: st.error || "",
                });
                if (!st.camera || !st.faceDetector) {
                  setCameraCheckSynced(false);
                }
              }}
            />
            {cameraState.error && (
              <p className="msg warn" style={{ marginTop: 8 }}>
                {cameraState.error}. Camera/face detection na chale to admin se wajah bata kar chhoot maang sakte hain.
              </p>
            )}
            {needsFaceVerify && faceVerified && (
              <p className="msg success" style={{ marginTop: 8 }}>
                Face verification clear ✓ ({faceVerifyState.status === "manual_approved" ? "Admin allow" : "Live match"})
              </p>
            )}
          </div>
        )}

        <div className="btn-group" style={{ marginTop: 16 }}>
          <button className={screen ? "btn-success" : "btn-secondary"} onClick={shareScreen}>
            {screen ? "Screen shared ✓" : "Screen share karo"}
          </button>
          <button onClick={start} disabled={!canStart}>
            {isResuming ? "Exam jaari rakho" : "Exam shuru karo"}
          </button>
          <button className="btn-secondary" onClick={refreshSelectedStatus}>Status refresh</button>
          <button className="btn-secondary" onClick={backToList}>Wapas</button>
        </div>
        {!isResuming && !selected.cameraExempt && !cameraReady && (
          <p className="subtle" style={{ marginTop: 8 }}>
            Exam start button tabhi khulega jab Screen share + Camera ON + Face detection ready ho (ya admin chhoot de).
          </p>
        )}
        {message && <p className={msgClass}>{message}</p>}
      </div>
    );
  }

  if (result) {
    return (
      <div className="card narrow-card text-center">
        <h1>
          {result.autoSubmitted
            ? `${exam.title} — Auto-submit ho gaya`
            : `${exam.title} — Submit ho gaya`}
        </h1>
        {result.autoSubmitted ? (
          <p className="msg warn">
            Violation limit cross hone par server ne aapke last saved answers se exam auto-submit kar diya.
          </p>
        ) : (
          <p>Aapke jawab save ho gaye hain.</p>
        )}
        <div className="score-box">
          <div className="subtle">Aapka Score</div>
          <div className="score-value">{result.score} / {result.total}</div>
        </div>
        <button className="btn-secondary" style={{ marginTop: 16 }} onClick={backToList}>
          Exams list par wapas
        </button>
      </div>
    );
  }

  const q = exam.questions[current];
  if (!q) {
    return (
      <div className="card narrow-card text-center">
        <p className="empty-text">Is exam mein abhi koi question nahi hai</p>
        <button className="btn-secondary" style={{ marginTop: 12 }} onClick={backToList}>Wapas</button>
      </div>
    );
  }

  const paletteClass = (item, i) => {
    const cls = ["palette-btn"];
    if (marked[item.id]) cls.push("review");
    else if (answers[item.id]) cls.push("answered");
    if (i === current) cls.push("active");
    return cls.join(" ");
  };

  return (
    <div>
      <div className="exam-topbar">
        <h1 className="exam-title">{exam.title}</h1>
        <div className="exam-status-row">
          {(violationInfo.limit > 0 || violationInfo.count > 0) && (
            <span className={violationInfo.count > 0 ? "badge error" : "badge"}>
              Violations: {violationInfo.count}{violationInfo.limit > 0 ? `/${violationInfo.limit}` : ""}
            </span>
          )}
          {screen ? (
            <span className="badge success">Screen ON ✓</span>
          ) : (
            <button className="btn-warn btn-sm" onClick={shareScreen}>Screen dobara share karo</button>
          )}
          <div className={"timer-pill" + (timeLeft !== null && timeLeft <= 60 ? " low" : "")}>
            Time: {formatTime(timeLeft)}
          </div>
        </div>
      </div>

      {warning && <p className="msg warn" style={{ marginBottom: 14 }}>{warning}</p>}

      <div className="exam-layout">
        <section className="card">
          <div className="question-meta">
            <span>Question {current + 1} / {exam.questions.length}</span>
            {marked[q.id] && <span className="badge warn">Marked for Review</span>}
          </div>
          <div className="question-text">{q.text}</div>

          <div className="options-list">
            {q.options.map((option) => (
              <label key={option} className="option-card">
                <input
                  type="radio"
                  name={"q" + q.id}
                  checked={answers[q.id] === option}
                  onChange={() => save({ ...answers, [q.id]: option })}
                />
                <span>{option}</span>
              </label>
            ))}
          </div>

          {message && <p className={msgClass}>{message}</p>}

          <div className="exam-actions">
            <button className="btn-secondary" onClick={() => setCurrent(current - 1)} disabled={current === 0}>
              Previous
            </button>
            <button className="btn-secondary" onClick={() => setCurrent(current + 1)} disabled={current === exam.questions.length - 1}>
              Next
            </button>
            <button className="btn-warn" onClick={() => setMarked({ ...marked, [q.id]: !marked[q.id] })}>
              {marked[q.id] ? "Review hatao" : "Mark for Review"}
            </button>
            <button className="btn-secondary" onClick={() => clearAnswer(q.id)} disabled={!answers[q.id]}>
              Clear Response
            </button>
          </div>

          <div className="submit-bar">
            <button className="btn-success" onClick={submit}>Submit Exam</button>
          </div>
        </section>

        <aside className="exam-side">
          <div className="card">
            <Webcam
              onEvent={reportEvent}
              onPermission={setPopupBusy}
              verifyExamId={selected?.id}
              onFaceAlert={(msg) => setWarning(msg)}
            />
          </div>

          <div className="card">
            <h3>Question Palette</h3>
            <div className="palette-grid">
              {exam.questions.map((item, i) => (
                <button
                  key={item.id}
                  className={paletteClass(item, i)}
                  onClick={() => setCurrent(i)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <div className="legend">
              <span className="legend-item"><i className="legend-dot answered" /> Jawab</span>
              <span className="legend-item"><i className="legend-dot review" /> Review</span>
              <span className="legend-item"><i className="legend-dot empty" /> Khali</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
