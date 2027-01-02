import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { captureSnapshot, detectVideo } from "./faceService";

const PRESENCE_INTERVAL_MS = 1500;
const VERIFY_INTERVAL_MS = 10_000;

export default function Webcam({ onEvent, onPermission, onReady, verifyExamId = null, onFaceAlert }) {
  const videoRef = useRef(null);
  const onEventRef = useRef(onEvent);
  const onPermissionRef = useRef(onPermission);
  const onReadyRef = useRef(onReady);
  const onFaceAlertRef = useRef(onFaceAlert);
  const verifyExamIdRef = useRef(verifyExamId);
  const [status, setStatus] = useState("Camera ki permission do...");
  const [face, setFace] = useState("");
  const [matchStatus, setMatchStatus] = useState("");

  useEffect(() => {
    onEventRef.current = onEvent;
    onPermissionRef.current = onPermission;
    onReadyRef.current = onReady;
    onFaceAlertRef.current = onFaceAlert;
    verifyExamIdRef.current = verifyExamId;
  });

  useEffect(() => {
    let stream, timer;
    let closed = false;
    let busy = false;
    let last = "ok";
    let current = "ok";
    let count = 0;
    let lastVerifyAt = 0;

    async function check() {
      const video = videoRef.current;
      if (closed || busy || !video || video.readyState < 2) return;
      busy = true;
      try {
        const result = await detectVideo(video);
        if (closed) return;
        const faces = result?.face || [];
        const total = faces.length;
        const state = total === 0 ? "Chehra nahi dikha" : total > 1 ? "Ek se zyada chehre" : "ok";
        setFace(state === "ok" ? "Chehra theek ✓" : state);
        onReadyRef.current?.({ camera: true, faceDetector: true, faceOk: state === "ok" });

        // 3 baar lagataar same ho tabhi presence event record karo
        count = state === current ? count + 1 : 1;
        current = state;
        if (count === 3 && state !== last) {
          last = state;
          onEventRef.current?.(state === "ok" ? "Chehra wapas theek" : state);
        }

        // Exam ke dauran har 10 second mein face identity match
        const activeExamId = verifyExamIdRef.current;
        const now = Date.now();
        if (
          activeExamId &&
          total === 1 &&
          faces[0].embedding?.length === 1024 &&
          now - lastVerifyAt >= VERIFY_INTERVAL_MS
        ) {
          lastVerifyAt = now;
          const frameDataUrl = captureSnapshot(video, 480, 0.65);
          try {
            const resp = await api("face/check", {
              examId: activeExamId,
              embedding: Array.from(faces[0].embedding),
            });
            if (closed) return;
            if (resp.skipped) {
              setMatchStatus("");
            } else if (resp.matched) {
              setMatchStatus("Chehra match ✓");
            } else if (resp.flagged) {
              setMatchStatus("Review flag saved");
              onFaceAlertRef.current?.(
                resp.message || "Chehra match nahi hua — admin review ke liye log save ho gaya (exam band nahi hoga)."
              );
              if (resp.needSnapshot && resp.snapshotToken) {
                api("face/snapshot", {
                  examId: activeExamId,
                  snapshotToken: resp.snapshotToken,
                  snapshot: frameDataUrl,
                }).catch(() => {});
              }
            } else {
              setMatchStatus(`Mismatch check (${resp.streak}/3)`);
            }
          } catch {
            // network issue par exam mat todo
          }
        }
      } catch {
        // ek frame fail ho to next tick try karo
      } finally {
        busy = false;
      }
    }

    async function start() {
      onReadyRef.current?.({ camera: false, faceDetector: false, faceOk: false });
      onPermissionRef.current?.(true);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
      } catch (error) {
        onPermissionRef.current?.(false);
        const errText = "Camera nahi chala: " + error.name;
        setStatus(errText);
        onReadyRef.current?.({ camera: false, faceDetector: false, faceOk: false, error: errText });
        onEventRef.current?.("Camera nahi chala");
        return;
      }
      onPermissionRef.current?.(false);
      if (closed) return stream.getTracks().forEach((t) => t.stop());

      videoRef.current.srcObject = stream;
      setStatus("Camera ON");
      setFace("Face model load ho raha hai...");
      onReadyRef.current?.({ camera: true, faceDetector: false, faceOk: false });
      stream.getVideoTracks()[0].onended = () => {
        clearInterval(timer);
        setFace("");
        setMatchStatus("");
        setStatus("Camera band ho gaya");
        onReadyRef.current?.({ camera: false, faceDetector: false, faceOk: false, error: "Camera band ho gaya" });
        onEventRef.current?.("Camera band ho gaya");
      };

      try {
        await detectVideo(videoRef.current);
        if (closed) return;
        setFace("Face detection ready ✓");
        onReadyRef.current?.({ camera: true, faceDetector: true, faceOk: false });
        check();
        timer = setInterval(check, PRESENCE_INTERVAL_MS);
      } catch {
        setFace("Face detection load nahi hua");
        onReadyRef.current?.({
          camera: true,
          faceDetector: false,
          faceOk: false,
          error: "Face detection load nahi hua",
        });
      }
    }
    start();

    return () => {
      closed = true;
      onPermissionRef.current?.(false);
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const camClass =
    status === "Camera ON" ? "badge success" : status.includes("permission") ? "badge warn" : "badge error";
  const faceClass = face.includes("✓") ? "badge success" : "badge warn";
  const matchClass = matchStatus.includes("✓") ? "badge success" : "badge warn";

  return (
    <div className="webcam-box">
      <video className="webcam-video" ref={videoRef} autoPlay playsInline muted />
      <div className="webcam-statuses">
        <span className={camClass}>{status}</span>
        {face && <span className={faceClass}>{face}</span>}
        {matchStatus && <span className={matchClass}>{matchStatus}</span>}
      </div>
    </div>
  );
}
