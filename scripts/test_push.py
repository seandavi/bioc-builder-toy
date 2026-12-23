"""python3 scripts/test_push.py: push.py against a local HTTP server that plays both the registry
and GitHub's OIDC token service."""
import contextlib
import gzip
import hashlib
import io
import json
import os
import socket
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import push

push.DELAY = 0.001
SOURCE, BINARY = b"source" * 100_000, b"binary" * 100_000
sha = lambda b: hashlib.sha256(b).hexdigest()


class Registry(BaseHTTPRequestHandler):
    """Follows the contract; `faults` are (method, status, error) answers given first, in order."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def answer(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def drip(self):
        """An answer that never ends but always moves, which no socket timeout stops."""
        self.send_response(200)
        self.send_header("content-length", "1000000")
        self.end_headers()
        with contextlib.suppress(OSError):
            while True:
                self.wfile.write(b" ")
                time.sleep(0.01)

    def do_GET(self):  # the token service: a new token every time
        s = self.server
        assert self.path == "/token?v=1&audience=https%3A%2F%2Fregistry.bioconductor.org", self.path
        assert self.headers["authorization"] == "Bearer request-token"
        s.tokens += 1
        if s.slow == "token" or s.slow == "fifth token" and s.tokens == 5:  # the first four push the build
            return self.drip()
        self.answer(200, {"value": f"oidc-{s.tokens}"})

    def handle_call(self):
        s = self.server
        s.calls.append((self.command, self.path, self.headers["authorization"]))
        if s.slow == "registry":
            return self.drip()
        output = "/jobs/" in self.path
        if output and s.slow == "outputs":
            return self.drip()
        if output and s.output_fault:
            self.rfile.read(int(self.headers["content-length"]))
            return self.answer(s.output_fault, {"error": "no\n::add-mask::x"})
        if s.faults and s.faults[0][0] == self.command:
            _, status, error = s.faults.pop(0)
            if status == "drop":
                self.close_connection = True
                return self.connection.shutdown(socket.SHUT_RDWR)
            if status == "early":  # refuse without reading the body
                self.close_connection = True
                return self.answer(413, {"error": error})
            self.rfile.read(int(self.headers["content-length"]))
            return self.answer(status, {"error": error})
        body = self.rfile.read(int(self.headers["content-length"]))
        if self.command == "POST":
            assert self.path == "/v1/builds"
            rec = json.loads(body)
            s.want = {f["sha256"]: f["size_bytes"] for f in [rec["tarball"], *rec["binaries"]] if f}
            missing = [h for h in s.want if h not in s.files]
            return self.answer(200, {"id": s.id, "status": "incomplete" if missing else "stored",
                                     "missing": missing, "trust": "report", "reasons": ["a trial", *s.padding],
                                     **({"outputs_missing": [{"job_id": j["job_id"], "kind": "log"} for j in rec["jobs"]
                                                             if f"{j['job_id']}/log" not in s.outputs]}
                                        if s.takes_outputs else {})})
        if output and s.takes_outputs:
            assert self.headers["content-type"] == "application/gzip"
            assert set(s.want) <= set(s.files), "package files go first"
            s.outputs[self.path.removeprefix("/v1/builds/7-1/jobs/")] = gzip.decompress(body)
            return self.answer(200, {"status": "stored"})
        assert self.headers["content-type"] == "application/octet-stream"
        digest = self.path.removeprefix("/v1/builds/7-1/files/")
        assert digest in s.want and len(body) == s.want[digest] and sha(body) == digest
        s.files[digest] = body
        self.answer(200, {"sha256": digest, "status": "stored"})

    do_POST = do_PUT = handle_call


def file(name, artifact, data):
    return {"file": name, "artifact": artifact, "sha256": sha(data), "size_bytes": len(data)}


OK = {"builder": {"run_id": 7, "run_attempt": 1}, "tarball": file("demo_1.0.tar.gz", "package-source", SOURCE),
      "binaries": [file("demo_1.0.zip", "package-windows-devel-x86_64", BINARY)]}
FAILED_BUILD = {**OK, "tarball": None, "binaries": []}
JOBS = [{"job_id": 1, "name": "resolve", "inherited": False}, {"job_id": 2, "name": "build / source", "inherited": False},
        {"job_id": 3, "name": "build / linux", "inherited": True}]
OUTPUTS = {"1.log.gz": b"resolved", "2.log.gz": b"built", "2.check.gz": b"{}", "3.log.gz": b"an earlier attempt's", "part": b"half"}


def run(rec=OK, faults=(), env={}, spoil=False, prepare=lambda files: None, id="7-1", padding=(), slow=None,
        outputs=None, takes_outputs=False, output_fault=None):
    """Runs push.py's main and, for `outputs`, main_outputs after it, as the workflow does. Returns
    (exit status, receipt or None, server, printed); server.new_receipt is what main_outputs wrote."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), Registry)
    server.faults, server.calls, server.files, server.tokens = list(faults), [], {}, 0
    server.id, server.padding, server.slow, server.daemon_threads = id, padding, slow, True
    server.outputs, server.takes_outputs, server.output_fault = {}, takes_outputs, output_fault
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp).resolve()
        for f, data in ((OK["tarball"], SOURCE), (OK["binaries"][0], b"other" if spoil else BINARY)):
            (tmp / f["artifact"]).mkdir()
            (tmp / f["artifact"] / f["file"]).write_bytes(data)
        (tmp / "record.json").write_text(json.dumps(rec))
        (tmp / "outputs").mkdir()
        for name, data in (outputs or {}).items():
            (tmp / "outputs" / name).write_bytes(gzip.compress(data))
        prepare(tmp)
        os.environ.update({"REGISTRY": base, "ACTIONS_ID_TOKEN_REQUEST_URL": f"{base}/token?v=1",
                           "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "request-token", "GITHUB_RUN_ATTEMPT": "1",
                           "GITHUB_STEP_SUMMARY": str(tmp / "summary"), **env})
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            args = tmp / "record.json", tmp, tmp / "receipt.json"
            code = push.main(*args)
            receipt, new = tmp / "receipt.json", tmp / "outputs-receipt.json"
            if outputs is not None:
                kept = receipt.read_bytes()
                assert not push.main_outputs(*args, tmp / "outputs", new), "never an exit status"
                assert receipt.read_bytes() == kept, "the first receipt stays as it is"
        server.new_receipt = json.loads(new.read_text()) if new.exists() else None
        assert (tmp / "summary").read_text().startswith("### Registry")
        assert "oidc-" not in out.getvalue(), "tokens are never printed"
        server.shutdown()
        server.server_close()
        assert receipt.exists() == (code == 0), "no receipt, no success"
        return code, json.loads(receipt.read_text()) if receipt.exists() else None, server, out.getvalue()


