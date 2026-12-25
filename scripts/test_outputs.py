"""python3 scripts/test_outputs.py: outputs.py with a `gh` that answers from files: logs and check
output of good and failed builds, text over the limits, and artifacts that lie."""
import contextlib
import gzip
import hashlib
import io
import json
import os
import random
import stat
import tempfile
import zipfile
from pathlib import Path
from types import SimpleNamespace

import outputs
import record

slept = []
record.time.sleep = slept.append
FAKE_GH = """#!/bin/sh
echo "$*" >> "$FAKE/asked"
if [ "$2" = rate_limit ]; then echo "0 9999999999"; exit; fi
if [ -e "$FAKE/limited" ]; then echo "gh: API rate limit exceeded (HTTP 403)" >&2; exit 1; fi
case "$*" in
  "api --allow-escape-sequences repos/o/toy/actions/jobs/"*/logs) f="${3%/logs}"; exec cat "$FAKE/log-${f##*/}" ;;
  "api repos/o/toy/actions/artifacts/"*/zip) f="${2%/zip}"; exec cat "$FAKE/zip-${f##*/}" ;;
  "api repos/o/toy/actions/artifacts/"*) exec cat "$FAKE/listed-${2##*/}" ;;
esac
exit 9
"""


def zipped(files, compression=zipfile.ZIP_DEFLATED):
    """files are name -> bytes, or (name, bytes, unix mode)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression) as z:
        for f in files.items() if isinstance(files, dict) else files:
            info = zipfile.ZipInfo(f[0])
            info.compress_type = compression
            info.external_attr = (f[2] if len(f) > 2 else stat.S_IFREG | 0o644) << 16
            z.writestr(info, f[1])
    return buf.getvalue()


def run(jobs, logs={}, zips={}, size=None, spoil=False, free=1 << 40, have=False, limited=False):
    """Stages the outputs of jobs {id: artifact id or None}, with `free` bytes left on the disk.
    `have`: the zips were
    downloaded before. Returns (file name -> text, printed)."""
    record.waited = 0
    outputs.shutil.disk_usage = lambda path: SimpleNamespace(free=free)
    digest = lambda b: f"sha256:{hashlib.sha256(b).hexdigest()}"
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "gh").write_text(FAKE_GH)
        (tmp / "gh").chmod(0o755)
        for id, text in logs.items():
            (tmp / f"log-{id}").write_bytes(text)
        for id, z in zips.items():
            (tmp / f"zip-{id}").write_bytes(z + b"x" * spoil)
            (tmp / f"listed-{id}").write_text(json.dumps({"id": id, "size_in_bytes": size or len(z), "digest": digest(z)}))
            if have:
                (tmp / "zips" / str(id)).mkdir(parents=True)
                (tmp / "zips" / str(id) / "a.zip").write_bytes(z)
        if limited:
            (tmp / "limited").touch()
        os.environ.update(FAKE=str(tmp), PATH=f"{tmp}:{PATH}")
        out = tmp / "outputs"
        rec = json.dumps({"builder": {"gh_repo": "o/toy"}, "jobs": [
            {"job_id": id, "name": f"job {id}", "inherited": id > 100,
             "artifact": a and {"id": a, "digest": digest(zips.get(a, b""))}} for id, a in jobs.items()]})
        (tmp / "record.json").write_text(rec)
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            outputs.main(tmp / "record.json", tmp / "zips", out)
        assert not (have and "artifacts" in (tmp / "asked").read_text()), "nothing the API has to be asked for"
        assert (tmp / "record.json").read_text() == rec, "the record stays as it is"
        lines = printed.getvalue().splitlines()
        assert all(line.startswith("::warning::") for line in lines), "one line each, whatever a package named its files"
        return {p.name: gzip.decompress(p.read_bytes()) for p in out.iterdir()}, printed.getvalue()


PATH = os.environ["PATH"]
CHECKED = {"demo_1.0.zip": b"PK", "pkgdata.txt": b"x", "demo.Rcheck/00check.log": b"* checking \xe2\x80\x98demo\xe2\x80\x99 ... OK",
           "demo.Rcheck/00install.out": b"\x1b[1minstalled", "demo.Rcheck/tests/testthat.Rout.fail": b"latin1 \xe9",
           "demo.Rcheck/demo-Ex.Rout": b"> 1\n"}
check = lambda files, **kwargs: run({1: 10}, {1: b"log"}, {10: zipped(files)}, **kwargs)

# the log of every job, inherited ones (101) too, and the check output of those with any, by file name
got, printed = run({1: None, 2: 10, 3: 11, 4: 12, 101: 13}, {1: b"resolve", 2: b"\x1b[31mred", 3: b"windows", 4: b"checks", 101: b"earlier"},
                   {10: zipped({"demo_1.0.tar.gz": b"x", "build.log": b"built"}), 11: zipped(CHECKED),
                    12: zipped({"00BiocCheck.log": b"bioc", "00BiocCheck.json": b"{}", "output.log": b""}), 13: zipped({"build.log": b"built earlier"})})
texts = {k: json.loads(v) for k, v in got.items() if ".check." in k}
assert {k: v for k, v in got.items() if ".log." in k} == {"1.log.gz": b"resolve", "2.log.gz": b"\x1b[31mred", "3.log.gz": b"windows", "4.log.gz": b"checks", "101.log.gz": b"earlier"}
assert texts == {"2.check.gz": {"build.log": "built"}, "4.check.gz": {"00BiocCheck.log": "bioc"}, "101.check.gz": {"build.log": "built earlier"}, "3.check.gz": {
    "00check.log": "* checking ‘demo’ ... OK", "00install.out": "\x1b[1minstalled", "testthat.Rout.fail": "latin1 �", "demo-Ex.Rout": "> 1\n"}}
assert printed == ""
assert check({"demo_1.0.tar.gz": b"x", "pkgdata.txt": b"x"}) == ({"1.log.gz": b"log"}, ""), "no check output is nothing to warn about"

# with the zips there, the same; and with no API left, the check output still, after no long wait
assert check(CHECKED, have=True) == check(CHECKED) and len(check(CHECKED, have=True)[0]) == 2
slept.clear()
got, printed = check(CHECKED, have=True, limited=True)
assert set(got) == {"1.check.gz"} and "no log output" in printed and not slept, (printed, slept)

# a limit that ends soon is waited for, and all logs together wait 5 minutes at most
until_reset, record.until_reset = record.until_reset, lambda n: 100
got, printed = run({1: None, 2: None, 3: None}, {1: b"x"}, limited=True)
assert got == {} and slept == [100, 100, 100], slept
record.until_reset = until_reset

# whatever is missing or odd is a warning, and the rest still goes
got, printed = run({1: None, 2: 10, 3: 11}, {1: b"one", 3: b"three"}, {11: zipped({"build.log": b"x"})})
assert set(got) == {"1.log.gz", "3.log.gz", "3.check.gz"} and "job 2: no log output" in printed and "job 2: no check output" in printed
for bad, why in (({"../00check.log": b"x"}, "outside its artifact"), ({"/build.log": b"x"}, "outside its artifact"),
                 ([("00check.log", b"/etc/passwd", stat.S_IFLNK | 0o777)], "not a regular file"),
                 ([("build.log", b"x"), ("logs", b"/", stat.S_IFLNK | 0o777)], "not a regular file"),
                 ({f"{i}.Rout": b"x" * 1100 for i in range(17_000)}, "too many files"),
                 ({"\n::add-mask::x/../build.log": b"x"}, "outside its artifact")):
    got, printed = check(bad)
    assert got == {"1.log.gz": b"log"} and why in printed and printed.count("\n") == 1, printed
for z, why in ((b"junk", "not a zip"), (zipped({"build.log": b"x"}, zipfile.ZIP_BZIP2), "compression"),
               (zipped({"build.log": b"x" * 5000}).replace((5000).to_bytes(4, "little"), (50).to_bytes(4, "little")), "CRC")):  # more than it says
    got, printed = run({1: 10}, {1: b"log"}, {10: z})
    assert got == {"1.log.gz": b"log"} and why in printed, printed
assert "not the zip GitHub" in check(CHECKED, spoil=True)[1]
assert "too large" in check(CHECKED, size=record.MAX_BYTES + 1)[1]
kept, outputs.MAX_BYTES = outputs.MAX_BYTES, 1000
assert "too much text" in check({"build.log": b"x" * 1001})[1]
outputs.MAX_BYTES = kept

# a disk that fills up: half a file is removed at once, and the next one is still tried
write_bytes, left = Path.write_bytes, []
def full(path, data):
    if path.name != "part":
        return write_bytes(path, data)
    left.append(path.exists())
    write_bytes(path, data[:5])
    raise OSError(28, "No space left on device")
Path.write_bytes = full
got, printed = run({1: 10}, {1: b"log"}, {10: zipped(CHECKED)})
Path.write_bytes = write_bytes
assert (got, left, printed.count("No space left")) == ({}, [False, False], 2), printed
# and the reserve is not used: not for a log, not for a zip to download, whatever would come of it
got, printed = check(CHECKED, free=outputs.RESERVE)
assert got == {} and printed.count("nearly full") == 2, printed
got, printed = check(CHECKED, free=outputs.RESERVE + 100_000, size=100_001)
assert set(got) == {"1.log.gz"} and printed.count("nearly full") == 1, printed
assert set(check(CHECKED, free=outputs.RESERVE + 100_000)[0]) == {"1.log.gz", "1.check.gz"}

# too long: the start and the end stay, and a line says how much went
for size, piece in ((1001, 1), (5000, 7), (3_000_000, 1 << 20)):
    whole = random.Random(size).randbytes(size)
    class Slow(io.BytesIO):  # like a pipe, after the first read
        def read(self, n):
            return super().read(min(n, piece) if self.tell() else n)
    text, seen = outputs.shorten(Slow(whole), 1000)
    assert seen == size and len(text) <= 1000
    assert text == whole[:450] + b"\n[... %d bytes cut here ...]\n" % (size - 900) + whole[-450:]
assert outputs.shorten(io.BytesIO(b"x" * 1000), 1000) == (b"x" * 1000, 1000)

text = json.loads(check({"00check.log": b"short", "a.Rout": b"<" + b"x" * 5_000_000 + b">"})[0]["1.check.gz"])
assert text["00check.log"] == "short" and len(text["a.Rout"]) <= 4_000_000
assert text["a.Rout"][0] + text["a.Rout"][-1] == "<>" and "[... 1000102 bytes cut here ...]" in text["a.Rout"]
# all of it too long, and longer still as JSON or once decoded
for files in ({f"{i}.Rout": b"x" * 3_900_000 for i in range(6)}, {f"{i}.Rout": b"\x1b" * 3_900_000 for i in range(3)}, {"a.Rout": b"\xe9" * 3_900_000}):
    raw = check({"00check.log": b"short", **files})[0]["1.check.gz"]
    texts = json.loads(raw)
    assert len(raw) <= 16_000_000 and set(texts) == {"00check.log", *files} and texts["00check.log"] == "short"
    assert all("bytes cut here" in texts[f] and len(texts[f].encode()) <= 4_000_000 for f in files)

# a log: by its length, then by what gzip leaves of it
outputs.LOG_TEXT, outputs.LOG_GZIPPED = 100_000, 20_000
whole = random.Random(1).randbytes(150_000)
got = run({1: None}, {1: whole})[0]["1.log.gz"]
kept = len(got) - len(b"\n[... 100000 bytes cut here ...]\n")
assert len(gzip.compress(got)) <= 20_000 and f"[... {150_000 - kept} bytes cut here ...]".encode() in got
assert got.count(b"bytes cut here") == 1 and got[:1000] == whole[:1000] and got[-1000:] == whole[-1000:]
print("ok")
