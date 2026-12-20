"""The user-facing CLI path on every host OS.

CI runs this module alone on `windows-latest`, where the rest of the suite (bash, python3,
gunicorn, POSIX shell stubs, `select` on pipes) cannot run. It therefore uses no symlinks,
no shell scripts and no desktop browser, and it is still reached by `npm test` elsewhere.
"""
import json
import socket
import subprocess
import unittest
import urllib.request
from pathlib import Path

import test_artifacts
from test_rendering import Document

FLOW = "flowchart TD\n image[开始] --> img{发布?}\n img -- 是 --> C[草稿]"


class CrossPlatformTests(test_artifacts.CLIEnvironment):
    def prepare(self):
        """A publishing copy with a wxmp-cover sheet outside its directory, a Mermaid diagram and a nested image."""
        renderer = test_artifacts.ROOT.parent / "wxmp-cover/scripts/render.mjs"
        result = subprocess.run(["node", str(renderer), "--lead", "全平台发布", "--line", "全平台", "--line", "发布",
                                 "--output-dir", str(self.directory / "封面 output")],
                                env=self.env, capture_output=True, text=True, encoding="utf-8", check=True, timeout=60)
        sheet = json.loads(result.stdout)["wechat"]["cover_sheet"]
        self.note = note = self.directory / "notes" / "note.md"
        note.parent.mkdir()
        (note.parent / "img").mkdir()
        (note.parent / "img/nested.png").write_bytes(b"nested-image")
        note.write_text(f"---\nwechat:\n  cover_sheet: {sheet}\n---\n# 全平台发布\n\n```mermaid\n"
                        + FLOW + "\n```\n\n![嵌套](img/nested.png)\n", encoding="utf-8")
        self.install_skill()

    def test_build_upload_and_push_need_no_symlinks_or_posix_tools(self):
        self.prepare()
        self.cli("build")
        latest = self.directory / "state/output/latest"
        self.assertTrue(latest.is_file() and not latest.is_symlink(), "latest must be a plain pointer file")
        run = Path(latest.read_text(encoding="utf-8").strip())
        self.assertEqual(len(list((run / "diagrams").glob("*.png"))), 1)
        self.cli("upload")
        self.cli("push")
        self.assertEqual([path for path, _ in self.requests],
                         ["/publish/img", "/publish/img", "/health", "/publish"])
        payload = json.loads(self.requests[-1][1])
        draft = Document(payload["content"])
        images = [e.attrs["src"] for e in draft.elements if e.tag == "img"]
        self.assertEqual(len(images), 2)
        self.assertTrue(all(src.startswith("https://mmbiz.qpic.cn/") for src in images))
        self.assertIn("cover_sheet_base64", payload)

    def test_preview_serves_diagrams_and_nested_images_without_a_desktop(self):
        self.prepare()
        self.cli("build")
        run = self.run_dir
        diagram = next((run / "diagrams").glob("*.png"))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        process, article = self.start_preview(self.note, port, "--no-open")
        try:
            base = f"http://127.0.0.1:{port}"
            self.assertEqual(article, (run / "article.html").read_text(encoding="utf-8"))
            for served, expected in [("/img/nested.png", b"nested-image"),
                                     (f"/diagrams/{diagram.name}", diagram.read_bytes())]:
                with self.subTest(served=served), urllib.request.urlopen(base + served, timeout=5) as response:
                    self.assertEqual(response.read(), expected)
        finally:
            process.terminate()
            process.communicate(timeout=5)

    def test_doctor_passes_with_a_reachable_server(self):
        self.assertIn("doctor: PASS", self.cli("doctor").stdout)


if __name__ == "__main__":
    unittest.main()
