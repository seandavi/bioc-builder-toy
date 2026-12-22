#!/usr/bin/env python3
"""Take the source package a job builds out of the source job's artifact, and nothing else.

Usage: take_source.py DOWNLOAD FILE SHA256 OUT

DOWNLOAD is a directory with the artifact's zip. Copies FILE to the new directory OUT, by record.py's
rules, and fails unless its sha256 is SHA256. Runs on every platform, on Python 3.9 and later.
"""
import sys
import zipfile
from pathlib import Path

from record import Rejected, take


def main(download, wanted, sha256, out):
    archives = list(Path(download).iterdir())
    if len(archives) != 1:
        raise Rejected(f"{len(archives)} artifacts, not one")
    taken = take(archives[0], wanted, Path(out))
    if not taken or taken["sha256"] != sha256:
        raise Rejected(f"{wanted} has sha256 {taken and taken['sha256']}, not {sha256!r}")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (Rejected, zipfile.BadZipFile) as e:
        sys.exit(f"::error::source artifact: {e}")
