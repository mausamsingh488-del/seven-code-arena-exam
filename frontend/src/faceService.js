let humanPromise = null;

export async function getHuman() {
  if (!humanPromise) {
    humanPromise = (async () => {
      const mod = await import("@vladmandic/human");
      const HumanCtor = mod.Human || mod.default;
      const human = new HumanCtor({
        modelBasePath: "/models",
        debug: false,
        filter: { enabled: true, equalization: false },
        face: {
          enabled: true,
          detector: { enabled: true, rotation: true, maxDetected: 5, return: false },
          mesh: { enabled: true },
          iris: { enabled: true },
          description: { enabled: true },
          emotion: { enabled: false },
          antispoof: { enabled: true },
          liveness: { enabled: true },
        },
        body: { enabled: false },
        hand: { enabled: false },
        object: { enabled: false },
        segmentation: { enabled: false },
        gesture: { enabled: true },
      });
      await human.load();
      await human.warmup();
      return human;
    })().catch((err) => {
      humanPromise = null;
      throw err;
    });
  }
  return humanPromise;
}

export async function detectVideo(video) {
  const human = await getHuman();
  return human.detect(video);
}

const radToDeg = (r) => ((Number(r) || 0) * 180) / Math.PI;

export function getHeadAnglesDeg(face) {
  const angle = face?.rotation?.angle || {};
  return {
    yaw: radToDeg(angle.yaw),
    pitch: radToDeg(angle.pitch),
    roll: radToDeg(angle.roll),
  };
}

export function isPoseStraight(face) {
  const { yaw, pitch, roll } = getHeadAnglesDeg(face);
  return Math.abs(yaw) <= 18 && Math.abs(pitch) <= 18 && Math.abs(roll) <= 18;
}

export function hasBlinkGesture(result) {
  const gestures = Array.isArray(result?.gesture) ? result.gesture : [];
  return gestures.some((g) => String(g?.gesture || "").startsWith("blink "));
}

export function getAverageBrightness(video) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 48;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, 64, 48);
    const data = ctx.getImageData(0, 0, 64, 48).data;
    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      total += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return total / (64 * 48);
  } catch {
    return 128;
  }
}

export function captureSnapshot(video, maxWidth = 480, quality = 0.65) {
  const vw = video?.videoWidth || 640;
  const vh = video?.videoHeight || 480;
  const scale = Math.min(1, maxWidth / vw);
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", quality);
}

export function checkSampleQuality(result, video) {
  const faces = result?.face || [];
  if (faces.length === 0) return { ok: false, reason: "Chehra nahi dikha" };
  if (faces.length > 1) return { ok: false, reason: "Ek se zyada chehre dikh rahe hain" };
  const face = faces[0];
  if (!face.embedding || face.embedding.length !== 1024) {
    return { ok: false, reason: "Face data clear nahi mila" };
  }
  const boxW = face.box?.[2] || 0;
  const vw = video?.videoWidth || 640;
  if (boxW < vw * 0.15) return { ok: false, reason: "Camera ke thoda kareeb aao" };
  const brightness = getAverageBrightness(video);
  if (brightness < 35) return { ok: false, reason: "Roshni bahut kam hai" };
  if (!isPoseStraight(face)) return { ok: false, reason: "Seedha camera ki taraf dekho" };
  return {
    ok: true,
    face,
    embedding: Array.from(face.embedding),
    brightness: Math.round(brightness),
    real: Number(face.real ?? 1),
    live: Number(face.live ?? 1),
  };
}
