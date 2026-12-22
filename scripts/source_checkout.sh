#!/usr/bin/env bash
# Check out one commit of a package and add Bioconductor's git_* fields to its DESCRIPTION.
#
# Usage: source_checkout.sh URL COMMIT BRANCH DIR [SUBDIR]
#
# The four fields are the only change made to the source: the same names and formats
# Bioconductor's builders write, which VIEWS and an installed package's packageDescription() show.
# Submodules are not fetched; Bioconductor's builders don't either.
set -euo pipefail
url=$1 commit=$2 branch=$3 dir=$4 subdir=${5:-}

git init -q "$dir"
cd "$dir"
git fetch -q --depth 1 "$url" "$commit"
git checkout -q FETCH_HEAD
[ "$(git rev-parse HEAD)" = "$commit" ]
description=${subdir:+$subdir/}DESCRIPTION
case $(git ls-tree HEAD -- "$description") in
  "100644 blob "* | "100755 blob "*) ;;
  *) echo "::error::$description is not a regular file"; exit 1 ;;
esac
# The fields go at the end of the first record, since R reads no further, and replace whole fields of
# those names there, continuation lines included. LC_ALL=C: not every DESCRIPTION is valid UTF-8.
fields=$(
  echo "git_url: $url"
  [ -z "$branch" ] || echo "git_branch: $branch"
  git log -1 --abbrev=7 --date=short --format='git_last_commit: %h%ngit_last_commit_date: %cd'
)
new=$(mktemp)  # outside the package, under a name nothing has
FIELDS=$fields LC_ALL=C awk '
  done { print; next }
  /^[[:space:]]*$/ { if (started) { print ENVIRON["FIELDS"]; print; done = 1 }; next }
  { started = 1 }
  /^[^[:space:]]/ { drop = /^git_(url|branch|last_commit|last_commit_date)[[:space:]]*:/ }
  !drop
  END { if (!done) print ENVIRON["FIELDS"] }
' "$description" > "$new"
cat "$new" > "$description"  # keeps the file's mode
rm "$new"
