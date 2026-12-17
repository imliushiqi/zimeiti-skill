import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const configDir = path.join(os.homedir(), '.config', 'skills', 'wxmp-cover');
const configFile = path.join(configDir, 'config.json');
const aliases = new Map(Object.entries({拼接: 'sheet', 头条: 'lead', 次条: 'secondary', 两张: 'both', 单图: 'single'}));

function requireObject(value, field, allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field}: expected a JSON object`);
  if (allowedKeys) for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`${field}: unknown field ${key} (allowed: ${allowedKeys.join(', ')})`);
  }
}

function readConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    requireObject(data, 'config', ['mode', 'outputDir', 'theme', 'themes']);
    return { data, exists: true };
  } catch (err) {
    if (err.code === 'ENOENT') return { data: {}, exists: false };
    throw new Error(`${configFile}: ${err.message}`);
  }
}

function localPath(value, base, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field}: expected a local path`);
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.resolve(os.homedir(), value.slice(2));
  return path.resolve(base, value);
}

const assetDir = fileURLToPath(new URL('../assets/', import.meta.url));
export const uiFontFile = path.join(assetDir, 'SourceHanSansCN-Bold.otf');

const bundledFonts = { 700: uiFontFile, 900: path.join(assetDir, 'SourceHanSerifCN-Heavy.otf') };

// A SkillHub package ships without the multi-megabyte fonts and WASM (single-file limit).
// When a bundled file is absent, fetch it on first use from a pinned, checksummed source and
// cache it under the system temp directory. With the fonts bundled (GitHub install) this is a no-op.
const downloadManifest = JSON.parse(fs.readFileSync(new URL('../vendor/assets.manifest.json', import.meta.url), 'utf8'));
const assetCacheDir = path.join(os.tmpdir(), 'skills', 'wxmp-cover', 'assets');
export async function ensureBundledFile(file, log) {
  if (fs.existsSync(file)) return file;
  const name = path.basename(file);
  const { resolveAsset } = await import('../vendor/assets.mjs');
  const url = await resolveAsset({ name, bundledDir: pathToFileURL(path.dirname(file) + path.sep), manifest: downloadManifest, cacheDir: assetCacheDir, log });
  return fileURLToPath(url);
}
export const defaultTheme = 'coral-press';
const builtInThemes = {
  'apricot-ink': { light: '#FFF9EB', base: '#F8F1E0', ink: '#162D54', bar: '#FFB348', fontWeight: 900 },
  'ultraviolet': { light: '#38255F', base: '#100C20', ink: '#F9F7FF', bar: '#7745D3', fontWeight: 700 },
  'mint-lime': { light: '#E9F9E6', base: '#BFE9D8', ink: '#0D392E', bar: '#A0DA4F', fontWeight: 700 },
  'coral-press': { light: '#FF694F', base: '#FF694F', ink: '#291217', bar: '#FFD596', fontWeight: 700 },
  'bronze-ink': { light: '#322C26', base: '#141316', ink: '#FFF1CF', bar: '#88571E', fontWeight: 900 },
};
export const builtInThemeNames = Object.keys(builtInThemes);

function resolveTheme(name, themes = {}) {
  requireObject(themes, 'themes');
  if (typeof name !== 'string' || !name.trim()) throw new Error('theme: expected a name');
  const builtIn = Object.hasOwn(builtInThemes, name);
  const configured = Object.hasOwn(themes, name);
  if (!builtIn && !configured) throw new Error(`unknown theme: ${name} (check --help or themes in ${configFile})`);
  const custom = configured ? themes[name] : {};
  requireObject(custom, `themes.${name}`, ['light', 'base', 'ink', 'bar', 'fontWeight', 'fontFiles']);
  const style = { fontFiles: bundledFonts, ...builtInThemes[builtIn ? name : defaultTheme], ...custom };
  for (const key of ['light', 'base', 'ink', 'bar']) {
    if (typeof style[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(style[key])) throw new Error(`${name}.${key}: expected #RRGGBB`);
  }
  requireObject(style.fontFiles, `${name}.fontFiles`);
  if (!Number.isInteger(style.fontWeight) || !Object.hasOwn(style.fontFiles, style.fontWeight)) throw new Error(`${name}: no font file for fontWeight ${style.fontWeight}`);
  return { ...style, fontFile: localPath(style.fontFiles[style.fontWeight], configDir, `${name}.fontFiles`) };
}

export function settings(args) {
  const { data: config, exists: configExists } = readConfig();
  const raw = args.mode ?? config.mode ?? 'sheet';
  const mode = aliases.get(raw) ?? raw;
  if (!['sheet', 'lead', 'secondary', 'both', 'single'].includes(mode)) throw new Error(`mode: expected sheet, lead, secondary, both or single; got ${JSON.stringify(raw)}`);
  const outputDirExplicit = args['output-dir'] !== undefined;
  const root = outputDirExplicit ? localPath(args['output-dir'], process.cwd(), '--output-dir')
    : config.outputDir !== undefined ? localPath(config.outputDir, configDir, 'outputDir') : path.join(os.tmpdir(), 'wxmp-cover');
  const previewRoot = outputDirExplicit ? root : path.join(os.tmpdir(), 'wxmp-cover');
  const theme = args.theme ?? config.theme ?? defaultTheme;
  return { mode, root, previewRoot, outputDirExplicit, configFile, configExists, theme, style: resolveTheme(theme, config.themes) };
}
