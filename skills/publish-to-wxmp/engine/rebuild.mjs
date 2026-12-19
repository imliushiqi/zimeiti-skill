// Optional, stand-alone verification of the two installed bundles. Never called by wxpush.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { patchEngine } from "./local-patches.mjs";

const engine = import.meta.dirname;
const read = (dir, name) => fs.readFileSync(path.join(dir, name));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function prepareText(tmp) {
  fs.writeFileSync(path.join(tmp, "dompurify-shim.mjs"),
  `// pass-through sanitizer shim: input is authored by the skill's own user (trusted).
export default { sanitize: html => html };\n`);
  fs.copyFileSync(path.join(engine, "geek-black.theme.mjs"), path.join(tmp, "geek-black.theme.mjs"));
  fs.copyFileSync(path.join(engine, "wechat-styles.mjs"), path.join(tmp, "wechat-styles.mjs"));
  fs.writeFileSync(path.join(tmp, "entry.mjs"),
  `export * from "md/packages/core/src/index.ts";
export { inlineWechatStyles } from "./wechat-styles.mjs";
import { themeMap, themeOptions } from "md/packages/shared/src/configs/theme.ts";
export { themeMap, themeOptions };
import { registerGeekBlack } from "./geek-black.theme.mjs";
registerGeekBlack(themeMap, themeOptions);
`);
  return ["--alias:@md/shared=node_modules/md/packages/shared/src/index.ts",
    "--alias:isomorphic-dompurify=./dompurify-shim.mjs", "--external:mermaid"];
}

function prepareGraphics(temporary) {
  // Pele 1.13 repeats sparse Venn colors. Only our nonempty theme palette
  // requests positional overrides; the unconfigured renderer stays unchanged.
  // This private render option cannot be supplied by Mermaid graph config.
  const peleFile = path.join(temporary, "node_modules/pele/dist/pele.js");
  let pele = fs.readFileSync(peleFile, "utf8");
  const patches = [
    ['function Zw(e,t){', 'function Zw(e,t,preserveSlots){'],
    ['let n=Kw[e];if(n===void 0)return;let r=[];',
      'let n=Kw[e];if(n===void 0)return;if(e==="venn"&&preserveSlots)n={...n,repeat:false};let r=[];'],
    ['function Nm(e,t){let n=Zw(e,Cm(t.themeVariables));',
      'function Nm(e,t,preserveSlots){let n=Zw(e,Cm(t.themeVariables),preserveSlots);'],
    ['Im(Nm(n,a),', 'Im(Nm(n,a,t.__wxmpPreserveSeriesSlots===true),'],
  ];
  for (const [expected, replacement] of patches) {
    if (pele.split(expected).length !== 2) throw new Error(`Pele Venn compatibility patch drift: ${expected}`);
    pele = pele.replace(expected, replacement);
  }
  fs.writeFileSync(peleFile, pele);
  fs.copyFileSync(path.join(engine, "diagrams.mjs"), path.join(temporary, "entry.mjs"));
  // UTF-8 instead of ASCII escapes fits SkillHub's 2 MiB ceiling without minifying the JS.
  return ["--charset=utf8", "--external:./diagram-assets/rasterize.mjs", "--external:./diagram-assets/assets.mjs"];
}

// The repository's graphics distribution also uses this recipe in its own locked workspace.
export function buildBundle(kind, tmp) {
  const text = kind === "text";
  const name = text ? "engine.mjs" : "diagrams.bundle.mjs";
  const options = text ? prepareText(tmp) : prepareGraphics(tmp);
  execFileSync(path.join(tmp, "node_modules/.bin/esbuild"), [
    "entry.mjs", "--bundle", "--platform=node", "--format=esm", ...options,
    "--metafile=meta.json", `--outfile=${name}`,
  ], { cwd: tmp });
  const raw = read(tmp, name).toString();
  // Keep directional controls in the encoded HTML entity table visible to reviewers.
  const source = text ? patchEngine(raw) : raw.replace(/\p{Bidi_Control}/gu,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  const bytes = Buffer.from(source);
  const inputs = {};
  for (const file of ["package.json", "package-lock.json"]) {
    inputs[`locks/${kind}/${file}`] = digest(read(tmp, file));
  }
  const sources = text ? ["geek-black.theme.mjs", "wechat-styles.mjs", "local-patches.mjs"] : ["diagrams.mjs"];
  for (const file of ["rebuild.mjs", ...sources]) inputs[file] = digest(read(engine, file));
  // Index only module sections still present after patches, not stripped imports or re-exports.
  const output = JSON.parse(read(tmp, "meta.json")).outputs[name];
  const modules = {};
  for (const [index, line] of source.split("\n").entries()) {
    if (!line.startsWith("// ")) continue;
    const file = line.slice(3);
    if (Object.hasOwn(output.inputs, file)) (modules[file] ??= []).push(index + 1);
  }
  const audit = { sha256: digest(bytes), inputs, modules };
  return { [name]: bytes, [name + ".sources.json"]: Buffer.from(JSON.stringify(audit, null, 2) + "\n") };
}

export function rebuild(kind) {
  if (kind !== "text" && kind !== "graphics") throw new Error("unknown bundle");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wxmp-rebuild-"));
  try {
    for (const file of ["package.json", "package-lock.json"]) {
      fs.copyFileSync(path.join(engine, "locks", kind, file), path.join(tmp, file));
    }
    execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund",
      "--registry=https://registry.npmjs.org/"], { cwd: tmp, stdio: "inherit" });
    return buildBundle(kind, tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error("rebuild.mjs takes no arguments");
  for (const kind of ["text", "graphics"]) {
    for (const [name, bytes] of Object.entries(rebuild(kind))) {
      if (!bytes.equals(read(engine, name))) throw new Error(`rebuild mismatch: ${name}`);
      console.log(`OK  ${digest(bytes)}  ${name}`);
    }
  }
}
