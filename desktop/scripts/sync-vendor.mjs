import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "..");
const threeSrc = path.join(desktopDir, "node_modules", "three");
const vendorThree = path.join(repoRoot, "website", "vendor", "three");

if (!fs.existsSync(threeSrc)) {
  console.error("three package not found in desktop/node_modules/three. Run npm install first.");
  process.exit(1);
}

const filesToCopy = [
  "build/three.module.js",
  "build/three.core.js",
  "examples/jsm/loaders/GLTFLoader.js",
  "examples/jsm/loaders/RGBELoader.js",
  "examples/jsm/loaders/DRACOLoader.js",
  "examples/jsm/loaders/FBXLoader.js",
  "examples/jsm/loaders/OBJLoader.js",
  "examples/jsm/loaders/MTLLoader.js",
  "examples/jsm/loaders/STLLoader.js",
  "examples/jsm/loaders/PLYLoader.js",
  "examples/jsm/exporters/GLTFExporter.js",
  "examples/jsm/exporters/OBJExporter.js",
  "examples/jsm/exporters/STLExporter.js",
  "examples/jsm/exporters/PLYExporter.js",
  "examples/jsm/controls/OrbitControls.js",
  "examples/jsm/controls/TransformControls.js",
  "examples/jsm/helpers/ViewHelper.js",
  "examples/jsm/environments/RoomEnvironment.js",
  "examples/jsm/utils/SkeletonUtils.js",
  "examples/jsm/utils/BufferGeometryUtils.js",
  "examples/jsm/curves/NURBSCurve.js",
  "examples/jsm/curves/NURBSUtils.js",
  "examples/jsm/libs/fflate.module.js",
];

const dirsToCopy = [
  "examples/jsm/libs/draco",
];

function copyFileSafe(rel) {
  const src = path.join(threeSrc, rel);
  const dst = path.join(vendorThree, rel);
  if (!fs.existsSync(src)) {
    console.warn(`[sync-vendor] Missing optional file: ${rel}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function copyDirRecursive(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

for (const rel of filesToCopy) {
  copyFileSafe(rel);
}
for (const rel of dirsToCopy) {
  copyDirRecursive(path.join(threeSrc, rel), path.join(vendorThree, rel));
}

// Verify all relative imports inside copied jsm files are also present
const visited = new Set(filesToCopy.map((f) => path.normalize(path.join(threeSrc, f))));
const queue = [...visited];
const importRe = /(?:from|import)\s*["'](\.[^"']+\.js)["']/g;

while (queue.length) {
  const current = queue.shift();
  if (!fs.existsSync(current)) continue;
  const content = fs.readFileSync(current, "utf8");
  let match;
  while ((match = importRe.exec(content)) !== null) {
    const resolved = path.normalize(path.resolve(path.dirname(current), match[1]));
    if (!visited.has(resolved) && resolved.startsWith(threeSrc) && fs.existsSync(resolved)) {
      visited.add(resolved);
      queue.push(resolved);
      const rel = path.relative(threeSrc, resolved);
      copyFileSafe(rel);
    }
  }
}

console.log(`[sync-vendor] Synced ${visited.size} Three.js module files + Draco decoders to website/vendor/three`);