methods = lambda s: [c[0] for c in s.calls]

# a build with two files: record, both files, record again for the receipt; a fresh token each time
code, receipt, s, _ = run()
assert (code, receipt["id"], receipt["status"]) == (0, "7-1", "stored")
assert methods(s) == ["POST", "PUT", "PUT", "POST"] and s.files == {sha(SOURCE): SOURCE, sha(BINARY): BINARY}
assert len({c[2] for c in s.calls}) == 4 and all(c[2].startswith("Bearer oidc-") for c in s.calls)

# a failed build: the record alone
code, receipt, s, _ = run(FAILED_BUILD)
assert (code, methods(s)) == (0, ["POST"]) and receipt["missing"] == []

# transient trouble is retried: 5xx, a dropped connection, an expired token, rate limiting
code, _, s, out = run(faults=[("POST", 503, "busy"), ("POST", 401, "expired"), ("PUT", "drop", ""), ("PUT", 429, "slow down")])
assert code == 0 and methods(s) == ["POST"] * 3 + ["PUT"] * 4 + ["POST"], out
code, receipt, s, out = run(faults=[("POST", 500, "down")] * push.TRIES)
assert (code, receipt, len(s.calls)) == (1, None, push.TRIES) and "HTTP 500: down" in out

# the registry's refusals are final, and its reason is shown
for fault in (("POST", 403, "not an allowlisted branch"), ("POST", 404, "Not Found"), ("POST", 409, "another record"), ("POST", 422, "bad record"),
              ("POST", 413, "too large"), ("PUT", 422, "wrong bytes"), ("PUT", 404, "no such build")):
    code, receipt, s, out = run(faults=[fault])
    assert (code, receipt) == (1, None) and f"HTTP {fault[1]}: {fault[2]}" in out, (fault, out)
    assert methods(s) == (["POST"] if fault[0] == "POST" else ["POST", "PUT"]), fault
code, _, s, out = run(faults=[("PUT", "early", "over 100 MB")])
assert code == 1 and "::error::" in out

# nothing is sent when a file is not the one recorded, is missing or is outside its artifact, or
# when the record is of an earlier attempt
code, _, s, out = run(spoil=True)
assert (code, s.calls) == (1, []) and "sha256 differs" in out
for bad in ({"file": "gone.zip"}, {"file": "../record.json"}, {"artifact": "..", "file": "x"}):
    code, _, s, out = run({**OK, "binaries": [{**OK["binaries"][0], **bad}]})
    assert code == 1 and s.calls == [] and "no file" in out, bad
def link(whole_directory):
    def prepare(files):
        path = files / OK["binaries"][0]["artifact"] / ("" if whole_directory else OK["binaries"][0]["file"])
        path.rename(files / "elsewhere")
        path.symlink_to(files / "elsewhere")
    return prepare
for whole_directory in (False, True):  # the right bytes, but through a link
    code, _, s, out = run(prepare=link(whole_directory))
    assert code == 1 and s.calls == [] and "no file" in out
