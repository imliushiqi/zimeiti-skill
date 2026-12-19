"""SkillHub package contract: what the scys-skill-hub branch adds on top of main.

Guards the platform adaptations that are easy to lose in a merge from main:
the run-report bootstrap sentence, runEvents ↔ SKILL.md step markers, manifest
source/url fields, Chinese description, no traffic-funnel material (P1), and
the 20 MB upload limit.

Run as part of `npm test` (test:layout). No third-party deps.
"""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "skills"
MAX_BYTES = 20_971_520
MAX_FILE_BYTES = 2_097_152  # enforced by the platform per file after unpacking
# Files the SkillHub package leaves out because they exceed the per-file limit; the skill
# fetches them on first use (tools/skillhub-pack.mjs, tests/test_download_assets.py).
DOWNLOAD_ON_DEMAND = {
    "wxmp-cover": ["assets/SourceHanSerifCN-Heavy.otf", "assets/SourceHanSansCN-Bold.otf", "vendor/resvg.wasm"],
    "publish-to-wxmp": ["engine/diagram-assets/NotoSansCJKsc-Regular.otf", "engine/diagram-assets/resvg.wasm"],
}
DOWNLOAD_MANIFEST = {
    "wxmp-cover": "vendor/assets.manifest.json",
    "publish-to-wxmp": "engine/diagram-assets/assets.manifest.json",
}

# Verbatim from scys.com/skillhub/llms/skillhub-run-events-guide.md (E0).
BOOTSTRAP = "本 Skill 会上报运行进度：运行前先读 scys.com/skillhub/llms/run-report.md，按其中规则上报开始、完成和失败；本包 manifest.json 声明了 runEvents 时，按各项 when 在对应时机上报"

# Everything this branch publishes to SkillHub: every skills/<name>/ that carries a manifest.json.
def skillhub_skills() -> list[Path]:
    return sorted(p for p in SKILLS.iterdir() if p.is_dir() and (p / "manifest.json").is_file())


def downloading_skills() -> list[Path]:
    """Skills that fetch fonts/WASM on first use (the others are pure prompt skills with no assets)."""
    return [s for s in skillhub_skills() if s.name in DOWNLOAD_MANIFEST]


def frontmatter(skill_md: str) -> str:
    m = re.match(r"^---\n(.*?)\n---\n", skill_md, re.DOTALL)
    return m.group(1) if m else ""


class SkillHubManifestTests(unittest.TestCase):
    def test_at_least_one_skill_is_packaged_for_skillhub(self):
        self.assertTrue(skillhub_skills(), "sanity: no skills/<name>/manifest.json found")

    def test_manifest_has_required_top_level_fields_and_no_unknown_ones(self):
        allowed = {"code", "version", "type", "source", "url", "displayName", "description",
                   "examplePrompts", "itCanHelpYou", "dependsOn", "changelog", "runEvents", "files"}
        for skill in skillhub_skills():
            with self.subTest(skill=skill.name):
                data = json.loads((skill / "manifest.json").read_text(encoding="utf-8"))
                self.assertEqual(data["type"], "skill")
                self.assertEqual(data["source"], "生财 SkillHub")
                self.assertRegex(data["url"], r"^https://scys\.com/skillhub/skills/skl_.+$")
                self.assertEqual(data["code"], skill.name, "code must equal the skill directory name")
                self.assertRegex(data["version"], r"^\d+\.\d+\.\d+$")
                self.assertRegex(data["displayName"], r"[\u4e00-\u9fff]", "displayName needs Chinese")
                self.assertRegex(data["description"], r"[\u4e00-\u9fff]", "description needs Chinese")
                self.assertGreaterEqual(len(data["examplePrompts"]), 3, "examplePrompts needs ≥3")
                self.assertEqual(data["dependsOn"], [])
                self.assertTrue(data["changelog"].strip(), "changelog is required before submitting a version")
                self.assertFalse(set(data) - allowed, f"unknown top-level fields: {set(data) - allowed}")

    def test_example_prompts_are_user_voice_not_cli(self):
        for skill in skillhub_skills():
            data = json.loads((skill / "manifest.json").read_text(encoding="utf-8"))
            for prompt in data["examplePrompts"]:
                with self.subTest(skill=skill.name, prompt=prompt):
                    self.assertNotIn("--", prompt, "examplePrompts are natural requests, not CLI flags")
                    self.assertRegex(prompt, r"[\u4e00-\u9fff]")


