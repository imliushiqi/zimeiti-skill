#!/usr/bin/env node
/**
 * wxpush — push a markdown note to the Wechat Official Account draft box.
 * Contract: ../WXPUSH.md. Zero npm deps: engine is a prebuilt bundle at
 * ../engine/engine.mjs (see engine/ATTRIBUTION.md).
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { parseArgs } from "node:util";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import * as yaml from "./yaml.mts";
import { beginBuild, loadBuild, themeFingerprint } from "./artifacts.mts";

const HERE = import.meta.dirname;
  // make CJS deps (reading-time) able to require() node builtins under ESM
  const { createRequire } = await import("node:module");
  if (typeof (globalThis as any).require === "undefined") (globalThis as any).require = createRequire(import.meta.url);
  const ENGINE = path.join(HERE, "..", "engine", "engine.mjs");
if (!fs.existsSync(ENGINE)) die(`engine bundle missing: ${ENGINE} (run node engine/build.mjs)`);
const { initRenderer, renderMarkdown, postProcessHtml, inlineWechatStyles, themeMap } = await import(
  pathToFileURL(ENGINE).href
);

// User config, custom themes and runtime state live outside the skill installation.
const CONFIG_DIR = path.join(os.homedir(), ".config", "skills", "publish-to-wxmp");
const CONFIG = path.join(CONFIG_DIR, "config.json");
const THEMES_DIR = path.join(CONFIG_DIR, "themes");
const RUNTIME = envHome("WXMP_STATE_DIR") ?? path.join(os.homedir(), ".local", "state", "wxmp-publisher");
function envHome(k: string): string | undefined {
  const v = process.env[k]?.trim();
  if (!v) return undefined;
  return v.startsWith("~") ? path.join(os.homedir(), v.slice(1)) : v;
}
const RUNTIME_OUT = path.join(RUNTIME, "output");
const IMAGE_CACHE = path.join(RUNTIME, "image-cache.json");
const DRAFTS = path.join(RUNTIME, "drafts.json");

// Migrate runtime state only from the legacy skill-local `.bin/` layout.
const LEGACY_BIN = path.join(HERE, "..", ".bin");
function migrateLegacy(): void {
  if (!fs.existsSync(LEGACY_BIN)) return;
  fs.mkdirSync(RUNTIME, { recursive: true });
  for (const name of ["image-cache.json", "drafts.json", "output"]) {
    const src = path.join(LEGACY_BIN, name);
    if (fs.existsSync(src) && !fs.existsSync(path.join(RUNTIME, name)))
      fs.cpSync(src, path.join(RUNTIME, name), { recursive: true });
  }
}
migrateLegacy();

type Theme = {
  base?: Record<string, string>;
  block?: Record<string, Record<string, string>>;
  inline?: Record<string, Record<string, string>>;
  renderOptions?: { isMacCodeBlock?: boolean; isShowLineNumber?: boolean };
  pele?: Record<string, string>;
};
type CommentMode = "off" | "all" | "fans";
type Config = { api_base?: string; author?: string; theme?: string; comment?: CommentMode };

function parseCommentMode(value: unknown, source: string): CommentMode {
  if (value === "off" || value === "all" || value === "fans") return value;
  die(`invalid ${source}: expected off, all, or fans`);
}

function resolveComment(cli: string | undefined, meta: string | undefined, cfg: CommentMode | undefined): CommentMode {
  if (cli !== undefined) return parseCommentMode(cli, "--comment");
  if (meta !== undefined) return parseCommentMode(meta, "wechat.comment");
  if (cfg !== undefined) return parseCommentMode(cfg, `config comment in ${CONFIG}`);
  return "all";
}

function loadConfig(): Config {
  let cfg: Config;
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    die(`cannot load config ${CONFIG}: ${(error as Error).message}`);
  }
  if (cfg && typeof cfg === "object" && cfg.comment !== undefined)
    parseCommentMode(cfg.comment, `config comment in ${CONFIG}`);
  return cfg;
}
function env(k: string): string | undefined {
  return process.env[k]?.trim() || undefined;
}
function configuredApiBase(): string | undefined {
  const cfg = loadConfig();
  return (env("WXMP_API_BASE") || cfg.api_base)?.replace(/\/+$/, "");
}
function apiBase(): string {
  const base = configuredApiBase();
  if (!base) die(`no API base: set WXMP_API_BASE or api_base in ${CONFIG}`);
  return base;
}
function authHeaders(): Record<string, string> {
  const t = env("WXMP_API_TOKEN");
  return t ? { Authorization: `Bearer ${t}` } : {};
}
function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

// ---------- front-matter ----------
type WechatMeta = {
  title?: string; digest?: string; cover?: string; secondary_cover?: string; cover_sheet?: string; author?: string; source_url?: string; comment?: string;
};
function splitFrontMatter(raw: string): { meta: WechatMeta; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta: WechatMeta = {};
  const wm = m[1].match(/^wechat:\r?\n((?:[ \t]+.*\r?\n?)*)/m);
  if (wm) {
    for (const line of wm[1].split(/\r?\n/)) {
      const kv = line.trim().match(/^(\w[\w-]*):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase()) as keyof WechatMeta;
      (meta as any)[key] = kv[2].replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body: raw.slice(m[0].length) };
}

// ---------- themes ----------
function deepMerge<T>(base: T, over: unknown): T {
  if (over === null || over === undefined) return base;
  if (Array.isArray(base) || Array.isArray(over) || typeof base !== "object" || typeof over !== "object") {
    return over as T;
  }
  const out: any = { ...base };
  for (const [k, v] of Object.entries(over as object)) out[k] = k in out ? deepMerge((out as any)[k], v) : v;
  return out;
}

function builtinThemes(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(themeMap));
}

function listThemes(): { name: string; source: string }[] {
  const out = Object.keys(themeMap).map(name => ({ name, source: "builtin" }));
  if (fs.existsSync(THEMES_DIR)) {
    for (const f of fs.readdirSync(THEMES_DIR)) {
      if (f.endsWith(".yaml") || f.endsWith(".yml")) out.push({ name: f.replace(/\.ya?ml$/, ""), source: "custom" });
    }
  }
  return out;
}

const PELE_COLORS = new Set([
  "background", "foreground", "muted", "line", "border", "surface", "surface_alt",
  "accent", "critical", "foreground_on_light", "foreground_on_dark",
  ...Array.from({ length: 8 }, (_, index) => `series_${index + 1}`),
]);

function validatePele(value: unknown, file: string): asserts value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${file}: pele must be a color mapping`);
  for (const [key, color] of Object.entries(value)) {
    if (!PELE_COLORS.has(key)) throw new Error(`${file}: pele.${key}: unknown color field`);
    if (typeof color !== "string" || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color))
      throw new Error(`${file}: pele.${key}: expected a quoted opaque #RGB or #RRGGBB color`);
  }
}

function loadTheme(name: string): Theme {
  const builtins = builtinThemes();
  if (builtins[name]) return builtins[name] as Theme;
  const file = ["yaml", "yml"].map(e => path.join(THEMES_DIR, `${name}.${e}`)).find(fs.existsSync);
  if (!file) throw new Error(`theme not found: ${name} (see wxpush themes; custom themes: ${THEMES_DIR})`);
  let spec: { base_theme?: string } & Theme;
  try { spec = yaml.parse(fs.readFileSync(file, "utf8"), { implicitEmptyMapsAsNull: ["pele"] }) as typeof spec; }
  catch (error) { throw new Error(`${file}: ${(error as Error).message}`); }
  if (Object.hasOwn(spec, "pele")) validatePele(spec.pele, file);
  const base = spec.base_theme ? builtins[spec.base_theme] : undefined;
  if (spec.base_theme && !base) throw new Error(`unknown base_theme: ${spec.base_theme}`);
  const merged = base ? deepMerge(base, spec) : spec;
  return JSON.parse(JSON.stringify(merged));
}

function effectiveThemeFingerprint(theme: Theme): string {
  return themeFingerprint({
    base: theme.base ?? {}, block: theme.block ?? {}, inline: theme.inline ?? {},
    renderOptions: {
      isMacCodeBlock: theme.renderOptions?.isMacCodeBlock ?? true,
      isShowLineNumber: theme.renderOptions?.isShowLineNumber ?? false,
    },
    pele: theme.pele ?? {},
  });
}

// ---------- path safety ----------
// Files a note refers to in its content (body images, and anything the preview
// server may serve) must resolve to a regular file inside an authorized root. The
// check runs on the real path, so `..` segments, outside absolute paths and
// symlinks pointing outside the root are all refused. Covers are exempt: they are
// named explicitly for `push`, so they only have to exist (see coverFile).
class OutsideRootError extends Error {
  constructor(message: string) { super(message); this.name = "OutsideRootError"; }
}
function resolveInside(root: string, ref: string, label: string): string {
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, ref);
  // Reject traversal up front, but compare containment only after resolving
  // both paths: macOS may spell the same directory /var or /private/var.
  if (ref.split(path.sep).includes(".."))
    throw new OutsideRootError(`${label}: outside the note directory: ${path.resolve(root, ref)}`);
  let real: string;
  try { real = fs.realpathSync(target); }
  catch { throw new OutsideRootError(`${label} requires a file: ${path.resolve(root, ref)}`); }
  const realRel = path.relative(rootReal, real);
  if (realRel === "" || realRel.startsWith("..") || path.isAbsolute(realRel))
    throw new OutsideRootError(`${label}: outside the note directory: ${path.resolve(root, ref)}`);
  if (!fs.statSync(real).isFile()) throw new OutsideRootError(`${label}: not a regular file: ${path.resolve(root, ref)}`);
  return real;
}

function checked<T>(resolve: () => T): T {
  try { return resolve(); }
  catch (error) {
    if (error instanceof OutsideRootError) die(error.message);
    throw error;
  }
}

// A cover is an explicit choice for this push, not document content: it may live
// anywhere on disk (wxmp-cover writes to the system temp dir by default).
// Relative paths resolve against the publishing copy's directory.
function coverFile(noteDir: string, ref: string, label: string): string {
  const target = path.resolve(noteDir, ref);
  let real: string;
  try { real = fs.realpathSync(target); }
  catch { die(`${label} requires a file: ${target}`); }
  if (!fs.statSync(real).isFile()) die(`${label}: not a regular file: ${target}`);
  return real;
}

// ---------- preview paths ----------
// The browser asks for a URL path whatever the host separator is: forward slashes, no "." segments.
function previewPath(ref: string): string {
  return "/" + ref.split(/[\\/]/).filter(part => part !== ".").join("/");
}

// Opens the default browser. On Windows `start` is a cmd built-in, so cmd.exe is invoked
// directly with fixed arguments (the URL is built from the bound address, never user text).
function openBrowser(url: string) {
  const [opener, args]: [string, string[]] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? [process.env.ComSpec || "cmd.exe", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  spawnSync(opener, args, { stdio: "ignore" });
}

// ---------- images ----------
type Cache = Record<string, string>; // sha256(source bytes) -> cdn url
function loadCache(): Cache {
  try { return JSON.parse(fs.readFileSync(IMAGE_CACHE, "utf8")); } catch { return {}; }
}
function saveCache(c: Cache) {
  fs.mkdirSync(RUNTIME, { recursive: true });
  fs.writeFileSync(IMAGE_CACHE, JSON.stringify(c, null, 2));
}

async function fetchBytes(src: string, noteDir: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  if (/^https?:\/\//.test(src)) {
    const res = await fetch(src);
    if (!res.ok) die(`download failed ${res.status}: ${src}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { bytes: buf, mime: res.headers.get("content-type")?.split(";")[0] || "image/png", name: src.split("/").pop() || "img" };
  }
  if (src.startsWith("data:")) {
    const [h, b64] = src.split(",", 2);
    const mime = h.slice(5).split(";")[0] || "image/png";
    return { bytes: Buffer.from(b64, "base64"), mime, name: "img." + mime.split("/")[1] };
  }
  return readLocalImage(checked(() => resolveInside(noteDir, decodeURIComponent(src), "image")));
}

function readLocalImage(p: string) {
  const buf = fs.readFileSync(p);
  const mime = p.match(/\.(png|gif|jpe?g|webp|bmp)$/i)
    ? "image/" + (p.match(/jpe?g$/i) ? "jpeg" : p.split(".").pop()!.toLowerCase())
    : "image/png";
  return { bytes: buf, mime, name: path.basename(p) };
}

async function uploadImage(bytes: Buffer, mime: string, name: string): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(bytes)], { type: mime }), name);
  const res = await fetch(`${apiBase()}/publish/img`, {
    method: "PUT", headers: { ...authHeaders() }, body: form,
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok || !data.url) die(`image upload failed (${res.status}): ${data.error ?? "unknown"}`);
  return data.url;
}

// ---------- draft ----------
function draftCover(meta: WechatMeta, noteDir: string, fromFlags = false) {
  const { cover, secondary_cover, cover_sheet } = meta;
  // Flags and front-matter fields share the slot keys; the label names the one to fix.
  const label = (key: string) => (fromFlags ? "--" + key.replace(/_/g, "-") : "wechat." + key);
  const encode = (key: string, value?: string) => {
    if (!value) die(`${label(key)} requires a file`);
    const file = coverFile(noteDir, value, label(key));
    const { bytes, mime } = readLocalImage(file);
    if (bytes.length > 2 * 1024 * 1024) die(`cover > 2MB: ${file}`);
    return `data:${mime};base64,${bytes.toString("base64")}`;
  };
  if (cover_sheet !== undefined) {
    if (cover !== undefined || secondary_cover !== undefined)
      die(`${label("cover_sheet")} cannot be combined with ${label("cover")} or ${label("secondary_cover")}`);
    return { cover_sheet_base64: encode("cover_sheet", cover_sheet) };
  }
  if (secondary_cover !== undefined)
    return { covers: { lead: encode("cover", cover), secondary: encode("secondary_cover", secondary_cover) } };
  if (cover === undefined) die("请在会话中指定封面，或在发布副本填写 wechat.cover / wechat.cover_sheet");
  return { cover_base64: encode("cover", cover) };
}

async function ensureCommentCapability(): Promise<void> {
  const res = await fetch(`${apiBase()}/health`);
  const health = res.ok ? await res.json().catch(() => null) : null;
  const supported = res.ok && Array.isArray(health?.capabilities) && health.capabilities.includes("comment");
  if (!supported)
    die("deployed server does not advertise comment support: update wxmp-server (see WXPUSH.md#留言) or pass --comment off");
}

async function pushDraft(opts: { title: string; html: string; digest?: string; author?: string; cover: ReturnType<typeof draftCover>; sourceUrl?: string; comment: CommentMode; mediaId?: string }) {
  const update = Boolean(opts.mediaId);
  if (opts.comment !== "off") await ensureCommentCapability();
  const need_open_comment = opts.comment === "off" ? 0 : 1;
  const only_fans_can_comment = opts.comment === "fans" ? 1 : 0;
  const res = await fetch(`${apiBase()}${update ? "/publish/update" : "/publish"}`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(update ? { media_id: opts.mediaId } : {}),
      title: opts.title, content: opts.html, digest: opts.digest || "",
      author: opts.author || "", ...opts.cover,
      content_source_url: opts.sourceUrl || "",
      need_open_comment, only_fans_can_comment,
    }),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok || !data.media_id) {
    const reason = data.error ?? "unknown";
    const legacyServer = res.status === 400 && "cover_sheet_base64" in opts.cover &&
      (reason === "missing field: cover_base64" || reason === "missing or invalid cover_base64");
    const hint = legacyServer ? "; deployed server does not recognize sheet covers: update wxmp-server (see WXPUSH.md#封面)" : "";
    die(`draft ${update ? "update" : "create"} failed (${res.status}): ${reason}${hint}`);
  }
  return data.media_id as string;
}

// ---------- draft registry: note path -> media_id of its draft ----------
type Drafts = Record<string, string>;
function loadDrafts(): Drafts {
  try { return JSON.parse(fs.readFileSync(DRAFTS, "utf8")); } catch { return {}; }
}
function saveDrafts(d: Drafts) {
  fs.mkdirSync(RUNTIME, { recursive: true });
  fs.writeFileSync(DRAFTS, JSON.stringify(d, null, 2));
}

// ---------- preview ----------
function preview(run: ReturnType<typeof loadBuild>, port: number, noteDir: string, watch: boolean, open: boolean) {
  const { htmlPath } = run;
  const buildDir = path.dirname(htmlPath);
  const noteRoot = fs.realpathSync(noteDir);
  const allowed = new Map<string, string>();
  // Only the build's image references can authorize a path, never an HTTP request.
  for (const { src, baseDir } of run.images) {
    if (/^(?:[a-z]+:|\/)/i.test(src)) continue;
    try {
      const ref = decodeURIComponent(src.split(/[?#]/)[0]);
      if (path.isAbsolute(ref) || ref.split("/").includes("..") || !/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(ref)) continue;
      const root = fs.realpathSync(baseDir);
      if (root !== noteRoot && !(root === buildDir && /^diagrams\/[\w.-]+\.png$/.test(src))) continue;
      const file = resolveInside(root, ref, "preview");
      if (path.extname(file).toLowerCase() === path.extname(ref).toLowerCase())
        allowed.set(previewPath(ref), file);
    } catch { /* missing, malformed or out-of-scope images stay unavailable */ }
  }
  const clients = new Set<import("node:http").ServerResponse>();
  const server = http.createServer((req, res) => {
    if (watch && req.url === "/__reload") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.flushHeaders();
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    try {
      const p = decodeURIComponent(req.url!.split("?")[0]);
      const file = p === "/" || p === "/article.html" ? htmlPath : allowed.get(p);
      // Recheck on every request in case a file was replaced with a symlink.
      if (file && fs.realpathSync(file) === file && fs.statSync(file).isFile()) {
        const article = file === htmlPath;
        const mime = article ? "text/html; charset=utf-8" :
          "image/" + path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, "jpeg");
        res.writeHead(200, { "content-type": mime, "x-content-type-options": "nosniff", "cache-control": "no-store" });
        const stream = fs.createReadStream(file);
        stream.on("error", () => res.destroy());
        if (article && watch) {
          // Browser only: the actual article used by upload and push stays script-free.
          stream.pipe(res, { end: false });
          stream.on("end", () => res.end('<script>new EventSource("/__reload").onmessage = () => location.reload()</script>'));
        } else stream.pipe(res);
        return;
      }
    } catch { /* malformed URL or vanished file */ }
    res.writeHead(404);
    res.end("not found");
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("preview listener unavailable");
    const url = `http://${address.address}:${address.port}/`;
    console.log(`preview: ${url} (Ctrl-C to stop${watch ? ", watching for rebuilds" : ""})`);
    if (open) openBrowser(url);
  });
  if (watch) {
    let timer: NodeJS.Timeout | undefined;
    fs.watch(path.dirname(htmlPath), () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        console.log("change detected, reloading clients");
        for (const c of clients) c.write("data: reload\n\n");
      }, 200);
    });
  }
  process.on("SIGINT", () => { server.close(); process.exit(0); });
}

