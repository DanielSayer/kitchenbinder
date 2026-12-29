import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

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
        for name in ("registry.token", "registry.user", "nuc-enabled"):
            (update.CONFIG / name).write_text("fixture")
        self.run_data = dict(id=123, head_sha=SHA, head_branch="master", event="push",
                             status="completed", conclusion="success", run_attempt=2)
        self.artifact = dict(id=42, name="nuc-2", expired=False, size_in_bytes=200)
        self.record = f"{SHA} {DIGEST}\n"
        self.heads = [SHA, SHA]
        self.enterContext(patch.object(update, "api", self.api))
        self.invoke = self.enterContext(patch.object(update.subprocess, "run"))

    def api(self, path, **kwargs):
        if path == "git/ref/heads/master":
            return {"object": {"sha": self.heads.pop(0)}}
        if path == f"actions/workflows/ci.yml/runs?branch=master&event=push&head_sha={SHA}&per_page=1":
            return {"workflow_runs": [self.run_data]}
        if path == "actions/runs/123/artifacts?name=nuc-2":
            return {"artifacts": [self.artifact] if self.artifact else []}
        self.assertEqual(path, "actions/artifacts/42/zip")
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("release", self.record)
        return data.getvalue()

    def test_only_successful_push(self):
        for key in ("event", "conclusion", "head_branch", "head_sha", "status"):
            with patch.dict(self.run_data, {key: "other"}):
                self.assertIsNone(update.candidate(SHA))
        self.artifact = None
        update.update("deploy")
        self.invoke.assert_not_called()

    def test_invalid_record(self):
        for record in (f"{'c'*40} {DIGEST}\n", f"{SHA} latest\n", self.record * 2):
            self.record = record
            with self.assertRaises(ValueError):
                update.candidate(SHA)
        self.invoke.assert_not_called()

    def test_wrong_attempt_or_expired(self):
        for change in (dict(name="nuc-1"), dict(expired=True), dict(size_in_bytes=100000)):
            with patch.dict(self.artifact, change), self.assertRaises(ValueError):
                update.candidate(SHA)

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
        self.assertEqual(self.invoke.call_args.args[0][1:], ["check", DIGEST, SHA, "fixture"])

    def test_deploy(self):
        update.update("deploy")
        self.assertEqual(self.invoke.call_args.args[0][1:], ["deploy", DIGEST, SHA, "fixture"])
        self.assertEqual(self.invoke.call_args.kwargs["env"]["DEPLOY_TARGET"], "nuc")


if __name__ == "__main__":
    unittest.main()
