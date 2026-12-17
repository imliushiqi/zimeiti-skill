#!/usr/bin/env node
// Pack skills/<name>/ into a SkillHub upload zip.
//
//   node tools/skillhub-pack.mjs <skill-name> [--out <dir>]
//
// Prints { zip, sha256, sizeBytes, files } as JSON on stdout. The zip root holds
// manifest.json and SKILL.md directly (no wrapping folder). Excludes __pycache__,
// .DS_Store, tests/, node_modules/ and *.pyc so the uploaded package is exactly
// what a user installs.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAX_BYTES = 20_971_520;
const EXCLUDED_DIRS = new Set(["__pycache__", "tests", "node_modules", "test-results", ".bin"]);
const EXCLUDED_FILES = new Set([".DS_Store"]);

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".") continue;
    if (EXCLUDED_DIRS.has(entry.name) || EXCLUDED_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) {
      if (full.endsWith(".pyc")) continue;
      out.push(path.relative(base, full));
    }
  }
  return out.sort();
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" } },
  });
  const [name] = positionals;
  if (!name) {
    console.error("usage: node tools/skillhub-pack.mjs <skill-name> [--out <dir>]");
    process.exit(2);
  }
  const skillDir = path.join(ROOT, "skills", name);
  if (!fs.existsSync(path.join(skillDir, "SKILL.md"))) {
    console.error(`not a skill directory: ${skillDir}`);
    process.exit(2);
  }
  const manifestPath = path.join(skillDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    console.error(`missing manifest.json in ${skillDir}; see docs/skillhub-publishing.md`);
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const files = walk(skillDir);
  for (const required of ["manifest.json", "SKILL.md"]) {
    if (!files.includes(required)) {
      console.error(`package root missing ${required}`);
      process.exit(1);
    }
  }

  const outDir = values.out ?? "/tmp/skillhub";
  fs.mkdirSync(outDir, { recursive: true });
  const zip = path.join(outDir, `${manifest.code}-${manifest.version}.zip`);
  fs.rmSync(zip, { force: true });

  // Use the system zip: deterministic enough, preserves no symlink escapes, and is
  // available on every macOS/Linux dev host the repo supports.
  const staging = fs.mkdtempSync(path.join(outDir, ".stage-"));
  const stageSkill = path.join(staging, name);
  fs.mkdirSync(stageSkill);
  for (const rel of files) {
    const dest = path.join(stageSkill, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(skillDir, rel), dest);
  }
  const proc = spawnSync("zip", ["-q", "-9", "-r", zip, "."], { cwd: stageSkill, stdio: "inherit" });
  fs.rmSync(staging, { recursive: true, force: true });
  if (proc.status !== 0) {
    console.error("zip failed");
    process.exit(proc.status ?? 1);
  }

  const bytes = fs.readFileSync(zip);
  const sizeBytes = bytes.length;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sizeBytes > MAX_BYTES) {
    console.error(`zip is ${sizeBytes} bytes, over the SkillHub limit of ${MAX_BYTES}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ zip, sha256, sizeBytes, code: manifest.code, version: manifest.version, fileCount: files.length }, null, 2));
}

main();