// ---------- commands ----------
function parsePush(args: string[]) {
  const string = { type: "string" } as const;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    title: string, digest: string, author: string, "source-url": string, comment: string, out: string,
    update: { type: "boolean" }, "media-id": string,
    cover: string, "secondary-cover": string, "cover-sheet": string,
  } });
  if (positionals.length !== 1) die("usage: wxpush push <note.md> [options]");
  const overrides = { cover: values.cover, secondary_cover: values["secondary-cover"], cover_sheet: values["cover-sheet"] };
  return { note: positionals[0], ...values, overrides: Object.values(overrides).some(v => v !== undefined) ? overrides : undefined };
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const push = cmd === "push" ? parsePush(args) : undefined;
  const note = push?.note ?? args.find((a: string) => !a.startsWith("--"));
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };

  if (cmd === "doctor") {
    let ok = true;
    const base = configuredApiBase();
    console.log(`engine: ${fs.existsSync(ENGINE) ? "ok" : "MISSING " + ENGINE}`); ok &&= fs.existsSync(ENGINE);
    try {
      const { checkDiagramAssets } = await import("../engine/diagrams.bundle.mjs");
      checkDiagramAssets();
      console.log("diagrams: ok (offline renderer, WASM and Chinese font)");
    } catch (error) { console.log(`diagrams: ${(error as Error).message}`); ok = false; }
    console.log(`api_base: ${base ?? `MISSING (set WXMP_API_BASE or api_base in ${CONFIG})`}`); ok &&= !!base;
    if (base) {
      try {
        const res = await fetch(`${base}/health`);
        console.log(`server health: ${res.ok ? "ok" : `HTTP ${res.status}`}`); ok &&= res.ok;
        if (res.ok) {
          const health = await res.json().catch(() => null);
          const capabilities = health?.capabilities;
          const sheet = Array.isArray(capabilities) && capabilities.includes("cover_sheet");
          const comment = Array.isArray(capabilities) && capabilities.includes("comment");
          console.log(`server cover_sheet: ${sheet ? "ok" : "not advertised (if sheet push is rejected, see WXPUSH.md#封面)"}`);
          console.log(`server comment: ${comment ? "ok" : "not advertised (if comment settings are needed, update wxmp-server)"}`);
        }
      } catch (e) { console.log(`server health: unreachable (${(e as Error).message})`); ok = false; }
    }
    console.log(`themes: ${listThemes().map(t => t.name + (t.source === "custom" ? "*" : "")).join(", ")}`);
    console.log(ok ? "doctor: PASS" : "doctor: FAIL");
    process.exit(ok ? 0 : 1);
  }

  if (cmd === "themes" || flag("list-themes") !== undefined && !note) {
    for (const t of listThemes()) console.log(`${t.name}\t${t.source}`);
    return;
  }

  if (!note) die(`usage: wxpush <doctor|themes|build|upload|push|preview> <note.md> [options]`);
  const notePath = path.resolve(note);
  if (!fs.existsSync(notePath)) die(`note not found: ${notePath}`);
  const noteDir = path.dirname(notePath);
  const raw = fs.readFileSync(notePath, "utf8");
  const { meta, body } = splitFrontMatter(raw);
  const cfg = loadConfig();

  if (cmd === "build") {
    const build = beginBuild(RUNTIME_OUT, notePath, raw, flag("out"));
    const theme = flag("theme") || cfg.theme || "default";
    const selectedTheme = loadTheme(theme);
    const buildTheme = { name: theme, fingerprint: effectiveThemeFingerprint(selectedTheme) };
    const renderer = initRenderer({
      theme: selectedTheme,
      fonts: `-apple-system,BlinkMacSystemFont,"Helvetica Neue","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif`,
      size: "15px",
      isUseIndent: false,
      isUseJustify: true,
      legend: "alt-title",
      countStatus: false,
      citeStatus: true,
      isMacCodeBlock: selectedTheme.renderOptions?.isMacCodeBlock ?? true,
      isShowLineNumber: selectedTheme.renderOptions?.isShowLineNumber ?? false,
    });
    const { compileDiagrams, imageSources } = await import("../engine/diagrams.bundle.mjs");
    const diagramNow = fs.statSync(notePath).mtimeMs;
    const compiled = await compileDiagrams(body, build.dir, diagramNow, selectedTheme.pele);
    const { html, readingTime } = renderMarkdown(compiled.markdown, renderer);
    // Preserve the container/references and save the same concrete inline CSS
    // for preview and push. WeChat strips stylesheets and mishandles custom
    // property declarations, so resolve var() before removing their definitions.
    const full = inlineWechatStyles(postProcessHtml(html, readingTime, renderer)
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ""));
    const images = imageSources(full, noteDir).map(image => compiled.images.includes(image.src) ? { ...image, baseDir: build.dir } : image);
    build.finish({ html: full, markdown: compiled.markdown }, images, buildTheme, { theme, meta, diagramNow });
    console.log(`built: ${path.join(build.dir, "article.html")} (theme: ${theme})`);
    return;
  }

  const run = loadBuild(RUNTIME_OUT, notePath, raw,
    name => effectiveThemeFingerprint(loadTheme(name)), push ? push.out : flag("out"));

  if (cmd === "upload") {
    const rewritten = await run.upload(async ({ markdown, html }, images) => {
      const cache = loadCache();
      const { rewriteImageReferences, replaceImage } = await import("../engine/diagrams.bundle.mjs");
      for (const { src, baseDir } of images) {
        const { bytes, mime, name } = await fetchBytes(src, baseDir);
        const hash = crypto.createHash("sha256").update(bytes).digest("hex");
        let url = cache[hash];
        if (!url) {
          url = await uploadImage(bytes, mime, name);
          cache[hash] = url; saveCache(cache);
          console.log(`uploaded: ${src} -> ${url}`);
        } else console.log(`cached:   ${src}`);
        markdown = rewriteImageReferences(markdown, src, url);
        html = replaceImage(html, src, url);
      }
      return { markdown, html };
    });
    console.log(rewritten ? `rewritten: ${rewritten}` : "already uploaded");
    return;
  }

  if (push) {
    const { update } = push;
    const manualMediaId = push["media-id"];
    const drafts = loadDrafts();
    const noteKey = notePath;
    if (update && !manualMediaId && !drafts[noteKey])
      die("--update but no media_id on record for this note: push first, or pass --media-id <id>");
    const html = run.htmlForPush();
    const title = push.title || meta.title || body.match(/^#\s+(.+)$/m)?.[1];
    if (!title) die("no title (front-matter wechat.title, --title, or an H1)");
    if (title.length > 64) die(`title ${title.length} chars > 64`);
    const digest = push.digest || meta.digest;
    if (digest && digest.length > 120) die(`digest ${digest.length} chars > 120`);
    const comment = resolveComment(push.comment, meta.comment, cfg.comment);

    const mediaId = await pushDraft({
      ...(update ? { mediaId: manualMediaId || drafts[noteKey] } : {}),
      title, html, digest,
      author: push.author || meta.author || cfg.author || "",
      cover: draftCover(push.overrides ?? meta, noteDir, push.overrides !== undefined), sourceUrl: push["source-url"] || meta.source_url,
      comment,
    });
    drafts[noteKey] = mediaId;
    saveDrafts(drafts);
    console.log(update
      ? `draft updated: media_id=${mediaId}`
      : `draft created: media_id=${mediaId}`);
    if (!update) console.log("to update this draft in place later: push --update");
    console.log("next: open the Wechat admin, check the draft, publish manually.");
    return;
  }

  if (cmd === "preview") {
    const port = Number(flag("port") || 8099);
    preview(run, port, noteDir, args.includes("--watch"), !args.includes("--no-open"));
    return;
  }

  die(`unknown command: ${cmd}`);
}

main().catch((e) => die(e.stack ?? String(e)));
