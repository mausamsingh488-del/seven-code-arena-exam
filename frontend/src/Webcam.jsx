import { useEffect, useRef, useState } from "react";

export default function Webcam() {
  const videoRef = useRef(null);
  const [status, setStatus] = useState("Camera ki permission do...");

  useEffect(() => {
    let stream;
    let closed = false;

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (closed) return stream.getTracks().forEach((t) => t.stop());
        videoRef.current.srcObject = stream;
        setStatus("Camera ON");
        stream.getVideoTracks()[0].onended = () => setStatus("Camera band ho gaya");
      } catch (error) {
        setStatus("Camera nahi chala: " + error.name);
      }
    }
    start();

    // component hatne par camera band karo
    return () => {
      closed = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div>
      <video ref={videoRef} autoPlay playsInline muted width="240" />
      <p>{status}</p>
    </div>
  );
}