#!/usr/bin/env python3
"""Push one finished build to the registry and keep its receipt.

Usage: push.py RECORD_JSON FILES_DIR RECEIPT_JSON

RECORD_JSON is the run's build record v2 and FILES_DIR the files it names, one directory per
artifact; record.py made both. Protocol (seandavi/bioc-infrastructure, ADR 0021):

    POST $REGISTRY/v1/builds                          the record -> {status, missing: [sha256], ...}
    PUT  $REGISTRY/v1/builds/{id}/files/{sha256}      each missing file
    POST again                                        status "stored": the answer is the receipt

Every call may be repeated safely. Each one carries a fresh GitHub OIDC token, since they expire in
minutes. Network errors, 5xx, 401 (an expired token), 408 and 429 are retried with backoff; any
other error is the registry's final word and fails at once with its reason. An answer that is too
long, or about another build, is an error too, and the whole push has a deadline.

PUSH_REQUIRED=true makes a registry without the endpoint (404) an error. Otherwise that is reported
and the exit status is 0. Writes `status` (stored, no-endpoint or failed) to $GITHUB_OUTPUT.
"""
import hashlib
import http.client
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlsplit

AUDIENCE = "https://registry.bioconductor.org"  # whatever $REGISTRY is
TRIES = 6
DELAY = 2.0  # seconds before the first retry, doubling: about a minute in all
TIMEOUT = 300  # seconds without progress on one connection
DEADLINE = 20 * 60  # seconds for the whole push; the job's timeout-minutes is above it
MAX_ANSWER = 1 << 20  # bytes; a receipt names at most 64 files
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