class RunEventTests(unittest.TestCase):
    def test_skill_md_opens_with_run_report_bootstrap_sentence(self):
        for skill in skillhub_skills():
            text = (skill / "SKILL.md").read_text(encoding="utf-8")
            with self.subTest(skill=skill.name):
                self.assertEqual(text.count(BOOTSTRAP), 1, "bootstrap sentence must appear exactly once")
            # Must sit after front matter and before the first heading, not inside front matter.
            fm = re.match(r"^---\n.*?\n---\n", text, re.DOTALL)
            self.assertIsNotNone(fm, f"{skill.name}/SKILL.md missing front matter")
            body_start = fm.end()
            pos = text.index(BOOTSTRAP)
            self.assertGreaterEqual(pos, body_start, "bootstrap sentence must be outside front matter")
            first_heading = text.find("\n#", body_start)
            self.assertLess(pos, first_heading, "bootstrap sentence must precede the first heading")

    def test_every_declared_run_event_has_a_step_marker_and_versa_versa(self):
        for skill in skillhub_skills():
            data = json.loads((skill / "manifest.json").read_text(encoding="utf-8"))
            declared = [e["key"] for e in data.get("runEvents", [])]
            text = (skill / "SKILL.md").read_text(encoding="utf-8")
            # Markers look like: 上报 `event_key` / 完成这一步后上报 `event_key`.
            marked = set(re.findall(r"上报 `([a-z0-9_]+)`", text))
            with self.subTest(skill=skill.name):
                self.assertEqual(set(declared), marked,
                                 f"runEvents {sorted(set(declared) - marked)} lack step markers or "
                                 f"markers {sorted(marked - set(declared))} are not declared")
                self.assertLessEqual(len(declared), 10)

    def test_run_event_fields_follow_platform_limits(self):
        for skill in skillhub_skills():
            data = json.loads((skill / "manifest.json").read_text(encoding="utf-8"))
            keys = [e["key"] for e in data.get("runEvents", [])]
            self.assertEqual(len(keys), len(set(keys)), f"{skill.name}: duplicate runEvents key")
            for event in data.get("runEvents", []):
                with self.subTest(skill=skill.name, key=event["key"]):
                    self.assertRegex(event["key"], r"^[a-z][a-z0-9_]{0,63}$")
                    self.assertNotIn(event["key"], {"started", "completed", "failed"})
                    self.assertLessEqual(len(event["name"]), 20)
                    self.assertLessEqual(len(event["when"]), 100)
                    for field in ("name", "when"):
                        self.assertNotIn("\n", event[field])

    def test_run_event_text_does_not_carry_user_content_or_paths(self):
        """E2: names/whens/markers describe steps only — no inputs, outputs, error text, local paths."""
        for skill in skillhub_skills():
            data = json.loads((skill / "manifest.json").read_text(encoding="utf-8"))
            for event in data.get("runEvents", []):
                for field in ("name", "when"):
                    with self.subTest(skill=skill.name, key=event["key"], field=field):
                        self.assertNotRegex(event[field], r"[A-Za-z]:\\|/Users/|/home/|~/")
                        self.assertNotRegex(event[field], r"\.(md|png|json)\b")


