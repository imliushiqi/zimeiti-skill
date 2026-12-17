// Maintained in tools/wxmp-graphics. Build copies this file beside its pinned JS glue and WASM.
import { existsSync, readFileSync } from 'node:fs';
import { initWasm, Resvg } from './resvg.mjs';

let ready;

// Bundled mode: ./resvg.wasm ships beside this file and is read directly (offline).
// Download-on-demand mode (SkillHub package): the 2.4 MB WASM is absent, so fetch it once
// from the pinned source listed in ./assets.manifest.json and cache it under the system temp dir.
async function wasmBytes() {
  const bundled = new URL('./resvg.wasm', import.meta.url);
  if (existsSync(bundled)) return readFileSync(bundled);
  const manifest = JSON.parse(readFileSync(new URL('./assets.manifest.json', import.meta.url)));
  const { resolveAsset } = await import('./assets.mjs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = await resolveAsset({
    name: 'resvg.wasm',
    bundledDir: new URL('./', import.meta.url),
    manifest,
    cacheDir: join(tmpdir(), 'skills', manifest.skill, 'assets'),
  });
  return readFileSync(new URL(file));
}

// Both callers supply self-contained SVG. Optional synchronous checks let the caller
// enforce its layout policy without owning WASM handles or reading unnecessary pixels.
export async function svgToPng(svg, { renderOptions, checkBounds, checkPixels } = {}) {
  await (ready ??= initWasm(await wasmBytes()));
  const renderer = new Resvg(svg, renderOptions);
  let image;
  try {
    if (renderer.imagesToResolve().length) throw new Error('external image resources are unsupported');
    if (checkBounds) {
      const box = renderer.innerBBox();
      try {
        checkBounds(box && { x: box.x, y: box.y, width: box.width, height: box.height });
      } finally { box?.free(); }
    }
    image = renderer.render();
    if (checkPixels) checkPixels(image.pixels);
    return image.asPng();
  } finally {
    image?.free();
    renderer.free();
  }
}