code, _, s, out = run(env={"GITHUB_RUN_ATTEMPT": "2"})
assert code == 1 and s.calls == [] and "re-run the summary job" in out

# an answer about another build, or without end, is no receipt; nor is one that never comes
code, receipt, _, out = run(FAILED_BUILD, id="7-2")
assert (code, receipt) == (1, None) and "answered for build '7-2', not 7-1" in out
code, receipt, _, out = run(FAILED_BUILD, padding=["x" * push.MAX_ANSWER])
assert (code, receipt) == (1, None) and "an answer over" in out

# one deadline for everything: the token, a transfer that keeps moving, and the wait between tries
push.DEADLINE = 0.3
for slow in ("token", "registry"):
    started = time.monotonic()
    code, _, s, out = run(slow=slow)
    assert code == 1 and "not stored within 0.3 seconds" in out and time.monotonic() - started < 5, out
    assert len(s.calls) == (slow == "registry"), "and it is not tried again"
push.DELAY = 60
code, _, _, out = run(faults=[("POST", 503, "busy")])
assert code == 1 and "not stored within" in out
push.DELAY = 0.001

# a token goes over https only, and the registry's words cannot start a workflow command
code, _, s, out = run(env={"REGISTRY": "http://registry.example"})
assert (code, s.calls) == (1, []) and "is not https" in out
push.DEADLINE = 60
code, _, _, out = run(faults=[("POST", 422, "bad\n::add-mask::x")])
assert code == 1 and "\n::add-mask" not in out and "bad ::add-mask::x" in out

# logs and check output: after the package files, for every job, inherited ones too, with a receipt of
# their own from after them; a failed build's are sent too
SENT = {"1/log": b"resolved", "2/log": b"built", "2/check": b"{}", "3/log": b"an earlier attempt's"}
for rec in (OK, FAILED_BUILD):
    code, receipt, s, out = run({**rec, "jobs": JOBS}, outputs=OUTPUTS, takes_outputs=True)
    assert (code, s.outputs, len(receipt["outputs_missing"]), s.new_receipt["outputs_missing"]) == (0, SENT, 3, []) and "::warning::" not in out, out
    assert methods(s) == [*(["POST", "PUT", "PUT"] if rec is OK else []), "POST", *["PUT"] * 4, "POST"]
code, receipt, s, out = run({**OK, "jobs": JOBS}, outputs=OUTPUTS)
assert (code, receipt["status"], methods(s)) == (0, "stored", ["POST", "PUT", "PUT", "POST"]), "a registry that does not know them"
assert s.new_receipt is None
assert out.count("::warning::") == 1 and "does not take logs" in out

# trouble with them is only a warning: refused, always failing, none staged, or not a plain file
for fault, tries in ((404, 1), (413, 1), (500, push.OUTPUT_TRIES)):
    code, receipt, s, out = run({**OK, "jobs": JOBS}, outputs=OUTPUTS, takes_outputs=True, output_fault=fault)
    assert (code, len(s.new_receipt["outputs_missing"]), out.count("::warning::")) == (0, 3, 4) and f"HTTP {fault}" in out, out
    assert len([c for c in s.calls if "/jobs/" in c[1]]) == 4 * tries and "\n::add-mask" not in out
code, receipt, s, out = run({**OK, "jobs": JOBS}, outputs={}, takes_outputs=True)
assert (code, s.outputs, out.count("there is no log")) == (0, {}, 3), out
def linked(files):
    (files / "outputs" / "2.log.gz").symlink_to(files / "record.json")
code, _, s, out = run({**OK, "jobs": JOBS}, outputs={"1.log.gz": b"resolved"}, takes_outputs=True, prepare=linked)
assert (code, s.outputs) == (0, {"1/log": b"resolved"}) and "build / source: there is no log" in out
push_outputs, push.push_outputs = push.push_outputs, lambda *a: 1 / 0  # a bug of ours
code, receipt, s, out = run({**OK, "jobs": JOBS}, outputs=OUTPUTS, takes_outputs=True)
assert (code, receipt["status"], s.new_receipt) == (0, "stored", None) and "::warning::" in out and "ZeroDivisionError" in out
push.push_outputs = push_outputs

# they have a deadline of their own; the receipt stays
push.OUTPUTS_DEADLINE = 0.3
for slow in ("outputs", "fifth token"):
    started = time.monotonic()
    code, receipt, s, out = run({**OK, "jobs": JOBS}, outputs=OUTPUTS, takes_outputs=True, slow=slow)
    assert (code, receipt["status"], s.new_receipt) == (0, "stored", None) and "no time left" in out, out
    assert time.monotonic() - started < 5 and len([c for c in s.calls if "/jobs/" in c[1]]) == (slow == "outputs"), "nothing is tried after that"
print("ok")
