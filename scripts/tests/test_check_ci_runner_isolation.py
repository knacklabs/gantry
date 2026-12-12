"""Command-boundary proof for the generated-nightly-permissions fix."""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check_ci_runner_isolation.py"


class WorkflowPermissionTests(unittest.TestCase):
    def run_check(self, workflows: dict[str, str]) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").mkdir()
            shutil.copy2(SCRIPT, root / "scripts" / SCRIPT.name)
            workflow_dir = root / ".github" / "workflows"
            workflow_dir.mkdir(parents=True)
            # Keep the independent model-secret rule satisfied in each case.
            (workflow_dir / "model.yml").write_text(
                "permissions: {}\njobs:\n  model:\n    runs-on: ubuntu-latest\n"
                "    steps:\n      - run: |\n"
                '          if [ -z "$E2E_MODEL_API_KEY" ]; then\n'
                "            exit 0\n          fi\n"
                "        env:\n          E2E_MODEL_API_KEY: ${{ secrets.MODEL_KEY }}\n",
                encoding="utf-8",
            )
            for name, text in workflows.items():
                (workflow_dir / name).write_text(text, encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(root / "scripts" / SCRIPT.name)],
                capture_output=True, text=True, timeout=15, check=False,
            )

    def test_repository_workflows_pass(self) -> None:
        workflows = {
            path.name: path.read_text(encoding="utf-8")
            for path in (ROOT / ".github" / "workflows").iterdir()
            if path.suffix in {".yml", ".yaml"}
        }
        result = self.run_check(workflows)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("CI runner isolation check passed.", result.stdout)

    def test_each_job_requires_only_its_needed_permissions(self) -> None:
        cases = [
            ("inherited read", "permissions:\n  contents: read\n", "", "", True),
            ("explicit job", "", "    permissions:\n      contents: read\n", "", True),
            ("empty job", "", "    permissions: {}\n", "", True),
            ("no default", "", "", "", False),
            ("second job uses default", "", "    permissions: {}\n", "  other:\n    runs-on: ubuntu-latest\n", False),
            ("override adds write", "permissions:\n  contents: read\n", "    permissions:\n      contents: read\n      issues: write\n", "", False),
            ("override widens contents", "permissions: {}\n", "    permissions:\n      contents: write\n", "", False),
            ("unneeded read scope", "permissions:\n  contents: read\n  issues: read\n", "", "", False),
            ("all reads", "permissions: read-all\n", "", "", False),
            ("all writes", "permissions: write-all\n", "", "", False),
            ("inline extra scope", "permissions:\n  contents: read\n", "    permissions: {contents: read, id-token: write}\n", "", False),
            ("comment before sibling", "permissions: {}\n", "    permissions:\n      contents: write\n", "# another job\n  other:\n    runs-on: ubuntu-latest\n", False),
            ("job map merge", "defaults: &jobs\n  other:\n    permissions: write-all\npermissions: {}\n", "", "  <<: *jobs\n", False),
            ("replacement map", "permissions: write-all\n", "    permissions: {}\n", "", True),
            ("quoted override", "permissions: {}\n", "    'permissions':\n      contents: write\n", "", False),
            ("indented override", "permissions: {}\n", "", "  other:\n      permissions:\n        contents: write\n      runs-on: ubuntu-latest\n", False),
            ("inline job", "permissions: {}\n", "", "  other: {permissions: {contents: write}}\n", False),
            ("merged job", "defaults: &job_defaults\n  permissions:\n    contents: write\npermissions: {}\n", "    <<: *job_defaults\n", "", False),
            ("duplicate grant", "permissions:\n  contents: read\n  contents: write\n", "", "", False),
        ]
        for name, defaults, grant, extra, allowed in cases:
            with self.subTest(name=name):
                result = self.run_check({
                    "ordinary.yml": defaults + "jobs:\n  build:\n    runs-on: ubuntu-latest\n" + grant + extra,
                })
                self.assertEqual(result.returncode, 0 if allowed else 1, result.stdout + result.stderr)
                if not allowed:
                    self.assertIn("ordinary.yml:", result.stdout)
                    self.assertIn("permissions", result.stdout)

        nightly = (ROOT / ".github" / "workflows" / "forge-nightly-fallback.yml").read_text(encoding="utf-8")
        for name, text in [
            ("forge-nightly-fallback.yml", nightly + "\n  other:\n    runs-on: ubuntu-latest\n    permissions:\n      actions: write\n"),
            ("ordinary.yml", nightly),
            ("forge-nightly-fallback.yml", nightly.replace("actions: write", "actions: write\n      contents: write")),
        ]:
            with self.subTest(name=name, text=text):
                result = self.run_check({name: text})
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("permissions", result.stdout)


if __name__ == "__main__":
    unittest.main()
