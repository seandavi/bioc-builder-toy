#!/usr/bin/env python3
"""Write build record v2 (record.json) for one run of build-package.yml.

Usage: record.py CONTEXT_JSON JOBS_NDJSON ARTIFACTS_NDJSON ARTIFACT_DIR > record.json

CONTEXT_JSON is the run and source context the summary job knows (see build-package.yml).
JOBS_NDJSON and ARTIFACTS_NDJSON are this run's jobs and artifacts from the GitHub API, one
object per line. ARTIFACT_DIR holds the run's downloaded artifacts, one directory per artifact.

Every job reports through a step named "Conclude: {config}: {R version}: {verdict}: {artifact id}",
r-universe's convention, which docker.yml follows too. {config} is also the last part of the job's
name. Every package artifact carries a pkgdata.txt (FILE, TARGET, DISTRO, CHECKSTATUS, and IMAGE
for docker builds). The registry refuses a file that does not match its sha256 here.
Schema: seandavi/bioc-infrastructure#288.
"""
import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path

CONCLUDE = re.compile(r"^Conclude: (?P<config>[^:]+): (?P<r>[^:]*): (?P<verdict>[^:]*):\s*(?P<artifact>\d*)\s*$")
ARCHES = ("x86_64", "arm64")
IN_BASE_IMAGE = re.compile(r"source$|bioc-checks$|linux-")  # configs that run in ctx["image"]


def ndjson(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def pkgdata(d):
    """pkgdata.txt is shell assignments, KEY='value'."""
    f = d / "pkgdata.txt"
    if not f.exists():
        return {}
    return {k: v.strip("'\"") for k, _, v in (l.partition("=") for l in f.read_text().splitlines()) if k}


def file_facts(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return {"file": path.name, "sha256": h.hexdigest(), "size_bytes": path.stat().st_size}


def description(tarball):
    """Package and Version from the source tarball's DESCRIPTION."""
    with tarfile.open(tarball) as t:
        m = next(m for m in t.getmembers() if re.fullmatch(r"[^/]+/DESCRIPTION", m.name))
        text = t.extractfile(m).read().decode("utf-8", "replace")
    fields = dict(re.findall(r"^(Package|Version):\s*(\S+)", text, re.M))
    return fields.get("Package"), fields.get("Version")


def record(ctx, jobs, artifacts, adir):
    names = {str(a["id"]): a for a in artifacts}
    out_jobs = []
    for j in jobs:
        if j.get("conclusion") == "skipped" or j["name"] in ("summary", "push"):
            continue
        c = next((m.groupdict() for s in j.get("steps") or [] if (m := CONCLUDE.match(s["name"]))), None)
        a = names.get(c["artifact"]) if c and c["artifact"] else None
        out_jobs.append({
            "job_id": j["id"], "name": j["name"], "conclusion": j.get("conclusion"),
            "started_at": j.get("started_at"), "completed_at": j.get("completed_at"),
            "runner": j.get("runner_name"), "labels": j.get("labels"),
            # the container, by digest; a docker job's comes from its pkgdata.txt, below
            "image": ctx.get("image") if c and IN_BASE_IMAGE.match(c["config"]) else None,
            # null when the job has no Conclude step (resolve): recorded, never guessed
            "config": c and c["config"], "r_version": c and c["r"] or None, "verdict": c and c["verdict"],
            # digest is GitHub's, of the zip; file and sha256 (of the package file) are filled below,
            # and stay null for an artifact with no package file (bioc-checks)
            "artifact": a and {"id": a["id"], "name": a["name"], "digest": a.get("digest"),
                               "file": None, "sha256": None},
        })
    by_artifact = {j["artifact"]["name"]: j for j in out_jobs if j["artifact"]}

    tarball, binaries = None, []
    for d in sorted(p for p in Path(adir).iterdir() if p.is_dir() and p.name.startswith("package-")):
        pd = pkgdata(d)
        f = d / pd.get("FILE", "")
        if not pd.get("FILE") or not f.is_file():
            continue
        facts = {**file_facts(f), "artifact": d.name}
        if d.name in by_artifact:  # #288: a job's artifact names the package file in it, with sha256
            by_artifact[d.name]["artifact"].update(file=facts["file"], sha256=facts["sha256"])
            by_artifact[d.name]["image"] = pd.get("IMAGE") or by_artifact[d.name]["image"]
        if pd.get("TARGET") == "source":
            tarball = facts
            continue
        j = by_artifact.get(d.name, {})
        arch = (j.get("config") or "").rsplit("-", 1)[-1]
        binaries.append({
            **facts, "os": pd.get("TARGET"), "distro": pd.get("DISTRO") or None,
            "arch": arch if arch in ARCHES else None, "config": j.get("config"),
            "r_version": j.get("r_version"), "check": pd.get("CHECKSTATUS") or j.get("verdict"),
            "job_id": j.get("job_id"), "image": pd.get("IMAGE") or j.get("image"),
        })

    package, version = description(Path(adir) / tarball["artifact"] / tarball["file"]) if tarball else (
        ctx.get("package") or None, ctx.get("version") or None)
    if tarball:
        for b in binaries:  # every binary in this run is built from this run's source tarball
            b["source_sha256"] = tarball["sha256"]
    status = "ok" if tarball else ("failed:resolve" if not ctx["source"].get("commit") else "failed:source")
    return {
        "schema_version": "2",
        "builder": ctx["builder"],
        "package": package, "version": version, "status": status,
        "source": ctx["source"], "bioc_branch": ctx["bioc_branch"], "universe": ctx.get("universe"),
        "tarball": tarball, "jobs": out_jobs, "binaries": binaries,
    }


if __name__ == "__main__":
    ctx_path, jobs_path, artifacts_path, adir = sys.argv[1:5]
    rec = record(json.loads(Path(ctx_path).read_text()), ndjson(jobs_path), ndjson(artifacts_path), adir)
    json.dump(rec, sys.stdout, indent=2)
    print()
