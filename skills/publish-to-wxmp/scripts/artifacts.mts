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

export function beginBuild(outputRoot: string, notePath: string, raw: string, out?: string) {
  fs.mkdirSync(outputRoot, { recursive: true });
  let requested = out ? path.resolve(out) : fs.mkdtempSync(path.join(outputRoot, `${path.basename(notePath, ".md")}-`));
  // `--out` naming the `latest` pointer rebuilds the run it points to.
  if (out && isFile(requested)) requested = pointedRun(requested);
  fs.mkdirSync(requested, { recursive: true });
  const dir = fs.realpathSync(requested);
  const article = path.join(dir, "article.md");
  if (fs.existsSync(article) && fs.realpathSync(article) === fs.realpathSync(notePath)) throw new Error("output would overwrite the source note: choose a separate --out directory");
  const record: BuildRecord = { version: 1, notePath: fs.realpathSync(notePath), sourceHash: hash(raw), state: "building", images: [] };
  saveRecord(dir, record);
  // `latest` is a plain file naming the run: the same layout on every OS, no symlink privilege.
  const latest = path.join(outputRoot, "latest");
  const pointer = `${latest}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(pointer, dir + "\n");
  fs.renameSync(pointer, latest);
  return {
    dir,
    finish(article: Article, images: ImageSource[], theme: BuildTheme, metadata: unknown) {
      writeArticle(dir, article);
      fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(metadata, null, 2));
      saveRecord(dir, { ...record, images, theme, state: "built" });
    },
  };
}

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// A symlink left by an older build resolves through statSync; any other file must be a run pointer.
function pointedRun(file: string): string {
  const target = fs.readFileSync(file, "utf8").trim();
  let isDirectory = false;
  try { isDirectory = fs.statSync(target).isDirectory(); } catch { /* reported below */ }
  if (!isDirectory) throw new Error(`${file} is a file, not a run pointer; --out must name a build directory`);
  return target;
}

function writeArticle(dir: string, { markdown, html }: Article) {
  fs.writeFileSync(path.join(dir, "article.md"), markdown);
  fs.writeFileSync(path.join(dir, "article.html"), html);
}

function saveRecord(dir: string, record: BuildRecord) {
  const target = path.join(dir, "build.json");
  fs.writeFileSync(target + ".tmp", JSON.stringify(record, null, 2));
  fs.renameSync(target + ".tmp", target);
}

export function loadBuild(outputRoot: string, notePath: string, raw: string, resolveTheme: (name: string) => string, out?: string) {
  let dir: string;
  let record: BuildRecord;
  try {
    dir = out ? path.resolve(out) : path.join(outputRoot, "latest");
    if (isFile(dir)) dir = pointedRun(dir);
    dir = fs.realpathSync(dir);
    record = JSON.parse(fs.readFileSync(path.join(dir, "build.json"), "utf8"));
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
  const htmlPath = path.join(dir, "article.html");
  return {
    htmlPath,
    images: record.images,
    async upload(rewrite: (article: Article, images: ImageSource[]) => Promise<Article>) {
      if (record.state === "uploaded") return;
      const markdownPath = path.join(dir, "article.md");
      const article = { markdown: fs.readFileSync(markdownPath, "utf8"), html: fs.readFileSync(htmlPath, "utf8") };
      writeArticle(dir, await rewrite(article, record.images));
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
