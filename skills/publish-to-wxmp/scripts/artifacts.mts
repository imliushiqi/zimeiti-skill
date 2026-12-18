import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type ImageSource = { src: string; baseDir: string };
type Article = { markdown: string; html: string };
type BuildTheme = { name: string; fingerprint: string };
type BuildRecord = {
  version: 1;
  notePath: string;
  sourceHash: string;
  state: "building" | "built" | "uploaded";
  images: ImageSource[];
  theme?: BuildTheme;
};

export function themeFingerprint(config: unknown): string {
  const canonical = (value: any): any => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    return value;
  };
  return hash(JSON.stringify(canonical(config)));
}

const hash = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

// A run is one direct child of output/. Resolve the parent first (including
// /var → /private/var on macOS); never create parents supplied by --out.
function createRunDirectory(outputRoot: string, out: string): string {
  const root = fs.realpathSync(outputRoot);
  const name = path.basename(path.resolve(out));
  try {
    if (name.toLowerCase() === "latest" || out.split(path.sep).includes("..") ||
        fs.realpathSync(path.dirname(path.resolve(out))) !== root) throw new Error("invalid run name");
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { mode: 0o700 }); // exclusive, including dangling symlinks
    return dir;
  } catch (error) {
    throw new Error(`--out 必须是 ${root} 下不存在的一级子目录，不能使用 latest：${out}`, { cause: error });
  }
}

function runFile(dir: string, name: string) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(`invalid build file: ${name}`);
  return file;
}

export function beginBuild(outputRoot: string, notePath: string, raw: string, out?: string) {
  fs.mkdirSync(outputRoot, { recursive: true });
  const dir = out
    ? createRunDirectory(outputRoot, out)
    : fs.realpathSync(fs.mkdtempSync(path.join(outputRoot, `${path.basename(notePath, ".md")}-`)));
  const record: BuildRecord = { version: 1, notePath: fs.realpathSync(notePath), sourceHash: hash(raw), state: "building", images: [] };
  saveRecord(dir, record);
  const latest = path.join(outputRoot, "latest");
  const link = `${latest}-${crypto.randomUUID()}`;
  fs.symlinkSync(dir, link);
  fs.renameSync(link, latest);
  return {
    dir,
    finish(article: Article, images: ImageSource[], theme: BuildTheme, metadata: unknown) {
      fs.writeFileSync(path.join(dir, "article.md"), article.markdown, { flag: "wx" });
      fs.writeFileSync(path.join(dir, "article.html"), article.html, { flag: "wx" });
      fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(metadata, null, 2), { flag: "wx" });
      saveRecord(dir, { ...record, images, theme, state: "built" });
    },
  };
}

// Replace only this run's own artifacts; never write through a pre-existing link.
function replaceFile(file: string, data: string) {
  const tmp = file + "." + crypto.randomUUID();
  fs.writeFileSync(tmp, data, { flag: "wx" });
  fs.renameSync(tmp, file);
}

function saveRecord(dir: string, record: BuildRecord) {
  replaceFile(path.join(dir, "build.json"), JSON.stringify(record, null, 2));
}

export function loadBuild(outputRoot: string, notePath: string, raw: string, resolveTheme: (name: string) => string, out?: string) {
  let dir: string;
  let record: BuildRecord;
  try {
    dir = fs.realpathSync(out ? path.resolve(out) : path.join(outputRoot, "latest"));
    if (path.dirname(dir) !== fs.realpathSync(outputRoot) || dir === path.dirname(dir))
      throw new Error("outside output");
    record = JSON.parse(fs.readFileSync(runFile(dir, "build.json"), "utf8"));
  } catch {
    throw new Error("no verifiable build: run build (and upload) first");
  }
  if (record.version !== 1) throw new Error("old build format: run build first");
  if (record.notePath !== fs.realpathSync(notePath)) throw new Error("build belongs to another note: run build for this note first");
  if (record.sourceHash !== hash(raw)) throw new Error("build is stale: note changed — run build (and upload) first");
  if (record.state !== "built" && record.state !== "uploaded") throw new Error("build did not complete: fix the error and run build first");
  if (!record.theme || typeof record.theme.name !== "string" || !record.theme.name || typeof record.theme.fingerprint !== "string")
    throw new Error("build has no verifiable theme: run build (and upload) first");
  let current: string;
  try { current = resolveTheme(record.theme.name); }
  catch (error) { throw new Error(`build theme cannot be loaded: ${(error as Error).message} — run build (and upload) first`); }
  if (current !== record.theme.fingerprint) throw new Error("build is stale: theme changed — run build (and upload) first");
  const htmlPath = runFile(dir, "article.html");
  const noteDir = fs.realpathSync(path.dirname(notePath));
  const images = record.images.map(({ src, baseDir }) => {
    const root = fs.realpathSync(baseDir);
    if (root !== noteDir && !(root === dir && /^diagrams\/[\w.-]+\.png$/.test(src)))
      throw new Error("invalid build image directory: run build first");
    return { src, baseDir: root };
  });
  return {
    htmlPath, images,
    async upload(rewrite: (article: Article, images: ImageSource[]) => Promise<Article>) {
      if (record.state === "uploaded") return;
      const markdownPath = runFile(dir, "article.md");
      const article = { markdown: fs.readFileSync(markdownPath, "utf8"), html: fs.readFileSync(htmlPath, "utf8") };
      const rewritten = await rewrite(article, images);
      replaceFile(markdownPath, rewritten.markdown);
      replaceFile(htmlPath, rewritten.html);
      const uploaded = { ...record, state: "uploaded" as const };
      saveRecord(dir, uploaded);
      record = uploaded;
      return markdownPath;
    },
    htmlForPush() {
      if (record.state !== "uploaded") throw new Error("images not uploaded: run upload first");
      return fs.readFileSync(htmlPath, "utf8");
    },
  };
}
