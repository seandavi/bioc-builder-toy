"""python3 scripts/test_push.py: push.py against a local HTTP server that plays both the registry
and GitHub's OIDC token service."""
import contextlib
import hashlib
import io
import json
import os
import socket
import tempfile
import threading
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

    def do_GET(self):  # the token service: a new token every time
        s = self.server
        assert self.path == "/token?v=1&audience=https%3A%2F%2Fregistry.bioconductor.org", self.path
        assert self.headers["authorization"] == "Bearer request-token"
        s.tokens += 1
        self.answer(200, {"value": f"oidc-{s.tokens}"})

    def handle_call(self):
        s = self.server
        s.calls.append((self.command, self.path, self.headers["authorization"]))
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
                                     "missing": missing, "trust": "report", "reasons": ["a trial", *s.padding]})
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


def run(rec=OK, faults=(), env={}, spoil=False, prepare=lambda files: None, id="7-1", padding=()):
    """Runs push.py's main. Returns (exit status, step status, receipt or None, server, printed)."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), Registry)
    server.faults, server.calls, server.files, server.tokens = list(faults), [], {}, 0
    server.id, server.padding = id, padding
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp).resolve()
        for f, data in ((OK["tarball"], SOURCE), (OK["binaries"][0], b"other" if spoil else BINARY)):
            (tmp / f["artifact"]).mkdir()
            (tmp / f["artifact"] / f["file"]).write_bytes(data)
        (tmp / "record.json").write_text(json.dumps(rec))
        prepare(tmp)
        os.environ.update({"REGISTRY": base, "ACTIONS_ID_TOKEN_REQUEST_URL": f"{base}/token?v=1",
                           "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "request-token", "GITHUB_RUN_ATTEMPT": "1",
                           "GITHUB_OUTPUT": str(tmp / "output"), "GITHUB_STEP_SUMMARY": str(tmp / "summary"),
                           "PUSH_REQUIRED": "", **env})
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = push.main(tmp / "record.json", tmp, tmp / "receipt.json")
        receipt = tmp / "receipt.json"
        status = (tmp / "output").read_text().strip().removeprefix("status=")
        assert (tmp / "summary").read_text().startswith("### Registry")
        assert "oidc-" not in out.getvalue(), "tokens are never printed"
        server.shutdown()
        server.server_close()
        return code, status, json.loads(receipt.read_text()) if receipt.exists() else None, server, out.getvalue()


methods = lambda s: [c[0] for c in s.calls]

# a build with two files: record, both files, record again for the receipt; a fresh token each time
code, status, receipt, s, _ = run()
assert (code, status, receipt["id"], receipt["status"]) == (0, "stored", "7-1", "stored")
assert methods(s) == ["POST", "PUT", "PUT", "POST"] and s.files == {sha(SOURCE): SOURCE, sha(BINARY): BINARY}
assert len({c[2] for c in s.calls}) == 4 and all(c[2].startswith("Bearer oidc-") for c in s.calls)

# a failed build: the record alone
code, status, receipt, s, _ = run(FAILED_BUILD)
assert (code, status, methods(s)) == (0, "stored", ["POST"]) and receipt["missing"] == []

# transient trouble is retried: 5xx, a dropped connection, an expired token, rate limiting
code, status, _, s, out = run(faults=[("POST", 503, "busy"), ("POST", 401, "expired"), ("PUT", "drop", ""), ("PUT", 429, "slow down")])
assert (code, status) == (0, "stored") and methods(s) == ["POST"] * 3 + ["PUT"] * 4 + ["POST"], out
code, status, receipt, s, out = run(faults=[("POST", 500, "down")] * push.TRIES)
assert (code, status, receipt, len(s.calls)) == (1, "failed", None, push.TRIES) and "HTTP 500: down" in out

# the registry's refusals are final, and its reason is shown
for fault in (("POST", 403, "not an allowlisted branch"), ("POST", 409, "another record"), ("POST", 422, "bad record"),
              ("POST", 413, "too large"), ("PUT", 422, "wrong bytes"), ("PUT", 404, "no such build")):
    code, status, receipt, s, out = run(faults=[fault])
    assert (code, status, receipt) == (1, "failed", None) and f"HTTP {fault[1]}: {fault[2]}" in out, (fault, out)
    assert methods(s) == (["POST"] if fault[0] == "POST" else ["POST", "PUT"]), fault
code, status, _, s, out = run(faults=[("PUT", "early", "over 100 MB")])
assert (code, status) == (1, "failed") and "::error::" in out

# no endpoint yet: reported, and an error only when the push is required
code, status, receipt, s, out = run(faults=[("POST", 404, "Not Found")])
assert (code, status, receipt, methods(s)) == (0, "no-endpoint", None, ["POST"])
assert "registry has no push endpoint" in out and "::error::" not in out
code, status, _, _, out = run(faults=[("POST", 404, "Not Found")], env={"PUSH_REQUIRED": "true"})
assert (code, status) == (1, "no-endpoint") and "::error::" in out

# nothing is sent when a file is not the one recorded, is missing or is outside its artifact, or
# when the record is of an earlier attempt
code, status, _, s, out = run(spoil=True)
assert (code, status, s.calls) == (1, "failed", []) and "sha256 differs" in out
for bad in ({"file": "gone.zip"}, {"file": "../record.json"}, {"artifact": "..", "file": "x"}):
    code, _, _, s, out = run({**OK, "binaries": [{**OK["binaries"][0], **bad}]})
    assert code == 1 and s.calls == [] and "no file" in out, bad
def link(whole_directory):
    def prepare(files):
        path = files / OK["binaries"][0]["artifact"] / ("" if whole_directory else OK["binaries"][0]["file"])
        path.rename(files / "elsewhere")
        path.symlink_to(files / "elsewhere")
    return prepare
for whole_directory in (False, True):  # the right bytes, but through a link
    code, _, _, s, out = run(prepare=link(whole_directory))
    assert code == 1 and s.calls == [] and "no file" in out
code, _, _, s, out = run(env={"GITHUB_RUN_ATTEMPT": "2"})
assert code == 1 and s.calls == [] and "re-run the summary job" in out

# an answer about another build, or without end, is no receipt; nor is one that never comes
code, status, receipt, _, out = run(FAILED_BUILD, id="7-2")
assert (code, status, receipt) == (1, "failed", None) and "answered for build '7-2', not 7-1" in out
code, status, receipt, _, out = run(FAILED_BUILD, padding=["x" * push.MAX_ANSWER])
assert (code, status, receipt) == (1, "failed", None) and "an answer over" in out
push.DEADLINE = 0.002
code, status, _, _, out = run(faults=[("POST", 503, "busy")] * push.TRIES)
assert (code, status) == (1, "failed") and "not stored within" in out

# a token goes over https only, and the registry's words cannot start a workflow command
code, status, _, s, out = run(env={"REGISTRY": "http://registry.example"})
assert (code, status, s.calls) == (1, "failed", []) and "is not https" in out
push.DEADLINE = 60
code, _, _, _, out = run(faults=[("POST", 422, "bad\n::add-mask::x")])
assert code == 1 and "\n::add-mask" not in out and "bad ::add-mask::x" in out
print("ok")
