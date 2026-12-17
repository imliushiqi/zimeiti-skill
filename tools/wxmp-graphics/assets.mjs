// Resolve large binary assets (fonts, WASM) for a skill that may or may not ship them.
//
// Bundled mode (the open-source repo on GitHub): the file sits in the skill directory and
// is used directly — fully offline, nothing changes.
//
// Download-on-demand mode (SkillHub packages, where a single file must stay ≤ 2 MB): the
// skill ships without the big files and this module fetches a missing asset the first time
// it is actually needed, verifies it against a pinned SHA-256 and caches it under the
// system temp directory. Nothing is downloaded unless the caller asks for that specific file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function verify(bytes, entry, name) {
  if (bytes.length !== entry.bytes) throw new Error(`${name}: downloaded ${bytes.length} bytes, expected ${entry.bytes}`);
  const digest = sha256(bytes);
  if (digest !== entry.sha256) throw new Error(`${name}: sha256 ${digest} does not match the pinned ${entry.sha256}`);
}

async function fetchWithTimeout(url, timeoutMs = 60_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve a binary asset, downloading it only if it is neither bundled nor cached.
 *
 * @param {object}   opts
 * @param {string}   opts.name          file name inside the asset directory
 * @param {URL}      opts.bundledDir    URL of the directory that holds the file in bundled mode
 * @param {object}   opts.manifest      `{ [name]: { bytes, sha256, url, mirrors?: [] } }`
 * @param {string}   opts.cacheDir      where downloaded copies live (system temp by convention)
 * @param {(msg: string) => void} [opts.log]  progress sink (defaults to stderr)
 * @returns {Promise<URL>} `file://` URL of the resolved asset
 */
export async function resolveAsset({ name, bundledDir, manifest, cacheDir, log = m => console.error(m) }) {
  const entry = manifest[name];
  if (!entry) throw new Error(`${name}: not listed in the asset manifest`);
  const bundled = new URL(name, bundledDir);
  if (fs.existsSync(bundled)) return bundled; // bundled mode: fully offline

  const cached = path.join(cacheDir, `${entry.sha256.slice(0, 16)}-${name}`);
  if (fs.existsSync(cached)) {
    try {
      verify(fs.readFileSync(cached), entry, name);
      return pathToFileURL(cached);
    } catch {
      fs.rmSync(cached, { force: true }); // a truncated/corrupt temp copy is not an asset
    }
  }

  const urls = [entry.url, ...(entry.mirrors ?? [])].filter(Boolean);
  const mb = (entry.bytes / 1_048_576).toFixed(1);
  log(`首次运行需要下载 ${name}（${mb} MB），来源为固定版本的官方发布，下载后校验 SHA-256。`);
  let lastError;
  let verified;
  for (const url of urls) {
    try {
      const bytes = await fetchWithTimeout(url);  // 60 s per source; mirrors are tried in order
      verify(bytes, entry, name);
      verified = bytes;
      break;
    } catch (err) {
      // A failed download OR a failed checksum discards the bytes entirely: never let unverified
      // data survive into the next attempt or the cache.
      lastError = err;
      log(`  下载失败（${url}）：${err.message}`);
    }
  }
  if (!verified) {
    throw new Error(
      `无法获取 ${name}：${lastError?.message ?? 'no source configured'}\n` +
      `请检查网络后重试，或手动下载以下任一地址并放到 ${cached}：\n` +
      urls.map(u => `  ${u}`).join('\n') +
      `\n期望 SHA-256：${entry.sha256}`,
    );
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const partial = `${cached}.${process.pid}.part`;
  fs.writeFileSync(partial, verified);
  fs.renameSync(partial, cached); // atomic on POSIX: a concurrent reader never sees a half file
  log(`  已下载并校验通过 → ${cached}`);
  return pathToFileURL(cached);
}

function pathToFileURL(p) {
  return `file://${p.split(path.sep).map(encodeURIComponent).join('/').replace(/^\/?/, '/')}`;
}
