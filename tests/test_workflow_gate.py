"""Build gate for the docker workflow: the image is built ONLY when wxmp-server changed.

Tests the workflow file at its two public seams:

1. the trigger config (`on.push.paths`) — what reaches the workflow at all;
2. the gate script embedded in the `build` job — run against real throwaway
   git histories for every event kind the workflow accepts.

GitHub does not evaluate `paths` for tag pushes, which is why the tag case
needs the in-job gate. No third-party deps; runs under `npm test` (test:layout).
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "docker.yml"

GATE_START = "# build-gate:begin"
GATE_END = "# build-gate:end"


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def make_repo(root: Path) -> None:
    """Turn an empty directory into a git repo holding wxmp-server/ and docs/."""
    git(root, "init", "-q")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "test")
    git(root, "config", "commit.gpgsign", "false")
    (root / "wxmp-server").mkdir()
    (root / "docs").mkdir()


def commit(root: Path, relpath: str, content: str) -> None:
    (root / relpath).write_text(content, encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", f"touch {relpath}")


def tag(root: Path, name: str, rev: str = "HEAD") -> None:
    git(root, "tag", name, rev)


def workflow_text() -> str:
    return WORKFLOW.read_text(encoding="utf-8")


class TriggerConfigTests(unittest.TestCase):
    """Seam 1: `on.push` — what can start the workflow at all."""

    def test_only_server_changes_start_a_branch_push_run(self):
        """Branch pushes trigger on wxmp-server/** and nothing else.

        tests/, package.json and the workflow file used to trigger builds that
        republished `latest` without any server change (9 of the last 12 runs).
        """
        text = workflow_text()
        m = re.search(r"^  push:\n(?:    .*\n)+", text, re.MULTILINE)
        self.assertIsNotNone(m, "workflow must have an `on.push` block")
        push = m.group(0)
        paths = re.search(r"paths:\s*\[([^\]]*)\]", push)
        self.assertIsNotNone(paths, "on.push must keep a `paths:` filter")
        entries = [e.strip().strip('"').strip("'") for e in paths.group(1).split(",") if e.strip()]
        self.assertEqual(entries, ["wxmp-server/**"])

    def test_manual_dispatch_still_starts_the_workflow(self):
        """workflow_dispatch is the operator's rescue channel and must stay."""
        self.assertRegex(workflow_text(), r"(?m)^  workflow_dispatch:\s*$")


class TagGateTests(unittest.TestCase):
    """Seam 2: the embedded gate — on a tag push, build iff wxmp-server changed
    since the previous v* tag by ancestry."""

    def setUp(self) -> None:
        text = workflow_text()
        start, end = text.find(GATE_START), text.find(GATE_END)
        self.assertTrue(start != -1 and end > start,
                        "docker.yml must embed the build gate between build-gate:begin/end markers")
        self.gate = text[start + len(GATE_START):end]

    def run_gate(self, root: Path, ref_type: str, ref_name: str, event: str = "push") -> str:
        """Run the embedded gate inside `root`; return its decision as written to GITHUB_OUTPUT.

        Reads the decision rather than the exit code, so a crashing script can never
        pass for a deliberate "don't build".
        """
        with tempfile.TemporaryDirectory() as out_dir:
            output = Path(out_dir) / "output.txt"
            env = dict(os.environ, GITHUB_OUTPUT=str(output))
            env["GITHUB_REF_TYPE"] = ref_type
            env["GITHUB_REF_NAME"] = ref_name
            env["GITHUB_EVENT_NAME"] = event
            proc = subprocess.run(["bash", "-c", self.gate], cwd=root, capture_output=True, text=True, env=env)
            self.assertEqual(proc.returncode, 0, f"gate crashed:\n{proc.stderr}")
            self.assertTrue(output.exists(), f"gate wrote no decision:\n{proc.stderr}")
            return output.read_text(encoding="utf-8").strip()

    def test_builds_when_server_changed_since_previous_tag(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            make_repo(root)
            commit(root, "wxmp-server/a.py", "v1")
            tag(root, "v1.0.0")
            commit(root, "wxmp-server/a.py", "v2")
            tag(root, "v1.1.0")
            self.assertEqual(self.run_gate(root, "tag", "v1.1.0"), "build=true")

    def test_skips_when_only_docs_changed_since_previous_tag(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            make_repo(root)
            commit(root, "wxmp-server/a.py", "v1")
            tag(root, "v1.0.0")
            commit(root, "docs/d.md", "only docs")
            tag(root, "v1.1.0")
            self.assertEqual(self.run_gate(root, "tag", "v1.1.0"), "build=false")

    def test_manual_dispatch_always_builds(self):
        """Operator intent outranks the gate: a rescue rebuild must never be skipped."""
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            make_repo(root)
            commit(root, "docs/d.md", "docs only, no server change at all")
            tag(root, "v1.0.0")
            commit(root, "docs/d.md", "still docs")
            self.assertEqual(self.run_gate(root, "tag", "v1.1.0", event="workflow_dispatch"), "build=true")

    def test_branch_push_builds(self):
        """Branch pushes already passed the workflow-level `paths` filter; the gate defers to it."""
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            make_repo(root)
            commit(root, "docs/d.md", "docs only")
            tag(root, "v1.0.0")
            commit(root, "docs/d.md", "still docs")
            self.assertEqual(self.run_gate(root, "branch", "main"), "build=true")

    def test_first_ever_tag_builds(self):
        """No previous v* tag: nothing to compare against, so the first release must publish."""
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            make_repo(root)
            commit(root, "docs/d.md", "docs only")
            self.assertEqual(self.run_gate(root, "tag", "v1.0.0"), "build=true")


if __name__ == "__main__":
    unittest.main()
