"""Build/upload/push contract through the real CLI and a local HTTP adapter."""
import base64
import hashlib
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from test_rendering import Document, ROOT


class CLIEnvironment(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wxmp-artifacts-")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.note = self.directory / "note.md"
        self.note.write_text("---\nwechat:\n  cover: cover.png\n---\n# 发布测试\n\n![配图](cover.png)\n\n```text\ncover.png 是日志中的路径\n```\n", encoding="utf-8")
        (self.directory / "cover.png").write_bytes(b"cover-bytes")
        self.requests = []
        requests = self.requests

        class API(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, b""))
                if self.path == "/health":
                    self.reply(200, getattr(self.server, "health_response",
                                            {"ok": True, "capabilities": ["cover_sheet", "comment"]}))
                else:
                    self.reply(404, {"error": "not found"})

            def do_PUT(self):
                data = self.rfile.read(int(self.headers["Content-Length"]))
                requests.append((self.path, data))
                response = {"url": "https://mmbiz.qpic.cn/image.png?x=1&y=2"} if self.path == "/publish/img" else {"media_id": "draft-test"}
                status = 200
                if self.path == "/publish/img" and hasattr(self.server, "image_response"):
                    status, response = self.server.image_response(data)
                elif self.path in ("/publish", "/publish/update") and hasattr(self.server, "draft_response"):
                    status, response = self.server.draft_response
                self.reply(status, response)

            def reply(self, status, response):
                body = json.dumps(response).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        self.api = HTTPServer(("127.0.0.1", 0), API)
        self.worker = threading.Thread(target=self.api.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.close_api)
        self.env = {**os.environ, "WXMP_API_BASE": f"http://127.0.0.1:{self.api.server_port}",
                    "WXMP_API_TOKEN": "test-api-token", "WXMP_STATE_DIR": str(self.directory / "state"),
                    # The Node CLI resolves its home from HOME on POSIX and from USERPROFILE on Windows.
                    "HOME": str(self.directory), "USERPROFILE": str(self.directory)}

    def install_skill(self):
        self.installed = self.directory / "installed"
        for name in ("scripts", "themes", "engine/diagram-assets"):
            shutil.copytree(ROOT / name, self.installed / name)
        for name in ("engine.mjs", "diagrams.bundle.mjs"):
            shutil.copy2(ROOT / "engine" / name, self.installed / "engine" / name)
        self.cli_path = self.installed / "scripts/wxpush.mts"

    def close_api(self):
        self.api.shutdown()
        self.api.server_close()
        self.worker.join(timeout=5)

    def cli(self, command, note=None, *args, success=True):
        positionals = [] if command == "doctor" else [str(note or self.note)]
        result = subprocess.run(["node", str(getattr(self, "cli_path", ROOT / "scripts/wxpush.mts")), command,
                                 *positionals, *args], env=self.env,
                                capture_output=True, text=True, encoding="utf-8", timeout=30)
        if success:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    @property
    def run_dir(self):
        latest = self.directory / "state/output/latest"
        # Builds made before the pointer file left a symlink here.
        if latest.is_symlink():
            return latest.resolve()
        return Path(latest.read_text(encoding="utf-8").strip())

    def start_preview(self, note, port, *args, opener="exit 0", node_options=None):
        # Even a regressed preview must never open the development host's browser.
        commands = self.directory / "commands"
        commands.mkdir(exist_ok=True)
        for name in ("open", "xdg-open"):
            stub = commands / name
            stub.write_text(f"#!/bin/sh\n{opener}\n")
            stub.chmod(0o755)
        env = {**self.env, "PATH": f"{commands}{os.pathsep}{os.environ['PATH']}"}
        if node_options:
            env["NODE_OPTIONS"] = node_options
        process = subprocess.Popen(["node", str(self.cli_path), "preview", str(note), "--port", str(port), *args],
                                   env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.monotonic() + 10
        while True:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1) as response:
                    return process, response.read().decode()
            except urllib.error.URLError:
                if process.poll() is not None or time.monotonic() >= deadline:
                    process.kill()
                    self.fail("preview did not start")
                time.sleep(0.05)


