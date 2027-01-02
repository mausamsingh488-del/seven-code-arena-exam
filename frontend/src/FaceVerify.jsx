import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import {
  captureSnapshot,
  detectVideo,
  getHeadAnglesDeg,
  hasBlinkGesture,
  isPoseStraight,
} from "./faceService";

const STEP_LABELS = {
  blink: "Ek baar aankh jhapkao (blink karo)",
  turn_left: "Sir thoda baayein (left) ghumao",
  turn_right: "Sir thoda daayein (right) ghumao",
};

export default function FaceVerify({ examId, onPermission, onResult }) {
  const videoRef = useRef(null);
  const onPermissionRef = useRef(onPermission);
  const onResultRef = useRef(onResult);
  const [phase, setPhase] = useState("idle"); // idle | loading | challenge | straight | verifying | done | fail
  const [hint, setHint] = useState("Start button dabakar live face check aur liveness poora karo.");
  const [steps, setSteps] = useState([]);
  const [stepIdx, setStepIdx] = useState(0);
  const [error, setError] = useState("");
  const runningRef = useRef(false);
  const streamRef = useRef(null);

  useEffect(() => {
    onPermissionRef.current = onPermission;
    onResultRef.current = onResult;
  });

  useEffect(() => {
    return () => {
      runningRef.current = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function startVerification() {
    setError("");
    setPhase("loading");
    setHint("Camera aur face model load ho raha hai...");
    runningRef.current = true;

    let stream;
    onPermissionRef.current?.(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true });
    } catch (e) {
      onPermissionRef.current?.(false);
      setPhase("fail");
      setError("Camera nahi chala: " + e.name);
      return;
    }
    onPermissionRef.current?.(false);
    streamRef.current = stream;
    if (videoRef.current) videoRef.current.srcObject = stream;

    let challenge;
    try {
      challenge = await api("face/challenge", { examId });
      setSteps(challenge.steps || ["blink", "turn_left"]);
      setStepIdx(0);
      await detectVideo(videoRef.current);
    } catch (e) {
      setPhase("fail");
      setError(e.message || "Challenge start nahi hua");
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const challengeSteps = challenge.steps || ["blink", "turn_left"];
    const liveness = { blink: false, headTurn: false };
    let idx = 0;
    let sawOpenEye = false;
    let sawBlink = false;
    const deadline = Date.now() + 25_000;

    setPhase("challenge");
    setHint(`Step 1/${challengeSteps.length}: ${STEP_LABELS[challengeSteps[0]]}`);

    while (runningRef.current && Date.now() < deadline) {
      const video = videoRef.current;
      if (!video || video.readyState < 2) {
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }

      let result;
      try {
        result = await detectVideo(video);
      } catch {
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }

      const faces = result?.face || [];
      if (faces.length !== 1) {
        setHint(faces.length === 0 ? "Chehra camera ke saamne rakho" : "Sirf ek chehra hona chahiye");
        await new Promise((r) => setTimeout(r, 180));
        continue;
      }

      const face = faces[0];
      const currentStep = challengeSteps[idx];
      if (currentStep) {
        const { yaw } = getHeadAnglesDeg(face);
        const blinking = hasBlinkGesture(result);
        if (currentStep === "blink") {
          if (!blinking) sawOpenEye = true;
          if (sawOpenEye && blinking) sawBlink = true;
          if (sawBlink && !blinking) {
            liveness.blink = true;
            idx += 1;
            setStepIdx(idx);
          }
        } else if (currentStep === "turn_left" || currentStep === "turn_right") {
          const turned = Math.abs(yaw) >= 14;
          if (turned) {
            liveness.headTurn = true;
            idx += 1;
            setStepIdx(idx);
          }
        }
        if (idx < challengeSteps.length) {
          setHint(`Step ${idx + 1}/${challengeSteps.length}: ${STEP_LABELS[challengeSteps[idx]]}`);
        } else {
          setPhase("straight");
          setHint("Bahut badhiya! Ab seedha camera ki taraf dekho...");
        }
        await new Promise((r) => setTimeout(r, 140));
        continue;
      }

      // Final straight frame capture
      if (isPoseStraight(face) && face.embedding?.length === 1024) {
        setPhase("verifying");
        setHint("Server par face match ho raha hai...");
        const snapshot = captureSnapshot(video, 480, 0.65);
        try {
          const res = await api("face/verify-start", {
            examId,
            challengeId: challenge.challengeId,
            embedding: Array.from(face.embedding),
            liveness,
            snapshot,
          });
          stream.getTracks().forEach((t) => t.stop());
          runningRef.current = false;
          if (res.ok) {
            setPhase("done");
            setHint("Face verify ho gaya ✓");
            onResultRef.current?.({ ok: true, status: "verified" });
          } else {
            setPhase("fail");
            setError(res.reason || "Face match nahi hua (admin review ke liye bheja gaya)");
            onResultRef.current?.({ ok: false, status: res.status, reason: res.reason });
          }
        } catch (e) {
          stream.getTracks().forEach((t) => t.stop());
          runningRef.current = false;
          setPhase("fail");
          setError(e.message);
        }
        return;
      }

      await new Promise((r) => setTimeout(r, 150));
    }

    // Timeout hua -> server ko fail/liveness record bhejo (admin review, auto-fail nahi)
    if (runningRef.current) {
      const snapshot = videoRef.current ? captureSnapshot(videoRef.current, 480, 0.65) : "";
      stream.getTracks().forEach((t) => t.stop());
      runningRef.current = false;
      try {
        const res = await api("face/verify-start", {
          examId,
          challengeId: challenge.challengeId,
          liveness,
          snapshot,
        });
        setPhase("fail");
        setError(res.reason || "Liveness time khatam ho gaya. Dobara koshish karo.");
        onResultRef.current?.({ ok: false, status: "mismatch", reason: res.reason });
      } catch (e) {
        setPhase("fail");
        setError(e.message);
      }
    }
  }

  return (
    <div className="card" style={{ marginTop: 12, padding: 14 }}>
      <h3>Live Face Verification &amp; Liveness Check</h3>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="webcam-video"
        style={{ maxWidth: 320, display: phase === "idle" ? "none" : "block", marginBottom: 8 }}
      />
      <p className="subtle">{hint}</p>
      {steps.length > 0 && phase === "challenge" && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
          {steps.map((s, i) => (
            <span key={s + i} className={i < stepIdx ? "badge success" : i === stepIdx ? "badge warn" : "badge"}>
              {i < stepIdx ? "✓ " : ""}{s === "blink" ? "Blink" : s === "turn_left" ? "Left turn" : "Right turn"}
            </span>
          ))}
        </div>
      )}
      {error && (
        <p className="msg warn" style={{ marginTop: 8 }}>
          {error} (Exam auto-fail nahi hua hai — aap dobara try kar sakte hain ya admin allow ka intezaar karein.)
        </p>
      )}
      <div className="btn-group" style={{ marginTop: 10 }}>
        <button
          onClick={startVerification}
          disabled={phase === "loading" || phase === "challenge" || phase === "straight" || phase === "verifying"}
        >
          {phase === "fail" ? "Dobara verify karo" : phase === "done" ? "Verified ✓" : "Face verify shuru karo"}
        </button>
      </div>
    </div>
  );
}