class Failed(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class NoEndpoint(Exception):
    pass


def send(method, url, bearer, body):
    """One request; body is bytes, or a Path to stream. Returns (status, answer)."""
    u = urlsplit(url)
    if u.scheme != "https" and u.hostname not in ("localhost", "127.0.0.1"):
        raise Failed(f"{u.scheme}://{u.hostname} is not https, and the request carries a token")
    connection = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
    conn = connection(u.netloc, timeout=TIMEOUT, blocksize=1 << 20)
    stream = open(body, "rb") if isinstance(body, Path) else None
    try:
        try:
            conn.request(method, u.path + (f"?{u.query}" if u.query else ""), body=stream or body, headers={
                "Authorization": f"Bearer {bearer}", "User-Agent": "bioc-builder-toy",
                "Content-Type": "application/octet-stream" if stream else "application/json",
                "Content-Length": str(body.stat().st_size if stream else len(body))})
        except (BrokenPipeError, ConnectionResetError):
            if conn.sock is None:
                raise
            # The server stopped reading: a refusal that came before the whole body did. Read it.
        r = conn.getresponse()
        answer = r.read(MAX_ANSWER + 1)
        if len(answer) > MAX_ANSWER:
            raise Failed(f"{method} {u.path}: HTTP {r.status} with an answer over {MAX_ANSWER} bytes")
        return r.status, answer
    finally:
        conn.close()
        if stream:
            stream.close()


def pause(seconds, until):
    if time.monotonic() + seconds > until:
        raise Failed(f"not stored within {DEADLINE} seconds")
    time.sleep(seconds)


def call(method, url, bearer, body=b"", until=float("inf")):
    """A request with retries, answered as parsed JSON. bearer() gives the token for each try."""
    for attempt in range(TRIES):
        pause(DELAY * 2 ** (attempt - 1) if attempt else 0, until)
        token, status = bearer(), None
        try:
            status, raw = send(method, url, token, body)
        except (OSError, http.client.HTTPException) as e:
            problem = f"{type(e).__name__}: {e}"
        else:
            try:
                answer = json.loads(raw)
            except ValueError:
                answer = None
            if 200 <= status < 300 and isinstance(answer, dict):
                return answer
            reason = answer.get("error") if isinstance(answer, dict) else None
            problem = f"HTTP {status}: {reason or raw[:300].decode('utf-8', 'replace')}"
            if 300 <= status < 500 and status not in (401, 408, 429):
                break
        print(" ".join(f"{method} {urlsplit(url).path}: {problem}".split()), file=sys.stderr)
    raise Failed(f"{method} {urlsplit(url).path}: {problem}", status)


def oidc_token():
    url = f"{os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']}&audience={quote(AUDIENCE, safe='')}"
    try:
        return call("GET", url, lambda: os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    except Failed as e:
        raise Failed(f"no OIDC token from GitHub: {e}")  # without its status, which is not the registry's


def package_files(rec, directory):
    """sha256 -> path of every package file the record names, each checked against its sha256."""
    root, files = Path(directory).resolve(), {}
    for f in [rec["tarball"], *rec["binaries"]]:
        if not f:
            continue
        name = f"{f['artifact']}/{f['file']}"
        path = root / f["artifact"] / f["file"]
        # a regular file at exactly that path: resolve() differs when any part of it is a link
        if not (NAME.fullmatch(f["artifact"]) and NAME.fullmatch(f["file"]) and path.resolve() == path and path.is_file()):
            raise Failed(f"no file {name}")
        with open(path, "rb") as opened:
            if hashlib.file_digest(opened, "sha256").hexdigest() != f["sha256"]:
                raise Failed(f"{name} is not the file the record names: its sha256 differs")
        files[f["sha256"]] = path
    return files


def push(registry, record, directory, bearer=oidc_token):
    """Push the build and return the receipt."""
    until = time.monotonic() + DEADLINE
    raw = Path(record).read_bytes()
    rec = json.loads(raw)
    run_id, run_attempt = rec["builder"]["run_id"], str(rec["builder"]["run_attempt"])
    if run_attempt != os.environ.get("GITHUB_RUN_ATTEMPT", run_attempt):
        raise Failed(f"the record is of attempt {run_attempt}, and a token can only push its own attempt: "
                     "re-run the summary job instead, which pushes again")
    files = package_files(rec, directory)
    builds, id = f"{registry}/v1/builds", f"{run_id}-{run_attempt}"
    missing = []
    for turn in range(TRIES):
        try:
            build = call("POST", builds, bearer, raw, until)
        except Failed as e:
            if e.status == 404:
                raise NoEndpoint(str(e))
            raise
        if build.get("id") != id:
            raise Failed(f"the registry answered for build {str(build.get('id'))[:100]!r}, not {id}")
        if build.get("status") == "stored":
            return build
        missing = build.get("missing") or []
        if not missing:  # still being finalized
            pause(DELAY * 2 ** turn, until)
        for digest in missing:
            if digest not in files:
                raise Failed(f"the registry asks for {digest}, which the record does not name")
            print(f"sending {files[digest].name} ({files[digest].stat().st_size} bytes)")
            call("PUT", f"{builds}/{id}/files/{digest}", bearer, files[digest], until)
    raise Failed(f"not stored after {TRIES} rounds, still missing: {', '.join(missing) or 'nothing'}")


def main(record, directory, receipt):
    failed = False
    try:
        build = push(os.environ["REGISTRY"].rstrip("/"), record, directory)
    except NoEndpoint as e:
        status, line = "no-endpoint", f"registry has no push endpoint ({e})"
        failed = os.environ.get("PUSH_REQUIRED") == "true"
    except Failed as e:
        status, line, failed = "failed", f"push failed: {e}", True
    else:
        Path(receipt).write_text(json.dumps(build, indent=2) + "\n")
        status = "stored"
        line = "; ".join([f"build {build.get('id')} stored, trust {build.get('trust')}", *(build.get("reasons") or [])])
    line = " ".join(line.split())  # the registry's words, on one line: a new one could start a workflow command
    print(f"::error::{line}" if failed else line)
    for var, text in (("GITHUB_OUTPUT", f"status={status}"), ("GITHUB_STEP_SUMMARY", f"### Registry\n\n{line}")):
        if os.environ.get(var):
            with open(os.environ[var], "a") as f:
                print(text, file=f)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:4]))
