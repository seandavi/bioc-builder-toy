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

cd "./$subdir"
# Any git_* field already there is replaced. Blank lines go too: a field after one would start a
# second DCF record. LC_ALL=C because not every DESCRIPTION is valid UTF-8.
LC_ALL=C sed -i -E -e '/^[[:space:]]*$/d' -e '/^git_(url|branch|last_commit|last_commit_date):/d' -e '$a\' DESCRIPTION
{
  echo "git_url: $url"
  [ -z "$branch" ] || echo "git_branch: $branch"
  git log -1 --abbrev=7 --date=short --format='git_last_commit: %h%ngit_last_commit_date: %cd'
} >> DESCRIPTION
