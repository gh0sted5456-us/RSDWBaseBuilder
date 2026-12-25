#!/usr/bin/env node
/**
 * Standalone packager for RSDW Companion Mod (RSDWBuilderBridge UE4SS + F6 App + Paks).
 * Produces:
 *   companion/dist/RSDW-Companion-Mod-v<version>.zip
 *   companion/dist/companion-manifest.json
 *
 * Usage:
 *   node companion/package-companion.mjs [--out <dir>] [--also-copy <dir>] [--tag <tag>]
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const AdmZip = require(path.join(repoRoot, "desktop", "node_modules", "adm-zip"));

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const bridgeDir = path.join(repoRoot, "desktop", "resources", "ue4ss-mod", "RSDWBuilderBridge");
const pakDir = path.join(repoRoot, "desktop", "resources", "bridge-pak");
const outDir = path.resolve(getArg("--out", path.join(__dirname, "dist")));
const alsoCopyDir = getArg("--also-copy", "") ? path.resolve(getArg("--also-copy", "")) : "";

const metaPath = path.join(bridgeDir, "bridge-meta.json");
if (!fs.existsSync(metaPath)) {
  throw new Error(`Missing bridge-meta.json at ${metaPath}`);
}
const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
const version = String(meta.version || "3.0.4").trim();
const tag = getArg("--tag", `companion-v${version}`);
const assetName = `RSDW-Companion-Mod-v${version}.zip`;

fs.mkdirSync(outDir, { recursive: true });

const zip = new AdmZip();

function addDirToZip(srcDir, zipPrefix) {
  if (!fs.existsSync(srcDir)) return;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const full = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === "scripts") continue;
      addDirToZip(full, `${zipPrefix}/${entry.name}`);
    } else if (entry.isFile()) {
      if (/\.(lib|exp|pdb|old\.\d+)$/i.test(entry.name)) continue;
      zip.addLocalFile(full, zipPrefix);
    }
  }
}

addDirToZip(bridgeDir, "RSDWBuilderBridge");

// Include cooked companion pak trio under RSDWBuilderBridge/paks (Settings Menu route)
// and also note standard route in README.txt
if (fs.existsSync(pakDir)) {
  for (const ext of [".pak", ".utoc", ".ucas"]) {
    const fp = path.join(pakDir, `RSDWBuilderBridge_P${ext}`);
    if (fs.existsSync(fp)) {
      zip.addLocalFile(fp, "RSDWBuilderBridge/paks");
    }
  }
}

const readmeTxt = [
  `RSDW Base Builder — Standalone Companion Mod v${version}`,
  "========================================================",
  "",
  "Install Instructions (Manual):",
  "1. Copy the 'RSDWBuilderBridge' folder into:",
  "     <RSDragonwilds>\\Binaries\\Win64\\ue4ss\\Mods\\   (Steam)",
  "     <RSDragonwilds>\\Binaries\\WinGDK\\ue4ss\\Mods\\  (Xbox Game Pass)",
  "2. Ensure 'RSDWBuilderBridge : 1' is listed in ue4ss\\Mods\\mods.txt.",
  "3. Pak Route:",
  "   - If you use Settings Menu (F6): keep RSDWBuilderBridge/paks/ as-is.",
  "   - Without Settings Menu: move RSDWBuilderBridge/paks/RSDWBuilderBridge_P.*",
  "     into <RSDragonwilds>\\Content\\Paks\\~mods\\.",
  "",
  "Automatic updates are supported inside RSDW Base Builder (Settings -> Updates & OS",
  "and Live Game) as well as the Windows Setup installer.",
].join("\r\n");

zip.addFile("RSDWBuilderBridge/README.txt", Buffer.from(readmeTxt, "utf8"));

const zipPath = path.join(outDir, assetName);
zip.writeZip(zipPath);

const zipBuf = fs.readFileSync(zipPath);
const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");
const dllPath = path.join(bridgeDir, "dlls", "main.dll");
const dllSha256 = fs.existsSync(dllPath)
  ? crypto.createHash("sha256").update(fs.readFileSync(dllPath)).digest("hex")
  : "";

const manifest = {
  schema: "RSDWCompanion.Manifest.v1",
  id: "RSDWBuilderBridge",
  name: meta.name || "RSDW Base Builder Companion Mod",
  version,
  tag,
  assetName,
  downloadUrl: `https://github.com/gh0sted5456-us/RSDWBaseBuilder/releases/download/${tag}/${assetName}`,
  sha256,
  dllSha256,
  size: zipBuf.length,
  minAppVersion: "1.0.0",
  settingsMenuCompatible: true,
  releasedAtUtc: new Date().toISOString(),
  notes: meta.description || "Zero-polling native C++ UE4SS bridge & local-first F6 Companion.",
};

const manifestPath = path.join(outDir, "companion-manifest.json");
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

if (alsoCopyDir) {
  fs.mkdirSync(alsoCopyDir, { recursive: true });
  fs.copyFileSync(zipPath, path.join(alsoCopyDir, assetName));
  fs.copyFileSync(manifestPath, path.join(alsoCopyDir, "companion-manifest.json"));
}

console.log(`Packaged ${assetName} (${zipBuf.length} bytes, sha256=${sha256.slice(0, 12)}...)`);
console.log(`Manifest: ${manifestPath}`);