class ArtifactTests(CLIEnvironment):
    def test_explicit_output_upload_and_push_use_the_built_article(self):
        out = self.directory / "explicit"
        self.cli("build", self.note, "--out", str(out))
        self.cli("upload")
        self.cli("upload")
        self.cli("push")
        self.assertEqual([path for path, _ in self.requests], ["/publish/img", "/health", "/publish"])
        html = (out / "article.html").read_text()
        self.assertEqual(Document(html).first("img").attrs["src"], "https://mmbiz.qpic.cn/image.png?x=1&y=2")
        payload = json.loads(self.requests[-1][1])
        self.assertEqual(payload["content"], html)
        self.assertIn("cover_base64", payload)
        self.assertNotIn("covers", payload)
        self.assertIn("![配图](cover.png)", self.note.read_text())
        self.assertIn("cover.png 是日志中的路径", (out / "article.md").read_text())

    def test_no_implicit_cover_even_with_matching_old_config_and_body_image(self):
        title = "标题"
        slug = hashlib.md5(title.encode()).hexdigest()[:8]
        (self.directory / f"{slug}.png").write_bytes(b"legacy")
        config = self.directory / ".config/skills/publish-to-wxmp/config.json"
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps({"cover_dir": str(self.directory)}))
        for front in ("", "---\nwechat:\n  cover: missing.png\n---\n"):
            self.note.write_text(front + f"# {title}\n\n![正文](cover.png)\n")
            self.cli("build")
            self.cli("upload")
            self.requests.clear()
            for args in ((), ("--update", "--media-id", "existing")):
                error = self.cli("push", self.note, *args, success=False).stderr
                self.assertIn("wechat.cover", error)
            self.assertEqual(self.requests, [])

    def test_push_cover_flags_replace_the_whole_group_only_for_this_push(self):
        original = "---\nwechat:\n  cover: lead.png\n  secondary_cover: square.png\n---\n# 标题\n"
        self.note.write_text(original)
        for name in ("lead", "square", "本次 封面"):
            (self.directory / (name + ".png")).write_bytes(name.encode())
        self.cli("build")
        self.cli("upload")
        chosen = "本次 封面.png"
        encoded = "data:image/png;base64," + base64.b64encode("本次 封面".encode()).decode()
        for flags, expected in [(("--cover", chosen), {"cover_base64": encoded}),
                                (("--cover-sheet", chosen), {"cover_sheet_base64": encoded}),
                                (("--cover", chosen, "--secondary-cover", "square.png"),
                                 {"covers": {"lead": encoded, "secondary": "data:image/png;base64,c3F1YXJl"}})]:
            for mode in ((), ("--update",)):
                self.cli("push", self.note, *mode, *flags)
                payload = json.loads(self.requests[-1][1])
                self.assertEqual({k: payload[k] for k in ("cover_base64", "covers", "cover_sheet_base64") if k in payload}, expected)
        self.cli("push", self.note, "--update")
        self.assertEqual(json.loads(self.requests[-1][1])["covers"]["lead"], "data:image/png;base64,bGVhZA==")
        self.assertEqual(self.note.read_text(), original)

    def test_invalid_override_never_uses_the_copy(self):
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        for flags in [("--cover",), ("--cover", "--update"), ("--cover", "missing.png"),
                      ("--secondary-cover", "cover.png"), ("--cover-sheet", "cover.png", "--cover", "cover.png")]:
            with self.subTest(flags=flags):
                self.cli("push", self.note, *flags, "--media-id", "existing", success=False)
        self.assertEqual(self.requests, [])

    def render_sheet_handoff(self):
        renderer = ROOT.parent / "wxmp-cover/scripts/render.mjs"
        result = subprocess.run(["node", str(renderer), "--lead", "项目复盘", "--line", "三步", "--line", "复盘法",
                                 "--output-dir", str(self.directory / "100% 封面")],
                                env=self.env, capture_output=True, text=True, check=True, timeout=20)
        return json.loads(result.stdout)["wechat"]

    def test_doctor_reports_sheet_capability_for_the_effective_api_base(self):
        config = self.directory / ".config/skills/publish-to-wxmp/config.json"
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps({"api_base": self.env["WXMP_API_BASE"] + "/different-server"}))
        for health, expected in [({"ok": True}, "not advertised"),
                                 ({"ok": True, "capabilities": ["cover_sheet"]}, "ok")]:
            with self.subTest(health=health):
                self.api.health_response = health
                output = self.cli("doctor").stdout
                self.assertIn("server health: ok", output)
                self.assertIn(f"server cover_sheet: {expected}", output)
                self.assertIn("doctor: PASS", output)
        self.assertEqual([p for p, _ in self.requests], ["/health", "/health"])

    def test_legacy_sheet_rejection_explains_server_upgrade_without_retrying(self):
        sheet = self.render_sheet_handoff()["cover_sheet"]
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        for flags, reason in [((), "missing field: cover_base64"),
                              (("--update", "--media-id", "existing"), "missing or invalid cover_base64")]:
            with self.subTest(reason=reason):
                self.api.draft_response = (400, {"error": reason})
                failure = self.cli("push", self.note, *flags, "--cover-sheet", sheet, success=False)
                self.assertIn(reason, failure.stderr)
                self.assertIn("update wxmp-server", failure.stderr)
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        self.assertNotIn("update wxmp-server", self.cli("push", success=False).stderr)

    def test_push_and_update_take_the_default_wxmp_cover_handoff(self):
        fields = self.render_sheet_handoff()
        self.note.write_text("---\nwechat:\n" + "".join(f"  {k}: {v}\n" for k, v in fields.items()) + "---\n# 标题\n")
        original = Path(fields["cover_sheet"]).read_bytes()
        self.cli("build")
        self.cli("upload")
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([path for path, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            header, encoded = payload["cover_sheet_base64"].split(",", 1)
            self.assertEqual(header, "data:image/png;base64")
            self.assertEqual(base64.b64decode(encoded), original)
            self.assertNotIn("cover_base64", payload)
            self.assertNotIn("covers", payload)

    def test_push_and_update_send_both_explicit_covers(self):
        self.note.write_text("---\nwechat:\n  cover: lead.png\n  secondary_cover: 次条.png\n---\n# 标题\n")
        (self.directory / "lead.png").write_bytes(b"lead")
        (self.directory / "次条.png").write_bytes(b"square")
        self.cli("build")
        self.cli("upload")
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([path for path, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            self.assertEqual(payload.get("covers"), {
                "lead": "data:image/png;base64,bGVhZA==",
                "secondary": "data:image/png;base64,c3F1YXJl",
            })
            # Older servers must reject a pair instead of silently using just its lead.
            self.assertNotIn("cover_base64", payload)

    def test_missing_or_conflicting_sheet_is_not_replaced_by_another_cover(self):
        for extra in ["", "  cover: cover.png\n", "  secondary_cover: cover.png\n"]:
            with self.subTest(extra=extra):
                self.note.write_text("---\nwechat:\n  cover_sheet: missing.png\n" + extra +
                                     "---\n# 标题\n\n![配图](cover.png)\n")
                self.cli("build")
                self.cli("upload")
                self.requests.clear()
                error = self.cli("push", success=False).stderr
                self.assertIn("cannot be combined" if extra else "requires a file", error)
                self.assertIn("wechat.cover_sheet", error)
                self.assertEqual(self.requests, [])

    def test_explicit_pair_never_substitutes_a_missing_file(self):
        self.note.write_text("---\nwechat:\n  cover: lead.png\n  secondary_cover: square.png\n---\n"
                             "# 标题\n\n![可回退的首图](cover.png)\n")
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        (self.directory / "lead.png").write_bytes(b"lead")
        self.assertIn("wechat.secondary_cover", self.cli("push", success=False).stderr)
        (self.directory / "lead.png").unlink()
        (self.directory / "square.png").write_bytes(b"square")
        self.assertIn("wechat.cover", self.cli("push", success=False).stderr)
        self.assertEqual(self.requests, [])

    def test_upload_preserves_image_captions_and_encoded_html_urls(self):
        self.note.write_text('# 标题\n\n![cover.png](cover.png)\n\n<img alt="其他" src="image&#38;name.png">\n')
        (self.directory / "image&name.png").write_bytes(b"other-image")
        self.cli("build")
        self.cli("upload")
        markdown = (self.run_dir / "article.md").read_text()
        self.assertIn("![cover.png](https://", markdown)
        html = (self.run_dir / "article.html").read_text()
        self.assertTrue(all(e.attrs["src"].startswith("https://") for e in Document(html).elements if e.tag == "img"))

    def test_partial_upload_blocks_drafts_and_retry_reuses_first_image(self):
        self.note.write_text(self.note.read_text() + "\n![第二张](second.png)\n")
        (self.directory / "second.png").write_bytes(b"second-bytes")
        attempts = []
        cdn = "https://mmbiz.qpic.cn/"

        def respond(data):
            name = "second" if b"second-bytes" in data else "first"
            attempts.append(name)
            if name == "second" and attempts.count(name) == 1:
                return 503, {"error": "retry"}
            return 200, {"url": cdn + name + ".png"}

        self.api.image_response = respond
        self.cli("build")
        self.cli("upload", success=False)
        for mode in ((), ("--update", "--media-id", "existing")):
            self.assertIn("upload", self.cli("push", self.note, *mode, success=False).stderr)
        self.assertEqual([p for p, _ in self.requests], ["/publish/img"] * 2)
        self.cli("upload")
        self.cli("push")
        self.assertEqual(attempts, ["first", "second", "second"])
        html = (self.run_dir / "article.html").read_text()
        self.assertEqual(json.loads(self.requests[-1][1])["content"], html)
        self.assertEqual([e.attrs["src"] for e in Document(html).elements if e.tag == "img"],
                         [cdn + "first.png", cdn + "second.png"])
        md = (self.run_dir / "article.md").read_text()
        self.assertIn(f"![配图]({cdn}first.png)", md)
        self.assertIn(f"![第二张]({cdn}second.png)", md)

    def test_existing_v1_uploaded_run_remains_pushable(self):
        self.cli("build")
        run = self.run_dir
        # Recreate the prior on-disk contract; reuse the installed theme's fingerprint.
        theme = json.loads((run / "build.json").read_text())["theme"]
        record = {"version": 1, "state": "uploaded", "notePath": str(self.note.resolve()),
                  "sourceHash": hashlib.sha256(self.note.read_bytes()).hexdigest(),
                  "theme": theme, "images": [{"src": "cover.png", "baseDir": str(self.directory)}]}
        (run / "build.json").write_text(json.dumps(record))
        html = '<img src="https://mmbiz.qpic.cn/prior.png">'
        (run / "article.html").write_text(html)
        (run / "article.md").write_text('![配图](https://mmbiz.qpic.cn/prior.png)')
        self.cli("push")
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish"])
        self.assertEqual(json.loads(self.requests[1][1])["content"], html)

    def test_latest_is_a_pointer_file_to_the_newest_run(self):
        """`latest` is a plain file naming the run directory, so no symlink privilege is needed on any OS."""
        latest = self.directory / "state/output/latest"
        built = self.cli("build").stdout.rsplit("built: ", 1)[1].rsplit(" (theme:", 1)[0]
        self.assertTrue(latest.is_file() and not latest.is_symlink(), "latest must be a regular pointer file")
        self.assertEqual(Path(latest.read_text(encoding="utf-8").strip()), Path(built).parent)
        previous = self.run_dir
        self.cli("upload")
        self.assertEqual(len(self.requests), 1)
        self.cli("build")
        self.assertNotEqual(self.run_dir, previous)
        self.assertEqual(Path(latest.read_text(encoding="utf-8").strip()), self.run_dir)
        self.assertTrue((previous / "article.html").is_file(), "rebuilding keeps the previous run")
        self.cli("upload")
        self.assertEqual(len(self.requests), 1, "the second run reuses the uploaded image")
        self.assertTrue(Document((self.run_dir / "article.html").read_text()).first("img").attrs["src"].startswith("https://"))

    def test_latest_symlink_left_by_an_older_build_is_still_consumed(self):
        self.cli("build")
        latest = self.directory / "state/output/latest"
        run = self.run_dir
        latest.unlink()
        try:
            latest.symlink_to(run, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"symlinks unavailable: {error}")
        self.assertEqual(self.run_dir, run)
        self.cli("upload")
        self.assertEqual(len(self.requests), 1)

    def test_explicit_out_naming_the_pointer_rebuilds_the_run_it_points_to(self):
        self.cli("build")
        previous = self.run_dir
        latest = self.directory / "state/output/latest"
        self.cli("build", self.note, "--out", str(latest))
        self.assertEqual(self.run_dir, previous)
        self.cli("upload")
        self.assertEqual(len(self.requests), 1)

    def test_explicit_out_at_a_file_that_is_no_pointer_is_refused(self):
        result = self.cli("build", self.note, "--out", str(self.note), success=False)
        self.assertIn("--out", result.stderr)
        self.assertEqual(self.requests, [])

    def nested_note(self):
        """The note and its images live in a subdirectory; siblings are outside the note directory."""
        note_dir = self.directory / "notes"
        note_dir.mkdir()
        shutil.copy(self.note, note_dir / "note.md")
        shutil.copy(self.directory / "cover.png", note_dir / "cover.png")
        return note_dir / "note.md"

    def test_preview_only_serves_the_article_diagrams_and_note_images(self):
        """The preview server refuses .., encoded traversal, malformed URLs, symlink escapes and build metadata."""
        outside = self.directory / "outside"
        outside.mkdir()
        (outside / "leak.png").write_bytes(b"leak")
        (outside / "secret.txt").write_text("do-not-serve")
        note = self.nested_note()
        (note.parent / "link.png").symlink_to(outside / "leak.png")
        (note.parent / "img.png").write_bytes(b"note-image")
        (note.parent / "private.txt").write_text("private")
        (note.parent / "unused.png").write_bytes(b"unused")
        (note.parent / "plus+name.png").write_bytes(b"plus")
        note.write_text("# 标题\n\n![配图](img.png)\n\n![加号](plus+name.png)\n\n![链接](link.png)\n\n![文本](private.txt)\n")
        self.cli("build", note)
        self.cli_path = ROOT / "scripts/wxpush.mts"
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        process, _ = self.start_preview(note, port)
        try:
            base = f"http://127.0.0.1:{port}"
            article = (self.run_dir / "article.html").read_text()
            with urllib.request.urlopen(base + "/", timeout=5) as response:
                self.assertEqual(response.read().decode(), article)
            for served in ("/article.html", "/img.png", "/plus+name.png"):
                with self.subTest(served=served), urllib.request.urlopen(base + served, timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.headers.get("X-Content-Type-Options"), "nosniff")
            (note.parent / "img.png").unlink()
            (note.parent / "img.png").symlink_to(outside / "leak.png")
            for refused in ("/private.txt", "/unused.png", "/note.md", "/img.png", "/__reload",
                            "/../outside/leak.png", "/..%2foutside/leak.png", "/%2e%2e/outside/leak.png",
                            "/%E0%A4%A", "/link.png", "/../outside/secret.txt", "/../../../../etc/passwd",
                            "//etc/passwd", "/diagrams/", "/diagrams/../../build.json", "/build.json",
                            "/meta.json", "/article.md", "/missing.png"):
                with self.subTest(refused=refused):
                    request = urllib.request.Request(base + refused)
                    with self.assertRaises(urllib.error.HTTPError) as caught:
                        urllib.request.urlopen(request, timeout=5)
                    with caught.exception as response:
                        self.assertEqual(response.code, 404)
            # The server is still alive and correct after the refused requests.
            with urllib.request.urlopen(base + "/", timeout=5) as response:
                self.assertEqual(response.read().decode(), article)
        finally:
            process.terminate()
            process.communicate(timeout=5)

    def test_preview_serves_url_paths_whatever_the_host_separator(self):
        """The browser asks for URL paths: nested references load even where the host separator is a backslash."""
        note = self.nested_note()
        (note.parent / "img").mkdir()
        shutil.copy(note.parent / "cover.png", note.parent / "img/nested.png")
        note.write_text("# 标题\n\n![嵌套](img/nested.png)\n\n![点斜杠](./img/nested.png)\n")
        self.cli("build", note)
        self.cli_path = ROOT / "scripts/wxpush.mts"
        guard = self.directory / "host-separator.cjs"
        # Windows path rules for exactly the relative image references the preview authorizes.
        guard.write_text(
            "const path = require('node:path');\n"
            "const normalize = path.normalize;\n"
            "path.normalize = (p) => typeof p === 'string' && !p.startsWith('/') && /\\.(png|jpe?g|gif|webp|bmp)$/i.test(p)\n"
            "  ? path.win32.normalize(p) : normalize(p);\n", encoding="utf-8")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        # NODE_OPTIONS drops backslashes inside quoted values; forward slashes work on every OS.
        process, _ = self.start_preview(note, port, node_options=f'--require="{guard.as_posix()}"')
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/img/nested.png", timeout=5) as response:
                self.assertEqual(response.read(), b"cover-bytes")
        finally:
            process.terminate()
            process.communicate(timeout=5)

    def test_preview_no_open_serves_without_launching_a_browser(self):
        note = self.nested_note()
        self.cli("build", note)
        self.cli_path = ROOT / "scripts/wxpush.mts"
        marker = self.directory / "commands/opened"
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        process, article = self.start_preview(note, port, "--no-open", opener=f"touch '{marker}'")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as response:
                self.assertEqual(response.read().decode(), article)
            # The listener opens the browser synchronously before serving any request.
            self.assertFalse(marker.exists(), "--no-open must not launch a browser")
        finally:
            process.terminate()
            process.communicate(timeout=5)

    def outside_cover(self):
        """An image outside the note directory, reachable by .., by an absolute path and by a symlink."""
        outside = self.directory / "outside"
        outside.mkdir()
        (outside / "leak.png").write_bytes(b"leaked-image")
        note = self.nested_note()
        (note.parent / "link.png").symlink_to(outside / "leak.png")
        return note, ["../outside/leak.png", "link.png", str(outside / "leak.png")]

    def test_body_images_cannot_read_outside_the_note_directory(self):
        """Body images come from the document: .., symlinks and outside absolute paths are refused."""
        note, refs = self.outside_cover()
        for ref in refs:
            with self.subTest(ref=ref):
                note.write_text(f"# 标题\n\n![配图]({ref})\n")
                self.cli("build", note)
                error = self.cli("upload", note, success=False).stderr
                self.assertIn("outside the note directory", error)
        self.assertEqual(self.requests, [])

    def test_cover_fields_accept_any_local_path(self):
        """Covers are named explicitly by the operator: wherever a field points, its bytes are what gets sent."""
        note, refs = self.outside_cover()
        leaked = "data:image/png;base64," + base64.b64encode(b"leaked-image").decode()
        for field, key in (("cover", "cover_base64"), ("cover_sheet", "cover_sheet_base64")):
            for ref in refs:
                with self.subTest(field=field, ref=ref):
                    note.write_text(f"---\nwechat:\n  {field}: {ref}\n---\n# 标题\n")
                    self.cli("build", note)
                    self.cli("upload", note)
                    self.cli("push", note)
                    self.cli("push", note, "--update")
                    self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
                    for _, data in [r for r in self.requests if r[0] != "/health"]:
                        self.assertEqual(json.loads(data).get(key), leaked)
                    self.requests.clear()
        # A lead cover inside the directory with a secondary cover reached through a symlink.
        note.write_text("---\nwechat:\n  cover: cover.png\n  secondary_cover: link.png\n---\n# 标题\n")
        self.cli("build", note)
        self.cli("upload", note)
        self.cli("push", note)
        self.assertEqual(json.loads(self.requests[-1][1])["covers"], {
            "lead": "data:image/png;base64," + base64.b64encode(b"cover-bytes").decode(), "secondary": leaked})

    def test_cover_fields_still_require_a_regular_file(self):
        note = self.nested_note()
        (note.parent / "sub").mkdir()
        for front, field in [("  cover: missing.png\n", "cover"), ("  cover: sub\n", "cover"),
                             ("  cover_sheet: sub\n", "cover_sheet"),
                             ("  cover: cover.png\n  secondary_cover: sub\n", "secondary_cover")]:
            with self.subTest(front=front):
                note.write_text(f"---\nwechat:\n{front}---\n# 标题\n")
                self.cli("build", note)
                self.cli("upload", note)
                self.requests.clear()
                error = self.cli("push", note, success=False).stderr
                self.assertIn(f"wechat.{field}", error)
                self.assertIn("file", error)
                self.assertNotIn("--cover", error)
                self.assertEqual(self.requests, [])

    def test_absolute_cover_under_an_aliased_note_directory(self):
        note = self.nested_note()
        alias = self.directory / "alias"
        alias.symlink_to(note.parent, target_is_directory=True)
        self.cli("build", note)
        self.cli("upload", note)
        self.cli("push", alias / note.name, "--cover", str(alias / "cover.png"))

    def test_cli_cover_flags_accept_any_local_path(self):
        """A cover passed on the command line may live anywhere: .., a symlink or an outside absolute path all send that file."""
        note, refs = self.outside_cover()
        note.write_text("---\nwechat:\n  cover: cover.png\n---\n# 标题\n")
        self.cli("build", note)
        self.cli("upload", note)
        self.requests.clear()
        leaked = "data:image/png;base64," + base64.b64encode(b"leaked-image").decode()
        for flags, key in [(("--cover", refs[0]), "cover_base64"), (("--cover-sheet", refs[2]), "cover_sheet_base64"),
                           (("--cover", refs[1]), "cover_base64"),
                           (("--cover", "cover.png", "--secondary-cover", refs[1]), "covers")]:
            with self.subTest(flags=flags):
                self.cli("push", note, *flags)
                self.assertEqual([p for p, _ in self.requests], ["/health", "/publish"])
                self.assertEqual(json.loads(self.requests[-1][1]).get(key), leaked if key != "covers" else {
                    "lead": "data:image/png;base64," + base64.b64encode(b"cover-bytes").decode(), "secondary": leaked})
                self.requests.clear()

    def test_cli_cover_flag_errors_name_the_flag(self):
        """An invalid flag reports the flag to fix, never the front-matter field it stands in for."""
        note = self.nested_note()
        note.write_text("---\nwechat:\n  cover: cover.png\n---\n# 标题\n")
        self.cli("build", note)
        self.cli("upload", note)
        self.requests.clear()
        for flags, expected in [(("--cover", "missing.png"), "--cover requires a file"),
                                (("--cover-sheet", "."), "--cover-sheet: not a regular file"),
                                (("--cover", "cover.png", "--secondary-cover", "."), "--secondary-cover: not a regular file"),
                                (("--secondary-cover", "cover.png"), "--cover requires a file"),
                                (("--cover-sheet", "cover.png", "--cover", "cover.png"),
                                 "--cover-sheet cannot be combined with --cover or --secondary-cover")]:
            with self.subTest(flags=flags):
                error = self.cli("push", note, *flags, success=False).stderr
                self.assertIn(expected, error)
                self.assertNotIn("wechat.", error)
                self.assertEqual(self.requests, [])

    def test_output_directory_cannot_overwrite_the_source_article(self):
        note = self.directory / "article.md"
        original = "---\ncustom: keep\n---\n# 原笔记\n"
        note.write_text(original)
        self.cli("build", note, "--out", str(self.directory), success=False)
        self.assertEqual(note.read_text(), original)

    def test_wrong_note_and_changed_input_are_rejected_before_network(self):
        self.cli("build")
        other = self.directory / "other.md"
        other.write_text(self.note.read_text())
        for command in ("upload", "push", "preview"):
            with self.subTest(command=command):
                result = self.cli(command, other, success=False)
                self.assertIn("another note", result.stderr)
        self.note.write_text(self.note.read_text() + "\nchanged\n")
        for command in ("upload", "push", "preview"):
            result = self.cli(command, success=False)
            self.assertIn("build", result.stderr)
        self.assertEqual(self.requests, [])

    def test_doctor_reports_comment_capability(self):
        for health, expected in [({"ok": True}, "not advertised"),
                                 ({"ok": True, "capabilities": ["cover_sheet"]}, "not advertised"),
                                 ({"ok": True, "capabilities": ["cover_sheet", "comment"]}, "ok")]:
            with self.subTest(health=health):
                self.api.health_response = health
                output = self.cli("doctor").stdout
                self.assertIn("server health: ok", output)
                self.assertIn(f"server comment: {expected}", output)
                self.assertIn("doctor: PASS", output)

    def test_comment_precedence_and_flags_on_create_and_update(self):
        config = self.directory / ".config/skills/publish-to-wxmp/config.json"
        config.parent.mkdir(parents=True, exist_ok=True)

        def write_note(comment_line=""):
            self.note.write_text(f"---\nwechat:\n  cover: cover.png\n{comment_line}---\n# 标题\n")

        # 1. Default all (with /health check)
        write_note()
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 1)
            self.assertEqual(payload["only_fans_can_comment"], 0)

        # 2. config.json comment: off overrides default (no /health call)
        config.write_text(json.dumps({"comment": "off"}))
        self.requests.clear()
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([p for p, _ in self.requests], ["/publish", "/publish/update"])
        for _, data in self.requests:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 0)
            self.assertEqual(payload["only_fans_can_comment"], 0)

        # 3. config.json comment: fans overrides default
        config.write_text(json.dumps({"comment": "fans"}))
        self.requests.clear()
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 1)
            self.assertEqual(payload["only_fans_can_comment"], 1)

        # 4. front-matter wechat.comment: all overrides config.json off
        config.write_text(json.dumps({"comment": "off"}))
        write_note("  comment: all\n")
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        self.cli("push")
        self.cli("push", self.note, "--update")
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 1)
            self.assertEqual(payload["only_fans_can_comment"], 0)

        # 5. CLI --comment off overrides front-matter all & config (no /health call)
        self.requests.clear()
        self.cli("push", self.note, "--comment", "off")
        self.cli("push", self.note, "--update", "--comment", "off")
        self.assertEqual([p for p, _ in self.requests], ["/publish", "/publish/update"])
        for _, data in self.requests:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 0)
            self.assertEqual(payload["only_fans_can_comment"], 0)

        # 6. CLI --comment fans overrides default
        config.unlink()
        write_note()
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        self.cli("push", self.note, "--comment", "fans")
        self.cli("push", self.note, "--update", "--comment", "fans")
        self.assertEqual([p for p, _ in self.requests], ["/health", "/publish", "/health", "/publish/update"])
        for _, data in [r for r in self.requests if r[0] != "/health"]:
            payload = json.loads(data)
            self.assertEqual(payload["need_open_comment"], 1)
            self.assertEqual(payload["only_fans_can_comment"], 1)

    def test_comment_enabled_rejected_when_server_lacks_capability(self):
        self.api.health_response = {"ok": True, "capabilities": ["cover_sheet"]}
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        for flags in ((), ("--comment", "all"), ("--update", "--media-id", "existing", "--comment", "fans")):
            with self.subTest(flags=flags):
                failure = self.cli("push", self.note, *flags, success=False)
                self.assertIn("update wxmp-server", failure.stderr)
        self.assertEqual([p for p, _ in self.requests], ["/health", "/health", "/health"])
        self.requests.clear()
        self.cli("push", self.note, "--comment", "off")
        self.cli("push", self.note, "--update", "--media-id", "existing", "--comment", "off")
        self.assertEqual([p for p, _ in self.requests], ["/publish", "/publish/update"])

    def test_invalid_comment_mode_rejected_before_network(self):
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        err = self.cli("push", self.note, "--comment", "yes", success=False).stderr
        self.assertIn("comment", err)
        self.note.write_text("---\nwechat:\n  cover: cover.png\n  comment: true\n---\n# 标题\n")
        self.cli("build")
        self.cli("upload")
        self.requests.clear()
        err = self.cli("push", success=False).stderr
        self.assertIn("comment", err)
        self.assertEqual(self.requests, [])


if __name__ == "__main__":
    unittest.main()
