#!/usr/bin/python3
"""Consume only a successful master push's release record. Run locally as root."""

import io
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

CONFIG = Path("/etc/prep-sheet")
REPO = "DanielSayer/kitchenbinder"


def api(path, *, binary=False):
    data = subprocess.check_output(
        ["gh", "api", f"repos/{REPO}/{path}"],
        env={"GH_TOKEN": (CONFIG / "actions.token").read_text().strip(),
             "PATH": "/usr/bin:/bin", "HOME": "/nonexistent"},
        timeout=60,
    )
    return data if binary else json.loads(data)


def head():
    revision = api("git/ref/heads/master")["object"]["sha"]
    if not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError("Invalid head")
    return revision


def candidate(revision):
    runs = api("actions/workflows/ci.yml/runs?branch=master&event=push"
               f"&head_sha={revision}&per_page=1")["workflow_runs"]
    if not runs:
        return None
    run = runs[0]
    if (run["head_sha"] != revision or run["head_branch"] != "master"
            or run["event"] != "push" or run["status"] != "completed"
            or run["conclusion"] != "success"):
        return None
    name = f"nuc-{int(run['run_attempt'])}"
    artifacts = api(f"actions/runs/{int(run['id'])}/artifacts?name={name}")["artifacts"]
    if not artifacts:
        return None  # Lightsail or paused
    artifact, = artifacts
    if artifact["name"] != name or artifact["expired"] or artifact["size_in_bytes"] > 4096:
        raise ValueError("Invalid or expired release artifact")
    data = api(f"actions/artifacts/{int(artifact['id'])}/zip", binary=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entry, = archive.infolist()
        if entry.filename != "release" or entry.file_size > 256:
            raise ValueError("Invalid release record")
        record = archive.read(entry).decode("ascii")
    match = re.fullmatch(revision + r" (sha256:[a-f0-9]{64})\n", record)
    if not match:
        raise ValueError("Mismatched release record")
    return match[1]


def update(mode):
    if mode not in ("check", "deploy"):
        raise ValueError("Expected check or deploy")
    if mode == "deploy" and (not (CONFIG / "nuc-enabled").exists()
                             or (CONFIG / "nuc-pending").exists()):
        raise SystemExit("Deploy disabled or previous release needs review")
    revision = head()
    digest = candidate(revision)
    if not digest:
        if mode == "check":
            raise SystemExit("No successful NUC release for current master")
        return
    if head() != revision:
        raise SystemExit("Superseded release")
    actor = (CONFIG / "registry.user").read_text().strip()
    with (CONFIG / "registry.token").open("rb") as token:
        subprocess.run(["/usr/local/sbin/prep-sheet-release", mode, digest,
                        revision, actor], stdin=token, check=True,
                       env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root",
                            "DEPLOY_TARGET": "nuc"})


if __name__ == "__main__":
    update(*sys.argv[1:])
