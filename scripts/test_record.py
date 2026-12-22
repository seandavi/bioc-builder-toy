"""python3 scripts/test_record.py: record.py on a synthetic run (a source, an r-universe Linux
binary, a docker binary) and on a run whose source build failed."""
import io
import tarfile
import tempfile
from pathlib import Path

from record import record


def artifact(adir, name, file, pkgdata, data=b"x"):
    d = Path(adir) / name
    d.mkdir()
    (d / file).write_bytes(data)
    (d / "pkgdata.txt").write_text("".join(f"{k}='{v}'\n" for k, v in {"FILE": file, **pkgdata}.items()))


def source_tarball():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as t:
        desc = b"Package: demo\nVersion: 1.2.3\nTitle: x\n"
        info = tarfile.TarInfo("demo/DESCRIPTION")
        info.size = len(desc)
        t.addfile(info, io.BytesIO(desc))
    return buf.getvalue()


def job(id, name, conclude=None):
    steps = [{"name": f"Conclude: {conclude}"}] if conclude else []
    return {"id": id, "name": name, "conclusion": "success", "steps": steps}


CTX = {"builder": {"gh_repo": "o/toy"}, "source": {"commit": "abc"}, "bioc_branch": "devel", "image": "base@sha256:b"}
JOBS = [
    job(1, "resolve"),
    job(2, "build / source", "source: 4.7.0: OK: 10"),
    job(3, "build / linux-devel-x86_64", "linux-devel-x86_64: 4.7.0: NOTE: 11"),
    job(4, "docker / docker-devel-arm64", "docker-devel-arm64: 4.7.0: OK: 12"),
    job(5, "build / windows-devel-x86_64", "windows-devel-x86_64: 4.7.0: FAIL: "),
    {"id": 6, "name": "build / macos-${{ inputs.r }}-${{ matrix.arch }}", "conclusion": "skipped"},
    job(7, "summary"),
    job(8, "push"),
]
ARTIFACTS = [{"id": 10, "name": "package-source"}, {"id": 11, "name": "package-linux-devel-x86_64"},
             {"id": 12, "name": "package-docker-devel-arm64"}]

with tempfile.TemporaryDirectory() as adir:
    artifact(adir, "package-source", "demo_1.2.3.tar.gz", {"TARGET": "source"}, source_tarball())
    artifact(adir, "package-linux-devel-x86_64", "demo_1.2.3_R_x86_64-pc-linux-gnu.tar.gz",
             {"TARGET": "linux", "DISTRO": "resolute", "CHECKSTATUS": "NOTE"})
    artifact(adir, "package-docker-devel-arm64", "demo_1.2.3_R_aarch64-unknown-linux-gnu.tar.gz",
             {"TARGET": "linux", "DISTRO": "noble", "CHECKSTATUS": "OK", "IMAGE": "img@sha256:d"})
    r = record(CTX, JOBS, ARTIFACTS, adir)

assert (r["package"], r["version"], r["status"]) == ("demo", "1.2.3", "ok"), r
assert [j["job_id"] for j in r["jobs"]] == [1, 2, 3, 4, 5], "skipped, summary and push jobs are left out"
resolve, _, _, _, win = r["jobs"]
assert resolve["config"] is None and resolve["verdict"] is None, "no Conclude step: nothing guessed"
assert win["verdict"] == "FAIL" and win["artifact"] is None
linux, docker = sorted(r["binaries"], key=lambda b: b["artifact"], reverse=True)
assert linux["config"] == "linux-devel-x86_64" and linux["arch"] == "x86_64" and linux["image"] == "base@sha256:b"
assert docker["config"] == "docker-devel-arm64" and docker["arch"] == "arm64" and docker["distro"] == "noble"
assert docker["image"] == "img@sha256:d" and docker["job_id"] == 4
assert [j["image"] for j in r["jobs"]] == [None, "base@sha256:b", "base@sha256:b", "img@sha256:d", None]
assert all(b["source_sha256"] == r["tarball"]["sha256"] for b in r["binaries"])
src_job, linux_job, docker_job = r["jobs"][1:4]
assert src_job["artifact"]["sha256"] == r["tarball"]["sha256"] and src_job["artifact"]["file"] == "demo_1.2.3.tar.gz"
assert linux_job["artifact"]["sha256"] == linux["sha256"] and docker_job["artifact"]["sha256"] == docker["sha256"]

with tempfile.TemporaryDirectory() as adir:
    failed = record({**CTX, "package": "demo"}, JOBS[:2], [], adir)
    assert failed["status"] == "failed:source" and failed["tarball"] is None and failed["package"] == "demo"
    unresolved = record({**CTX, "source": {"commit": ""}}, [], [], adir)
    assert unresolved["status"] == "failed:resolve"
print("ok")
