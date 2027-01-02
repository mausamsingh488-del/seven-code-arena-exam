import { useEffect, useRef, useState } from "react";
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";

export default function Webcam({ onEvent, onPermission, onReady }) {
  const videoRef = useRef(null);
  const onEventRef = useRef(onEvent);
  const onPermissionRef = useRef(onPermission);
  const onReadyRef = useRef(onReady);
  const [status, setStatus] = useState("Camera ki permission do...");
  const [face, setFace] = useState("");

  useEffect(() => {
    onEventRef.current = onEvent;
    onPermissionRef.current = onPermission;
    onReadyRef.current = onReady;
  });

  useEffect(() => {
    let stream, detector, timer;
    let closed = false;
    let last = "ok";
    let current = "ok";
    let count = 0;

    function check() {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !detector) return;

      let total;
      try {
        total = detector.detectForVideo(video, performance.now()).detections.length;
      } catch {
        return;
      }
      const state = total === 0 ? "Chehra nahi dikha" : total > 1 ? "Ek se zyada chehre" : "ok";
      setFace(state === "ok" ? "Chehra theek ✓" : state);
      onReadyRef.current?.({ camera: true, faceDetector: true, faceOk: state === "ok" });

      // 3 baar lagataar same ho tabhi record karo
      count = state === current ? count + 1 : 1;
      current = state;
      if (count === 3 && state !== last) {
        last = state;
        onEventRef.current?.(state === "ok" ? "Chehra wapas theek" : state);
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
      setFace("Face detection load ho raha hai...");
      onReadyRef.current?.({ camera: true, faceDetector: false, faceOk: false });
      stream.getVideoTracks()[0].onended = () => {
        clearInterval(timer);
        setFace("");
        setStatus("Camera band ho gaya");
        onReadyRef.current?.({ camera: false, faceDetector: false, faceOk: false, error: "Camera band ho gaya" });
        onEventRef.current?.("Camera band ho gaya");
      };

      try {
        const files = await FilesetResolver.forVisionTasks(WASM);
        detector = await FaceDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: MODEL },
          runningMode: "VIDEO",
        });
        if (closed) return detector.close();
        setFace("Face detection ready ✓");
        onReadyRef.current?.({ camera: true, faceDetector: true, faceOk: false });
        check();
        timer = setInterval(check, 1000);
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
      detector?.close();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const camClass =
    status === "Camera ON" ? "badge success" : status.includes("permission") ? "badge warn" : "badge error";
  const faceClass = face.includes("✓") ? "badge success" : "badge warn";

  return (
    <div className="webcam-box">
      <video className="webcam-video" ref={videoRef} autoPlay playsInline muted />
      <div className="webcam-statuses">
        <span className={camClass}>{status}</span>
        {face && <span className={faceClass}>{face}</span>}
      </div>
    </div>
  );
}
