import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "..");
const outDir = path.join(desktopDir, "resources", "usmap");

fs.mkdirSync(outDir, { recursive: true });

const indexPath = path.join(repoRoot, "website", "basebuilder-index.json");
const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
const version = index.version || "1.1.0.1";

const apiUrl = `https://api.github.com/repos/RSDWArchive/RSDWArchive/contents/${encodeURIComponent(version)}/usmap`;
const res = await fetch(apiUrl, { headers: { "User-Agent": "RSDWBaseBuilder-Build" } });
if (!res.ok) {
  console.warn(`[fetch-usmap] Could not fetch usmap listing for ${version} (${res.status}); continuing without bundled usmap.`);
  process.exit(0);
}
const entries = await res.json();
const entry = Array.isArray(entries) ? entries.find((e) => e.name?.toLowerCase().endsWith(".usmap")) : null;
if (!entry?.download_url) {
  console.warn(`[fetch-usmap] No .usmap file found for ${version}.`);
  process.exit(0);
}

const dst = path.join(outDir, entry.name);
if (fs.existsSync(dst)) {
  console.log(`[fetch-usmap] Already cached: ${entry.name}`);
  process.exit(0);
}

const fileRes = await fetch(entry.download_url);
if (!fileRes.ok) {
  console.warn(`[fetch-usmap] Failed downloading ${entry.name} (${fileRes.status}).`);
  process.exit(0);
}
const buf = Buffer.from(await fileRes.arrayBuffer());
fs.writeFileSync(dst, buf);
console.log(`[fetch-usmap] Downloaded ${entry.name} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
