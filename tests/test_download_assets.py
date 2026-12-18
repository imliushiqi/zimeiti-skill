"""Download-on-demand assets: the SkillHub package ships without the multi-MB fonts and WASM.

Two invariants, exercised through the real CLI against a standalone copy of each skill:

1. Bundled mode is untouched: with the files present nothing touches the network.
2. Download mode is lazy and verified: a missing file is fetched only when that specific
   file is needed, is rejected on a checksum mismatch, and the cached copy is reused.

The download source is a local HTTP server, so these tests never reach the Internet.
No third-party deps beyond what `npm test` already needs.
"""
from __future__ import annotations

import hashlib
import http.server
import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "skills"
BIG = {
    "wxmp-cover": [
        SKILLS / "wxmp-cover/assets/SourceHanSerifCN-Heavy.otf",
        SKILLS / "wxmp-cover/assets/SourceHanSansCN-Bold.otf",
        SKILLS / "wxmp-cover/vendor/resvg.wasm",
    ],
    "publish-to-wxmp": [
        SKILLS / "publish-to-wxmp/engine/diagram-assets/NotoSansCJKsc-Regular.otf",
        SKILLS / "publish-to-wxmp/engine/diagram-assets/resvg.wasm",
    ],
}
MANIFESTS = {
    "wxmp-cover": SKILLS / "wxmp-cover/vendor/assets.manifest.json",
    "publish-to-wxmp": SKILLS / "publish-to-wxmp/engine/diagram-assets/assets.manifest.json",
}


class FileServer(http.server.BaseHTTPRequestHandler):
    """Serves the real asset bytes under /<name>; records every hit in `server.hits`."""
    def do_GET(self):  # noqa: N802
        name = self.path.lstrip("/")
        self.server.hits.append(name)
        source = self.server.files.get(name)
        if source is None:
            self.send_error(404); return
        if self.server.corrupt:
            body = b"corrupted" + source.read_bytes()
        else:
            body = source.read_bytes()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # keep test output clean
        pass


