import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "node_modules", "@vladmandic", "human", "models");
const dstDir = path.join(root, "public", "models");

const MODELS = [
  "blazeface",
  "facemesh",
  "iris",
  "faceres",
  "antispoof",
  "liveness",
];

if (!fs.existsSync(srcDir)) {
  console.error("Human models directory nahi mila:", srcDir);
  process.exit(1);
}

fs.mkdirSync(dstDir, { recursive: true });
for (const name of MODELS) {
  for (const ext of [".json", ".bin"]) {
    const file = name + ext;
    const src = path.join(srcDir, file);
    const dst = path.join(dstDir, file);
    if (!fs.existsSync(src)) {
      console.error("Missing Human model file:", src);
      process.exit(1);
    }
    fs.copyFileSync(src, dst);
  }
}
console.log(`Copied ${MODELS.length * 2} @vladmandic/human model files to public/models/`);