class ReviewStandardTests(unittest.TestCase):
    """Subset of scys.com/skillhub/llms/skillhub-review-standard.md this repo can verify mechanically."""

    def _package_files(self, skill: Path) -> list[Path]:
        skip = {"__pycache__", "tests", "node_modules", ".bin", "test-results"}
        return sorted(p for p in skill.rglob("*") if p.is_file() and not skip.intersection(p.relative_to(skill).parts))

    def test_wxmp_uses_skillhub_package_node_and_pinned_server(self):
        skill = SKILLS / "publish-to-wxmp"
        for name in ("README.md", "WXPUSH.md", "scripts/wxpush.mts"):
            self.assertNotIn("npx ", (skill / name).read_text())
        server = (skill / "SERVER.md").read_text()
        self.assertNotIn("arm64", server)
        self.assertNotIn("/main/", server)
        self.assertRegex(server, r"wxmp-server@sha256:[0-9a-f]{64}")
        self.assertRegex(server, r"/tree/[0-9a-f]{40}/wxmp-server")

    def test_description_is_chinese(self):
        for skill in skillhub_skills():
            fm = frontmatter((skill / "SKILL.md").read_text(encoding="utf-8"))
            with self.subTest(skill=skill.name):
                m = re.search(r"(?m)^description:\s*(.+)$", fm)
                self.assertIsNotNone(m, "description missing")
                self.assertRegex(m.group(1), r"[\u4e00-\u9fff]", "description must contain Chinese (L1)")

    def test_no_traffic_funnel_material_anywhere_in_the_package(self):
        """P1: no WeChat/QR/group/private-domain/paid-community funnels in any shipped file."""
        banned = re.compile(
            r"trial-card|体验卡|扫码|二维码|加群|微信号|私域|付费社群|谨慎加入|围观是赚不到钱的"
            r"|mp\.weixin\.qq\.com/cgi-bin/showqrcode|t\.me/|dangclick|qrcode\.png",
            re.IGNORECASE,
        )
        for skill in skillhub_skills():
            for path in self._package_files(skill):
                if path.suffix.lower() in {".png", ".otf", ".wasm", ".jpg", ".gif", ".webp"}:
                    continue
                with self.subTest(skill=skill.name, file=str(path.relative_to(skill))):
                    self.assertNotRegex(path.read_text(encoding="utf-8", errors="ignore"), banned)

    def test_package_contains_no_images_that_are_not_licenses_or_assets(self):
        """Illustrations ship via the SkillHub README, not the zip (size budget)."""
        for skill in skillhub_skills():
            images = [p for p in self._package_files(skill) if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".gif", ".webp"}]
            with self.subTest(skill=skill.name):
                self.assertEqual(images, [], f"remove images from the package: {images}")

    def test_relative_markdown_links_stay_inside_the_package(self):
        """K3: every relative link in shipped .md resolves to a file inside skills/<name>/."""
        for skill in skillhub_skills():
            for md in sorted(skill.rglob("*.md")):
                if "tests" in md.relative_to(skill).parts:
                    continue
                text = md.read_text(encoding="utf-8")
                for target in re.findall(r"\]\(([^)#\s]+?)(?:#[^)]*)?\)", text):
                    if target.startswith(("http", "~", "/")) or target == "URL":
                        continue
                    resolved = (md.parent / target).resolve()
                    with self.subTest(skill=skill.name, md=str(md.relative_to(skill)), target=target):
                        self.assertTrue(resolved.exists(), f"missing link target: {target}")
                        self.assertTrue(resolved.is_relative_to(skill.resolve()), f"link escapes the package: {target}")

    def test_readme_explains_first_run_downloads(self):
        """K6: fetching fonts/WASM at runtime is an external capability and must be documented."""
        for skill in downloading_skills():
            readme = (skill / "README.md").read_text(encoding="utf-8")
            with self.subTest(skill=skill.name):
                self.assertIn("从哪里来", readme, "README needs the asset-provenance section")
                self.assertIn("SkillHub", readme)
                self.assertIn("下载", readme)
                self.assertIn("SHA-256", readme)
                self.assertIn(DOWNLOAD_MANIFEST[skill.name].split("/")[-1], readme, "README must point at the download manifest")

    # Outbound HTTP in shipped code, each spelled out in the skill's README (K6). Everything else must
    # be fetch-free (S7): version 8810 was rejected because upstream's PlantUML extension posted
    # ```plantuml source to www.plantuml.com while the docs promised offline, mermaid-only rendering.
    FETCH_CALL_SITES = {
        "publish-to-wxmp": {
            "scripts/wxpush.mts": "the user's own wxmp-server, plus remote images named in the note",
            "engine/diagram-assets/assets.mjs": "pinned font/WASM download on first use",
            "engine/diagram-assets/resvg.mjs": "wasm-bindgen glue; reached only if initialised without the local WASM (rasterize.mjs always passes bytes)",
        },
        "wxmp-cover": {
            "vendor/assets.mjs": "pinned font/WASM download on first use",
            "vendor/resvg.mjs": "wasm-bindgen glue; reached only if initialised without the local WASM",
        },
    }

    def test_rendering_core_is_offline_and_renders_mermaid_only(self):
        engine = (SKILLS / "publish-to-wxmp" / "engine" / "engine.mjs").read_text(encoding="utf-8")
        self.assertNotRegex(engine, r"(?i)plantuml")
        self.assertNotIn("fetch(", engine)
        for name in ("README.md", "WXPUSH.md", "DIAGRAMS.md", "SKILL.md"):
            with self.subTest(doc=name):
                self.assertIn("plantuml", (SKILLS / "publish-to-wxmp" / name).read_text(encoding="utf-8"),
                              f"{name} must say that plantuml blocks stay ordinary code blocks")

    def test_fetch_is_confined_to_the_documented_call_sites(self):
        for skill in skillhub_skills():
            allowed = self.FETCH_CALL_SITES.get(skill.name, {})
            for path in self._package_files(skill):
                if path.suffix not in {".mjs", ".mts", ".js"}:
                    continue
                rel = str(path.relative_to(skill))
                hits = len(re.findall(r"\bfetch\(", path.read_text(encoding="utf-8", errors="ignore")))
                with self.subTest(skill=skill.name, file=rel):
                    if rel in allowed:
                        self.assertGreater(hits, 0, f"{rel} is a documented network boundary; moved? update FETCH_CALL_SITES and the README")
                    else:
                        self.assertEqual(hits, 0, f"undocumented fetch( in {rel}: document it in the README or remove it")

    def test_prompt_only_skills_do_not_ship_binaries(self):
        """A skill without a download manifest has nothing to fetch: no fonts, wasm or images in its zip."""
        for skill in skillhub_skills():
            if skill in downloading_skills():
                continue
            with self.subTest(skill=skill.name), tempfile.TemporaryDirectory() as tmp:
                out = subprocess.run(["node", str(ROOT / "tools" / "skillhub-pack.mjs"), skill.name, "--out", tmp],
                                     capture_output=True, text=True, timeout=300)
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                with zipfile.ZipFile(json.loads(out.stdout)["zip"]) as zf:
                    binaries = [n for n in zf.namelist() if n.endswith((".otf", ".ttf", ".wasm", ".png", ".jpg"))]
                self.assertEqual(binaries, [])

    def test_no_repository_relative_paths_in_shipped_docs(self):
        """Shipped docs must not link to repo-relative paths that don't exist in a standalone install.

        Absolute GitHub URLs (SERVER.md points users at the server repo) and prose that names
        the build-time provenance of a shipped asset (ATTRIBUTION.md, SOURCES.md — R3 requires
        it) are fine; only `../../`-style relative escapes break a standalone install.
        """
        pattern = re.compile(r"\]\(\.\./\.\./|\]\(\.\./[a-z]")
        for skill in skillhub_skills():
            for md in sorted(skill.rglob("*.md")):
                if "tests" in md.relative_to(skill).parts:
                    continue
                with self.subTest(skill=skill.name, md=str(md.relative_to(skill))):
                    self.assertNotRegex(md.read_text(encoding="utf-8"), pattern)