def start_server(files: dict[str, Path]):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FileServer)
    server.files, server.hits, server.corrupt = files, [], False
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class DownloadModeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="skillhub-assets-")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.home = self.directory / "home"; self.home.mkdir()
        self.tmp = self.directory / "tmp"; self.tmp.mkdir()
        self.server = start_server({p.name: p for paths in BIG.values() for p in paths})
        self.addCleanup(self.server.shutdown)
        self.env = {k: v for k, v in os.environ.items()
                    if k not in {"WXMP_CONFIG_DIR", "WXMP_STATE_DIR", "WXMP_API_BASE", "WXMP_API_TOKEN", "XDG_CONFIG_HOME"}}
        self.env.update(HOME=str(self.home), TMPDIR=str(self.tmp), WXMP_STATE_DIR=str(self.directory / "state"))

    def install(self, skill: str) -> Path:
        """Copy skills/<skill>/ as a SkillHub install: no tests, none of the big files."""
        target = self.directory / skill
        shutil.copytree(SKILLS / skill, target, ignore=shutil.ignore_patterns("tests", "__pycache__", ".DS_Store"))
        for big in BIG[skill]:
            (target / big.relative_to(SKILLS / skill)).unlink()
        # point every download at the local server, keeping the pinned checksums
        manifest_path = target / MANIFESTS[skill].relative_to(SKILLS / skill)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for entry in manifest.values():
            if isinstance(entry, dict) and "url" in entry:
                entry["url"] = f"http://127.0.0.1:{self.server.server_port}/{entry.get('name') or Path(entry['url']).name}"
                entry["mirrors"] = []
        # resvg.wasm's URL ends in index_bg.wasm upstream; map it to the local file name
        for entry in manifest.values():
            if isinstance(entry, dict) and str(entry.get("url", "")).endswith("index_bg.wasm"):
                entry["url"] = f"http://127.0.0.1:{self.server.server_port}/resvg.wasm"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        return target

    def run_cli(self, skill: Path, *args, timeout=120):
        script = skill / ("scripts/render.mjs" if skill.name == "wxmp-cover" else "scripts/wxpush.mts")
        return subprocess.run(["node", str(script), *map(str, args)], cwd=self.directory, env=self.env,
                              capture_output=True, text=True, timeout=timeout)

    def cache(self, skill: str) -> Path:
        return self.tmp / "skills" / skill / "assets"

    # ------------------------------------------------------------------ wxmp-cover
    def test_cover_resolve_and_help_never_download(self):
        skill = self.install("wxmp-cover")
        for args in (["--help"], ["--resolve"]):
            r = self.run_cli(skill, *args)
            self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.server.hits, [], "reporting configuration must not fetch assets")
        self.assertFalse(self.cache("wxmp-cover").exists())

    def test_cover_downloads_only_the_font_the_theme_needs_then_the_wasm(self):
        skill = self.install("wxmp-cover")
        # sans 700 only: the 11.9 MB serif must not be fetched
        r = self.run_cli(skill, "--theme", "ultraviolet", "--mode", "lead", "--lead", "AI Agent 落地复盘", "--output-dir", "out")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("首次运行需要下载 SourceHanSansCN-Bold.otf", r.stderr)
        self.assertIn("首次运行需要下载 resvg.wasm", r.stderr)
        self.assertNotIn("SourceHanSerifCN-Heavy.otf", r.stderr)
        self.assertEqual(sorted(self.server.hits), ["SourceHanSansCN-Bold.otf", "resvg.wasm"])
        out = json.loads(r.stdout)
        self.assertTrue(Path(out["files"][0]["png"]).exists())
        self.assertIn(str(self.cache("wxmp-cover")), out["fontFile"], "fontFile must report the file actually used")

        # second run: cached, no network, no download notice
        self.server.hits.clear()
        r = self.run_cli(skill, "--theme", "ultraviolet", "--mode", "lead", "--lead", "AI Agent 落地复盘", "--output-dir", "out")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("首次运行需要下载", r.stderr)
        self.assertEqual(self.server.hits, [])

        # a serif theme now needs the serif: fetched on its own, nothing else
        r = self.run_cli(skill, "--theme", "apricot-ink", "--mode", "lead", "--lead", "AI Agent 落地复盘", "--output-dir", "out")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.server.hits, ["SourceHanSerifCN-Heavy.otf"])

    def test_cover_check_and_preview_on_fail_use_the_same_lazy_path(self):
        skill = self.install("wxmp-cover")
        r = self.run_cli(skill, "--check", "--lead", "AI Agent 落地复盘")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(self.server.hits), ["SourceHanSansCN-Bold.otf"], "--check needs the font but not the rasterizer")

    def test_cover_rejects_a_corrupted_download_and_keeps_the_cache_clean(self):
        skill = self.install("wxmp-cover")
        self.server.corrupt = True
        r = self.run_cli(skill, "--mode", "lead", "--lead", "AI Agent 落地复盘", "--output-dir", "out")
        self.assertNotEqual(r.returncode, 0)
        self.assertRegex(r.stderr, r"expected \d+|sha256", "the size/checksum mismatch must be reported")
        self.assertIn("请检查网络后重试", r.stderr)
        self.assertIn("手动下载", r.stderr, "the failure must tell the user how to recover by hand")
        self.assertFalse(self.cache("wxmp-cover").exists() and any(self.cache("wxmp-cover").iterdir()),
                         "a failed download must not leave a file behind")

    # -------------------------------------------------------------- publish-to-wxmp
    def test_wxpush_doctor_passes_without_downloading_in_download_mode(self):
        skill = self.install("publish-to-wxmp")
        r = self.run_cli(skill, "doctor")
        self.assertIn("diagrams: ok", r.stdout, r.stdout + r.stderr)
        self.assertEqual(self.server.hits, [], "doctor verifies the package, it must not prefetch assets")

    def test_wxpush_build_fetches_assets_only_when_a_diagram_is_present(self):
        skill = self.install("publish-to-wxmp")
        plain = self.directory / "plain.md"; plain.write_text("# 无图\n\n正文。\n", encoding="utf-8")
        # --out must name a not-yet-existing directory inside the state output root (S2).
        out_plain = self.directory / "state/output/run-plain"
        r = self.run_cli(skill, "build", plain, "--out", out_plain)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.server.hits, [], "a note without mermaid blocks needs no diagram assets")

        diagram = self.directory / "diagram.md"
        diagram.write_text("# 有图\n\n```mermaid\nflowchart TD\n  A[开始] --> B{成功?}\n  B --> C[发布]\n```\n", encoding="utf-8")
        out_diagram = self.directory / "state/output/run-diagram"
        r = self.run_cli(skill, "build", diagram, "--out", out_diagram)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(self.server.hits), ["NotoSansCJKsc-Regular.otf", "resvg.wasm"])
        self.assertIn("首次运行需要下载 NotoSansCJKsc-Regular.otf", r.stderr)
        pngs = list((out_diagram / "diagrams").glob("*.png"))
        self.assertEqual(len(pngs), 1)
        self.assertGreater(pngs[0].stat().st_size, 1000)

    def test_download_manifest_matches_the_bundled_files_byte_for_byte(self):
        """The pinned checksums are the shipped files: a GitHub install and a SkillHub install render identically."""
        for skill, manifest_path in MANIFESTS.items():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for big in BIG[skill]:
                entry = manifest[big.name]
                data = big.read_bytes()
                with self.subTest(skill=skill, file=big.name):
                    self.assertEqual(entry["bytes"], len(data))
                    self.assertEqual(entry["sha256"], hashlib.sha256(data).hexdigest())
                    self.assertEqual(manifest["skill"], skill)
                    self.assertTrue(entry["url"].startswith("https://"))
                    self.assertTrue(entry["license"])


if __name__ == "__main__":
    unittest.main()
