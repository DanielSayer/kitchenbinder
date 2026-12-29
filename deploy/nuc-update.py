#!/usr/bin/python3
"""Consume only a successful master push's release record. Run locally as root."""

import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import Request, urlopen

CONFIG = Path("/etc/prep-sheet")
REPO = "DanielSayer/kitchenbinder"


def api(path):
    request = Request(f"https://api.github.com/repos/{REPO}/{path}",
                      headers={"User-Agent": "kitchenbinder-nuc"})
    with urlopen(request, timeout=30) as response:
        return json.load(response)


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
    path = f"actions/runs/{int(run['id'])}/attempts/{int(run['run_attempt'])}/jobs"
    jobs = api(path)["jobs"]
    releases = [job for job in jobs if job["name"].startswith("NUC ")
                and job["conclusion"] != "skipped"]
    if not releases:
        return None  # Lightsail or paused
    release, = releases
    match = re.fullmatch(r"NUC ghcr\.io/danielsayer/kitchenbinder@(sha256:[a-f0-9]{64})",
                         release["name"])
    if (not match or release["head_sha"] != revision or release["status"] != "completed"
            or release["conclusion"] != "success"):
        raise ValueError("Invalid release job")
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
    subprocess.run(["/usr/local/sbin/prep-sheet-release", mode, digest,
                    revision, "anonymous"], stdin=subprocess.DEVNULL, check=True,
                   env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root",
                        "DEPLOY_TARGET": "nuc"})


if __name__ == "__main__":
    update(*sys.argv[1:])
