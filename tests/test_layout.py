"""Layout integrity: paths referenced by CI/compose/docs must exist.

Guards against directory renames that grep misses (e.g. `server/` -> `wxmp-server/`
broke the workflow, Dockerfile context and docs links). If this test fails,
a referenced path no longer exists — fix the reference, not the test.

Run as part of `npm test` (test:layout). No third-party deps.
"""
from __future__ import annotations

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class LayoutIntegrityTests(unittest.TestCase):
    def test_installable_wxmp_skills_ship_the_same_raster_runtime(self):
        diagram = ROOT / "skills/publish-to-wxmp/engine/diagram-assets"
        cover = ROOT / "skills/wxmp-cover/vendor"
        source = ROOT / "tools/wxmp-graphics/rasterize.mjs"
        for name in ("rasterize.mjs", "resvg.mjs", "resvg.wasm"):
            with self.subTest(name=name):
                copies = [diagram / name, cover / name]
                if name == source.name:
                    copies.append(source)
                for asset in copies:
                    self.assertTrue(asset.is_file() and not asset.is_symlink(), f"missing standalone file: {asset}")
                digests = {hashlib.sha256(asset.read_bytes()).hexdigest() for asset in copies}
                self.assertEqual(len(digests), 1, "raster runtime differs; run npm run build:wxmp-graphics")

    def test_workflow_path_references_exist(self):
        """Every bare `dir/` token or `context:`/`discover -s` value in the workflow exists."""
        text = (ROOT / ".github" / "workflows" / "docker.yml").read_text(encoding="utf-8")
        refs = re.findall(r"context:\s*(\S+)", text)
        refs += re.findall(r"discover -s (\S+)", text)
        refs += re.findall(r"workdir:\s*(\S+)", text)
        # `paths:` holds one or many quoted globs; strip quotes and the trailing glob before checking
        refs += [re.sub(r"/\*+$", "", entry.strip().strip('\"'))
                 for group in re.findall(r"paths: \[([^\]]+)\]", text)
                 for entry in group.split(",") if entry.strip()]
        for ref in refs:
            self.assertTrue((ROOT / ref).exists(), f"workflow references missing path: {ref}")

    def test_compose_build_context_exists(self):
        compose = (ROOT / "wxmp-server" / "docker-compose.yml").read_text(encoding="utf-8")
        for ref in re.findall(r"build:\s*(\S+)", compose):
            self.assertTrue((ROOT / "wxmp-server" / ref).exists(),
                            f"compose build context missing: {ref}")

    def test_publish_to_skills_ship_and_reference_shared_rules(self):
        source = ROOT / "docs/publish-to-rules.md"
        self.assertTrue(source.is_file() and not source.is_symlink(), f"missing shared rules doc: {source}")
        source_digest = hashlib.sha256(source.read_bytes()).hexdigest()

        source_text = source.read_text(encoding="utf-8")
        source_headings = {
            re.sub(r"\s+", "-", m.group(1).strip().lower())
            for m in re.finditer(r"^#{1,6}\s+(.+)$", source_text, re.MULTILINE)
        }

        publish_skills = sorted(p for p in (ROOT / "skills").glob("publish-to-*") if p.is_dir())
        self.assertTrue(publish_skills, "sanity: no publish-to-* skills found")

        for skill_dir in publish_skills:
            with self.subTest(skill=skill_dir.name):
                bundled = skill_dir / "PUBLISH-RULES.md"
                self.assertTrue(bundled.is_file() and not bundled.is_symlink(), f"missing standalone file: {bundled}")
                self.assertEqual(
                    hashlib.sha256(bundled.read_bytes()).hexdigest(),
                    source_digest,
                    f"{bundled.relative_to(ROOT)} drifted from docs/publish-to-rules.md",
                )
                skill_md = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
                self.assertIn("PUBLISH-RULES.md", skill_md, f"{skill_dir.name}/SKILL.md must reference PUBLISH-RULES.md")
                for anchor in re.findall(r"\]\(PUBLISH-RULES\.md#([^)]+)\)", skill_md):
                    self.assertIn(
                        anchor.lower(),
                        source_headings,
                        f"{skill_dir.name}/SKILL.md links to missing PUBLISH-RULES.md anchor: #{anchor}",
                    )
                self.assertFalse((skill_dir / "REDACTION.md").exists(), f"stale REDACTION.md in {skill_dir.name}")

        self.assertFalse((ROOT / "docs/publication-redaction.md").exists(), "stale docs/publication-redaction.md")

    def test_all_skills_disable_model_invocation(self):
        skills = sorted(p for p in (ROOT / "skills").iterdir() if p.is_dir())
        self.assertTrue(skills, "sanity: no skills found")
        for skill_dir in skills:
            with self.subTest(skill=skill_dir.name):
                skill_md = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
                frontmatter = re.match(r"^---\n(.*?)\n---\n", skill_md, re.DOTALL)
                self.assertIsNotNone(frontmatter, f"{skill_dir.name}/SKILL.md missing YAML frontmatter")
                self.assertRegex(
                    frontmatter.group(1),
                    r"(?m)^disable-model-invocation:\s*true\s*$",
                    f"{skill_dir.name}/SKILL.md must set disable-model-invocation: true",
                )

    def test_manual_skills_document_slash_invocation(self):
        """Skills with disable-model-invocation: true must document /skill-name prompt usage."""
        root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("disable-model-invocation: true", root_readme)
        self.assertNotRegex(
            root_readme,
            r"(?m)^> /\S.*\n> /\S",
            "README.md has adjacent > /... lines that collapse in GFM",
        )

        skills = sorted(p for p in (ROOT / "skills").iterdir() if p.is_dir())
        for skill_dir in skills:
            name = skill_dir.name
            with self.subTest(skill=name):
                self.assertIn(f"/{name} ", root_readme, f"README.md must show /{name} <prompt> example")

                readme = (skill_dir / "README.md").read_text(encoding="utf-8")
                self.assertIn(f"/{name} ", readme, f"{name}/README.md must show /{name} <prompt> example")
                self.assertNotRegex(
                    readme,
                    rf"用\s+`?{re.escape(name)}`?",
                    f"{name}/README.md must not instruct triggering via natural-language '用 {name}'",
                )
                self.assertNotRegex(
                    readme,
                    r"(?m)^> /\S.*\n> /\S",
                    f"{name}/README.md has adjacent > /... lines that collapse in GFM",
                )

                skill_md = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
                body = re.sub(r"^---\n.*?\n---\n+", "", skill_md, count=1, flags=re.DOTALL)
                self.assertTrue(body.startswith("# "), f"{name}/SKILL.md must start with an H1 heading after frontmatter")
                self.assertIn(f"/{name}", body, f"{name}/SKILL.md must document /{name} invocation")

    def test_wxmp_cover_workflow_contract(self):
        skill_dir = ROOT / "skills/wxmp-cover"
        skill_md = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
        readme = (skill_dir / "README.md").read_text(encoding="utf-8")

        # Must no longer auto-render without waiting when only an article is provided
        self.assertNotIn("直接用首选出图，不等选择", skill_md)
        self.assertNotIn("直接用首选出图", readme)

        # Must cover config-driven mode resolution, intended title check + preview-on-fail,
        # and article core-intent analysis + ranked suggestions with rationale + wait for user choice.
        for token in ("--resolve", "--preview-on-fail", "--check", "意向标题", "预览图", "核心意图", "建议理由"):
            self.assertIn(token, skill_md, f"wxmp-cover/SKILL.md missing workflow requirement: {token}")
        for token in ("--resolve", "--preview-on-fail", "--check"):
            self.assertIn(token, readme, f"wxmp-cover/README.md missing CLI documentation: {token}")

    def test_wxmp_runtime_network_contract(self):
        skill = ROOT / "skills/publish-to-wxmp"
        cli = skill / "scripts/wxpush.mts"
        self.assertEqual(cli.read_text().splitlines()[0], "#!/usr/bin/env node")
        readme = (skill / "README.md").read_text()
        for item in ("www.plantuml.com", "api_base", "远程图片", "127.0.0.1", "微信 CDN"):
            self.assertIn(item, readme)
        # Review new fetch sites against the README. resvg's URL fallback is
        # bundled but unused: rasterize.mjs passes local WASM bytes.
        calls = {}
        for path in skill.rglob("*"):
            if path.suffix not in (".mjs", ".mts", ".js") or {"tests", "node_modules"} & set(path.parts):
                continue
            count = len(re.findall(r"\bfetch\s*\(", path.read_text()))
            if count:
                calls[path.relative_to(skill).as_posix()] = count
        self.assertEqual(calls, {"scripts/wxpush.mts": 5, "engine/engine.mjs": 1,
                                 "engine/diagram-assets/resvg.mjs": 1})

    def test_docs_markdown_links_resolve(self):
        """Relative markdown links and section anchors in repo docs/skills resolve."""
        skip = {"node_modules", ".git", ".venv", "__pycache__", "test-results", ".bin"}
        docs = [
            ROOT / "AGENTS.md",
            ROOT / "README.md",
            *sorted((ROOT / "docs").glob("*.md")),
            *sorted(
                p for p in (ROOT / "skills").rglob("*.md")
                if not skip.intersection(p.relative_to(ROOT).parts)
            ),
        ]
        heading_cache: dict[Path, set[str]] = {}

        def headings_for(path: Path) -> set[str]:
            if path not in heading_cache:
                content = path.read_text(encoding="utf-8")
                slugs: set[str] = set()
                for m in re.finditer(r"^#{1,6}\s+(.+)$", content, re.MULTILINE):
                    raw = m.group(1).strip().lower()
                    slugs.add(re.sub(r"\s+", "-", raw))
                    slugs.add(re.sub(r"[^\w\u4e00-\u9fff -]", "", raw).replace(" ", "-"))
                heading_cache[path] = slugs
            return heading_cache[path]

        for doc in docs:
            text = doc.read_text(encoding="utf-8")
            for target, anchor in re.findall(r"\]\(([^)#?]+?\.md)(?:#([^)]*))?\)", text):
                if target.startswith(("http", "~", "/")):
                    continue
                resolved = (doc.parent / target).resolve()
                if doc.is_relative_to(ROOT / "skills"):
                    package = ROOT / "skills" / doc.relative_to(ROOT / "skills").parts[0]
                    self.assertTrue(resolved.is_relative_to(package),
                                    f"{doc.relative_to(ROOT)} links outside standalone skill: {target}")
                self.assertTrue(
                    resolved.exists(),
                    f"{doc.relative_to(ROOT)} links to missing file: {target}",
                )
                if anchor:
                    self.assertIn(
                        anchor.lower(),
                        headings_for(resolved),
                        f"{doc.relative_to(ROOT)} links to missing anchor {target}#{anchor}",
                    )

    def test_every_skill_in_the_repo_is_one_we_maintain(self):
        """Each SKILL.md in the tree lives in skills/<name>/, and no installer lock is tracked."""
        skip = {"node_modules", ".git", ".venv", "__pycache__", "test-results"}
        outside = [
            path.relative_to(ROOT).as_posix()
            for path in ROOT.glob("**/SKILL.md")
            if not skip.intersection(path.relative_to(ROOT).parts)
            and path.parent.parent != ROOT / "skills"
        ]
        self.assertEqual(outside, [], "SKILL.md outside skills/<name>/; install third-party skills globally")

        locks = [
            path.relative_to(ROOT).as_posix()
            for path in ROOT.glob("**/skills-lock.json")
            if not skip.intersection(path.relative_to(ROOT).parts)
        ]
        self.assertEqual(locks, [], "skills-lock.json records project-installed third-party skills")

    def test_workflow_image_name_is_fully_qualified(self):
        text = (ROOT / ".github" / "workflows" / "docker.yml").read_text(encoding="utf-8")
        m = re.search(r"IMAGE:\s*(\S+)", text)
        self.assertIsNotNone(m, "IMAGE env not found in workflow")
        self.assertRegex(m.group(1), r"^[\w.-]+/[\w.-]+$",
                         "image name must be owner/name (bare name gets ghcr.io/<name> -> 400)")

    def test_workflow_runs_the_local_test_command(self):
        """CI must not duplicate test invocation; it runs npm run test:server."""
        text = (ROOT / ".github" / "workflows" / "docker.yml").read_text(encoding="utf-8")
        self.assertIn("npm run test:server", text,
                      "workflow should run `npm run test:server`, not a hand-rolled unittest command")
        self.assertNotIn("unittest discover -s wxmp-server", text)

    def test_compose_image_matches_workflow(self):
        compose = (ROOT / "wxmp-server" / "docker-compose.yml").read_text(encoding="utf-8")
        workflow = (ROOT / ".github" / "workflows" / "docker.yml").read_text(encoding="utf-8")
        compose_image = re.search(r"image:\s*(\S+)", compose).group(1).rsplit(":", 1)[0]
        workflow_image = re.search(r"IMAGE:\s*(\S+)", workflow).group(1)
        self.assertEqual(compose_image, f"ghcr.io/{workflow_image}",
                         "deploy image and CI image drifted apart")

    def test_npm_test_covers_all_python_test_dirs(self):
        """Every directory containing python tests is reachable from npm test."""
        pkg = (ROOT / "package.json").read_text(encoding="utf-8")
        wired = set(re.findall(r"discover -s ([\w./-]+)", pkg))
        runners = [p for p in ROOT.glob("**/run-tests.sh") if "node_modules" not in p.parts]
        for r in runners:
            for d in re.findall(r"discover -s \"?\$?\{?DIR\}?/([\w./-]+)", r.read_text(encoding="utf-8")):
                wired.add((r.parent / d).relative_to(ROOT).as_posix())
            wired.update(re.findall(r"discover -s ([\w./-]+)", r.read_text(encoding="utf-8")))
        test_dirs = {p.parent.relative_to(ROOT).as_posix()
                     for p in ROOT.glob("**/test_*.py") if "node_modules" not in p.parts and ".venv" not in p.parts}
        self.assertTrue(test_dirs, "sanity: no python tests found")
        for d in sorted(test_dirs):
            self.assertIn(d, wired, f"test dir '{d}' is not run by any npm script or runner")


if __name__ == "__main__":
    unittest.main()
