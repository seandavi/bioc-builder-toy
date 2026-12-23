#!/usr/bin/env python3
"""Push one finished build to the registry and keep its receipt.

Usage: push.py RECORD_JSON FILES_DIR RECEIPT_JSON
       push.py RECORD_JSON FILES_DIR RECEIPT_JSON OUTPUTS_DIR NEW_RECEIPT_JSON

RECORD_JSON is the run's build record v2 and FILES_DIR the files it names, one directory per
artifact; record.py made both. The first form pushes them and writes the receipt.
Protocol (seandavi/bioc-infrastructure, ADR 0021):

    POST $REGISTRY/v1/builds                          the record -> {status, missing: [sha256], ...}
    PUT  $REGISTRY/v1/builds/{id}/files/{sha256}      each missing file
    POST again                                        status "stored": the answer is the receipt

Every call may be repeated safely. Each one carries a fresh GitHub OIDC token, since they expire in
minutes. Network errors, 5xx, 401 (an expired token), 408 and 429 are retried with backoff; any
other error is the registry's final word and fails at once with its reason. An answer that is too
long, or about another build, is an error too. One deadline covers the whole push: tokens, transfers
and retries. A push that ends without a receipt exits with status 1.

The second form comes after that, as a step of its own, and sends the jobs' logs and check output,
which outputs.py put in OUTPUTS_DIR (seandavi/bioc-infrastructure#384). It has OUTPUTS_DEADLINE:

    PUT  $REGISTRY/v1/builds/{id}/jobs/{job_id}/log      each job of the record, gzipped
    PUT  $REGISTRY/v1/builds/{id}/jobs/{job_id}/check    the same, for a job that has any
    POST again                                           NEW_RECEIPT_JSON, with what is missing now

Trouble with those is a warning, not an exit status. RECEIPT_JSON is only read, so it stays good.
It is one script with two forms because `python3 -I`, which push runs, cannot import a sibling.
"""
import hashlib
import http.client
import json
import os
import re
import signal
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlsplit

AUDIENCE = "https://registry.bioconductor.org"  # whatever $REGISTRY is
TRIES = 10
DELAY = 2.0  # seconds before the first retry, doubling up to MAX_DELAY: about five minutes in all, since
MAX_DELAY = 60  # the registry has lost its database for over a minute at a time (bioc-infrastructure#372)
TIMEOUT = 300  # seconds without progress on one connection
DEADLINE = 20 * 60  # seconds for the whole push, whatever it is doing then; the job's timeout-minutes is above it
OUTPUTS_DEADLINE = 5 * 60  # seconds for all logs and check output; their step's timeout-minutes is above it
OUTPUT_TRIES = 4  # for each of them, so that one the registry cannot take leaves time for the others
MAX_ANSWER = 1 << 20  # bytes; a receipt names at most 64 files
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


class Failed(Exception):
    pass


class Expired(Exception):
    """The time is up. Not a Failed, so that nothing that handles one call's failure goes on after it."""


def warn(text):
    print(" ".join(f"::warning::{text}".split()))


def send(method, url, bearer, body, content_type):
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
                "Authorization": f"Bearer {bearer}", "User-Agent": "bioc-package-builder",
                "Content-Type": content_type,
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


def call(method, url, bearer, body=b"", content_type="application/json", tries=TRIES):
    """A request with retries, answered as parsed JSON. bearer() gives the token for each try."""
    for attempt in range(tries):
        time.sleep(min(DELAY * 2 ** (attempt - 1), MAX_DELAY) if attempt else 0)
        token = bearer()
        try:
            status, raw = send(method, url, token, body, content_type)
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
    raise Failed(f"{method} {urlsplit(url).path}: {problem}")


def oidc_token():
    url = f"{os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']}&audience={quote(AUDIENCE, safe='')}"
    try:
        return call("GET", url, lambda: os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    except Failed as e:
        raise Failed(f"no OIDC token from GitHub: {e}")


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
        build = call("POST", builds, bearer, raw)
        if build.get("id") != id:
            raise Failed(f"the registry answered for build {str(build.get('id'))[:100]!r}, not {id}")
        if build.get("status") == "stored":
            return build
        missing = build.get("missing") or []
        if not missing:  # still being finalized
            time.sleep(min(DELAY * 2 ** turn, MAX_DELAY))
        for digest in missing:
            if digest not in files:
                raise Failed(f"the registry asks for {digest}, which the record does not name")
            print(f"sending {files[digest].name} ({files[digest].stat().st_size} bytes)")
            call("PUT", f"{builds}/{id}/files/{digest}", bearer, files[digest], "application/octet-stream")
    raise Failed(f"not stored after {TRIES} rounds, still missing: {', '.join(missing) or 'nothing'}")


def push_outputs(registry, record, directory, outputs, build, bearer=oidc_token):
    """Push the logs and check output of a stored build; returns its new receipt, None if nothing was sent."""
    if "outputs_missing" not in build:
        warn("this registry does not take logs and check output yet: none sent")
        return None
    root = Path(outputs).resolve()
    for job in json.loads(Path(record).read_bytes())["jobs"]:
        for kind in ("log", "check"):
            path = root / f"{job['job_id']}.{kind}.gz"
            if path.resolve() != path or not path.is_file():
                if kind == "log":  # not every job has check output
                    warn(f"{job['name']}: there is no log to send")
                continue
            print(f"sending the {kind} of {job['name']} ({path.stat().st_size} bytes)")
            try:
                call("PUT", f"{registry}/v1/builds/{build['id']}/jobs/{job['job_id']}/{kind}", bearer, path,
                     "application/gzip", OUTPUT_TRIES)
            except Failed as e:
                warn(f"{job['name']}: {kind} not sent: {e}")
    return push(registry, record, directory, bearer)


def expired(*_):
    raise Expired(f"not stored within {DEADLINE} seconds")


def main(record, directory, receipt):
    failed = False
    # An alarm, since a socket's timeout starts again with every byte: this ends a transfer under way.
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, DEADLINE)
    registry = os.environ["REGISTRY"].rstrip("/")
    try:
        build = push(registry, record, directory)
        signal.setitimer(signal.ITIMER_REAL, 0)
    except (Failed, Expired) as e:
        signal.setitimer(signal.ITIMER_REAL, 0)
        line, failed = f"push failed: {e}", True
    else:
        Path(receipt).write_text(json.dumps(build, indent=2) + "\n")
        line = "; ".join([f"build {build.get('id')} stored, trust {build.get('trust')}", *(build.get("reasons") or [])])
    line = " ".join(line.split())  # the registry's words, on one line: a new one could start a workflow command
    print(f"::error::{line}" if failed else line)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            print(f"### Registry\n\n{line}", file=f)
    return int(failed)


def main_outputs(record, directory, receipt, outputs, new_receipt):
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, OUTPUTS_DEADLINE)
    try:
        build = push_outputs(os.environ["REGISTRY"].rstrip("/"), record, directory, outputs,
                             json.loads(Path(receipt).read_bytes()))
        signal.setitimer(signal.ITIMER_REAL, 0)
        if build:
            Path(new_receipt).write_text(json.dumps(build, indent=2) + "\n")
    except Expired:
        warn("no time left for logs and check output: the registry may lack some")
    except Exception as e:
        signal.setitimer(signal.ITIMER_REAL, 0)
        warn(f"logs and check output: {type(e).__name__}: {e}")


if __name__ == "__main__":
    sys.exit((main if len(sys.argv) == 4 else main_outputs)(*sys.argv[1:]))