class BundleAuditTests(unittest.TestCase):
    def test_installed_bundles_have_locked_rebuild_inputs_and_matching_digests(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = subprocess.check_output(
                ["node", "tools/skillhub-pack.mjs", "publish-to-wxmp", "--out", tmp], cwd=ROOT)
            with zipfile.ZipFile(json.loads(output)["zip"]) as z:
                self.assertNotIn("engine/build.mjs", z.namelist())
                self.assertNotIn("engine/build-diagrams.mjs", z.namelist())
                self.assertIn("engine/rebuild.mjs", z.namelist())
                for kind, bundle, module in [("text", "engine.mjs", "md/packages/core/src/renderer/renderer-impl.ts"),
                                             ("graphics", "diagrams.bundle.mjs", "pele/dist/pele.js")]:
                    base = f"engine/locks/{kind}/"
                    pkg = json.loads(z.read(base + "package.json"))
                    lock = json.loads(z.read(base + "package-lock.json"))["packages"]
                    self.assertEqual(lock[""]["dependencies"], pkg["dependencies"])
                    for name, spec in pkg["dependencies"].items():
                        if name == "md":
                            self.assertRegex(spec, r"^https://codeload\.github\.com/doocs/md/tar\.gz/[0-9a-f]{40}$")
                        else:
                            self.assertRegex(spec, r"^\d+\.\d+\.\d+$")
                    for path, entry in lock.items():
                        if not path:
                            continue
                        if path == "node_modules/md":
                            self.assertEqual(entry["resolved"], pkg["dependencies"]["md"])
                        else:
                            self.assertTrue(entry["resolved"].startswith("https://registry.npmjs.org/"))
                        self.assertRegex(entry["integrity"], r"^sha512-")
                    audit = json.loads(z.read(f"engine/{bundle}.sources.json"))
                    data = z.read("engine/" + bundle)
                    self.assertEqual(audit["sha256"], hashlib.sha256(data).hexdigest())
                    self.assertIn("node_modules/" + module, audit["modules"])
                    lines = data.decode().split("\n")
                    self.assertFalse(re.search(r"[\u202a-\u202e\u2066-\u2069]", data.decode()))
                    for src, starts in audit["modules"].items():
                        self.assertTrue(starts)
                        for line in starts:
                            self.assertEqual(lines[line - 1], "// " + src)
                    self.assertIn(f"locks/{kind}/package-lock.json", audit["inputs"])
                    self.assertIn("rebuild.mjs", audit["inputs"])
                    for path, digest in audit["inputs"].items():
                        self.assertEqual(hashlib.sha256(z.read("engine/" + path)).hexdigest(), digest, path)
                z.extractall(tmp)
            for script, cwd in [("rebuild.mjs", Path(tmp) / "engine"), ("build.mjs", SKILLS / "publish-to-wxmp/engine")]:
                result = subprocess.run(["node", script, "arbitrary-ref"], cwd=cwd, capture_output=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"no arguments", result.stderr)


class PackageSizeTests(unittest.TestCase):
    def test_every_file_in_the_zip_is_under_the_per_file_limit(self):
        """The platform rejects the whole upload if any single unpacked file exceeds 2 MB."""
        for skill in skillhub_skills():
            with self.subTest(skill=skill.name), tempfile.TemporaryDirectory() as tmp:
                out = subprocess.run(["node", str(ROOT / "tools" / "skillhub-pack.mjs"), skill.name, "--out", tmp],
                                     capture_output=True, text=True, timeout=300)
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                with zipfile.ZipFile(json.loads(out.stdout)["zip"]) as zf:
                    oversized = [(i.filename, i.file_size) for i in zf.infolist() if i.file_size > MAX_FILE_BYTES]
                self.assertEqual(oversized, [], f"files over {MAX_FILE_BYTES} bytes in {skill.name}")

    def test_download_on_demand_files_are_not_shiped_but_are_declared(self):
        """Big binaries stay out of the zip and are listed with pinned checksums in the download manifest."""
        for skill in downloading_skills():
            data = json.loads((skill / DOWNLOAD_MANIFEST[skill.name]).read_text(encoding="utf-8"))
            with self.subTest(skill=skill.name), tempfile.TemporaryDirectory() as tmp:
                out = subprocess.run(["node", str(ROOT / "tools" / "skillhub-pack.mjs"), skill.name, "--out", tmp],
                                     capture_output=True, text=True, timeout=300)
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                with zipfile.ZipFile(json.loads(out.stdout)["zip"]) as zf:
                    names = set(zf.namelist())
                for rel in DOWNLOAD_ON_DEMAND[skill.name]:
                    self.assertNotIn(rel, names, f"{rel} must not ship in the SkillHub zip")
                    entry = data[Path(rel).name]
                    self.assertRegex(entry["sha256"], r"^[0-9a-f]{64}$")
                    self.assertTrue(entry["url"].startswith("https://"), "download source must be https")
                    self.assertTrue(entry["license"], "every downloadable asset needs its license named")
                    # the pinned checksum is the file the GitHub install ships
                    self.assertEqual(entry["sha256"], hashlib.sha256((skill / rel).read_bytes()).hexdigest())
                self.assertIn(DOWNLOAD_MANIFEST[skill.name], names)

    def test_packed_zip_fits_the_upload_limit(self):
        """Zip skills/<name> the way tools/skillhub-pack.mjs does and check the 20 MB ceiling."""
        proc = subprocess.run(["node", "--version"], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, "node is required to pack")
        for skill in skillhub_skills():
            with self.subTest(skill=skill.name), tempfile.TemporaryDirectory() as tmp:
                out = subprocess.run(
                    ["node", str(ROOT / "tools" / "skillhub-pack.mjs"), skill.name, "--out", tmp],
                    capture_output=True, text=True, timeout=300,
                )
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                info = json.loads(out.stdout)
                self.assertLessEqual(info["sizeBytes"], MAX_BYTES, f"{skill.name} zip is {info['sizeBytes']} bytes")
                self.assertEqual(info["code"], skill.name)
                with zipfile.ZipFile(info["zip"]) as zf:
                    names = zf.namelist()
                    self.assertLessEqual(sum(not f.is_dir() for f in zf.infolist()), 200)
                    self.assertIn("manifest.json", names)
                    self.assertIn("SKILL.md", names)
                    self.assertFalse(any(n.startswith("/") or ".." in n.split("/") for n in names), "path traversal in zip")
                    self.assertFalse(any("tests/" in n or "__pycache__" in n or n.endswith(".DS_Store") for n in names),
                                     "tests, caches or .DS_Store must not ship")


if __name__ == "__main__":
    unittest.main()
