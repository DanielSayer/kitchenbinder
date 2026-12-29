import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("update", Path(__file__).with_name("nuc-update.py"))
update = importlib.util.module_from_spec(spec)
spec.loader.exec_module(update)
SHA = "a" * 40
DIGEST = "sha256:" + "b" * 64


class UpdateTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        update.CONFIG = Path(directory.name)
        (update.CONFIG / "nuc-enabled").touch()
        self.run_data = dict(id=123, head_sha=SHA, head_branch="master", event="push",
                             status="completed", conclusion="success", run_attempt=2)
        self.job = dict(head_sha=SHA, status="completed", conclusion="success",
                        name=f"NUC ghcr.io/danielsayer/kitchenbinder@{DIGEST}")
        self.heads = [SHA, SHA]
        self.enterContext(patch.object(update, "api", self.api))
        self.invoke = self.enterContext(patch.object(update.subprocess, "run"))

    def api(self, path, **kwargs):
        if path == "git/ref/heads/master":
            return {"object": {"sha": self.heads.pop(0)}}
        if path == f"actions/workflows/ci.yml/runs?branch=master&event=push&head_sha={SHA}&per_page=1":
            return {"workflow_runs": [self.run_data]}
        self.assertEqual(path, "actions/runs/123/attempts/2/jobs")
        return {"jobs": [self.job]}


    def test_only_successful_push(self):
        for key in ("event", "conclusion", "head_branch", "head_sha", "status"):
            with patch.dict(self.run_data, {key: "other"}):
                self.assertIsNone(update.candidate(SHA))
        self.job["conclusion"] = "skipped"
        update.update("deploy")
        self.invoke.assert_not_called()

    def test_invalid_job(self):
        for change in (dict(name="NUC latest"), dict(head_sha="c" * 40),
                       dict(name=f"NUC ghcr.io/other/repo@{DIGEST}"),
                       dict(status="queued"), dict(conclusion="failure")):
            with patch.dict(self.job, change), self.assertRaises(ValueError):
                update.candidate(SHA)
        self.invoke.assert_not_called()

    def test_superseded(self):
        self.heads[-1] = "c" * 40
        with self.assertRaises(SystemExit):
            update.update("deploy")
        self.invoke.assert_not_called()

    def test_check_without_activation(self):
        (update.CONFIG / "nuc-enabled").unlink()
        with self.assertRaises(SystemExit):
            update.update("deploy")
        update.update("check")
        self.assertEqual(self.invoke.call_args.args[0][1:], ["check", DIGEST, SHA, "anonymous"])

    def test_deploy(self):
        update.update("deploy")
        self.assertEqual(self.invoke.call_args.args[0][1:], ["deploy", DIGEST, SHA, "anonymous"])
        self.assertEqual(self.invoke.call_args.kwargs["env"]["DEPLOY_TARGET"], "nuc")


if __name__ == "__main__":
    unittest.main()
