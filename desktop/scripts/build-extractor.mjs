import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "..");
const modExtractorRoot = path.join(repoRoot, "tools", "ModExtractor");
const projectPath = path.join(modExtractorRoot, "RsdwModExtractor", "RsdwModExtractor.csproj");
const cue4parseDir = path.join(modExtractorRoot, "_cue4parse");
const outBinDir = path.join(desktopDir, "bin", "extractor");

function run(cmd, args, cwd = repoRoot) {
  console.log(`[build-extractor] > ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: false });
  if (res.status !== 0) {
    throw new Error(`${cmd} exited with code ${res.status}`);
  }
}

const CUE4PARSE_PINNED_SHA = "0c254e17ec2c99760787d84e60f20faaf3587f3e";
const cue4parsePatchPath = path.join(modExtractorRoot, "cue4parse-rsdw.patch");

// 1. Ensure pinned CUE4Parse source checkout + RSDW glass/LOD/texture patch for reproducible cross-OS builds
if (!process.env.CUE4PARSE_ROOT) {
  if (!fs.existsSync(path.join(cue4parseDir, "CUE4Parse", "CUE4Parse.csproj"))) {
    console.log(`[build-extractor] Fetching pinned CUE4Parse (${CUE4PARSE_PINNED_SHA.slice(0, 10)})...`);
    fs.mkdirSync(cue4parseDir, { recursive: true });
    run("git", ["init"], cue4parseDir);
    run("git", ["remote", "add", "origin", "https://github.com/FabianFG/CUE4Parse.git"], cue4parseDir);
    run("git", ["fetch", "--depth", "1", "origin", CUE4PARSE_PINNED_SHA], cue4parseDir);
    run("git", ["checkout", "--detach", "FETCH_HEAD"], cue4parseDir);
  }
  if (fs.existsSync(cue4parsePatchPath)) {
    const check = spawnSync("git", ["apply", "--check", "--ignore-space-change", cue4parsePatchPath], {
      cwd: cue4parseDir,
      stdio: "pipe",
      shell: false,
    });
    if (check.status === 0) {
      console.log("[build-extractor] Applying tools/ModExtractor/cue4parse-rsdw.patch...");
      run("git", ["apply", "--ignore-space-change", cue4parsePatchPath], cue4parseDir);
    } else {
      console.log("[build-extractor] CUE4Parse patch already applied.");
    }
  }
}

// 2. Publish RsdwModExtractor for current OS/arch (or --rid <rid>) into desktop/bin/extractor
const selfContained = process.argv.includes("--self-contained");
const ridFlagIdx = process.argv.indexOf("--rid");
const defaultRid =
  process.platform === "darwin"
    ? process.arch === "arm64"
      ? "osx-arm64"
      : "osx-x64"
    : process.platform === "linux"
      ? process.arch === "arm64"
        ? "linux-arm64"
        : "linux-x64"
      : "win-x64";
const rid = ridFlagIdx >= 0 && process.argv[ridFlagIdx + 1] ? process.argv[ridFlagIdx + 1] : defaultRid;
fs.mkdirSync(outBinDir, { recursive: true });
const publishArgs = [
  "publish",
  projectPath,
  "-c",
  "Release",
  "-r",
  rid,
  "--self-contained",
  selfContained ? "true" : "false",
  "-o",
  outBinDir,
];
if (process.env.CUE4PARSE_ROOT) {
  publishArgs.push(`/p:Cue4ParseRoot=${process.env.CUE4PARSE_ROOT}`);
}
run("dotnet", publishArgs, modExtractorRoot);

console.log(`[build-extractor] Built RsdwModExtractor into ${outBinDir}`);
