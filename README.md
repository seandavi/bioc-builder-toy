# bioc-builder-toy

A toy: build any R package from a git URL on GitHub Actions, using
[r-universe's reusable `build.yml`](https://github.com/r-universe-org/workflows/blob/v3/.github/workflows/build.yml)
without a universe monorepo or r-universe's deploy step.

One dispatch runs the r-universe matrix, minus R-oldrel: source package and vignettes,
R CMD check and binaries on Linux, Windows and macOS, WebAssembly, and BiocCheck.
Results stay as run artifacts (`package-*`, `bioc-checks`, `record`).

After that, `docker.yml` builds the same source tarball into Linux binaries inside
`bioconductor/bioconductor_docker` (x86_64 and arm64; the image tag is the branch when `ref`
(or `branch`, for a sha) is a `RELEASE_3_xx` branch, otherwise `devel`, pinned to its per-arch
digests when the run starts), as artifacts `package-docker-<tag>-<arch>`. These
are what Bioconductor's container-binaries repository serves. Each job also tries loading
r-universe's Linux binary from the same run in that image and reports the result in the run
summary. Skip it with `docker` in `skip`.

Every run, failed ones included, ends with `record.json` (artifact `record`): build record v2
([bioc-infrastructure#288](https://github.com/seandavi/bioc-infrastructure/issues/288)), the
record registry-next reads to take a build in. It names the commit built, every job with its
config, R version and verdict, and every package file with its artifact, sha256 and, for the
docker binaries, image digest and distro. `scripts/record.py` writes it (`python3
scripts/test_record.py` checks it), and the run attests the files it names. Only runs of `main`
are meant to count: registry-next's allowlist (bioc-infrastructure#297) is to pin this workflow on
`refs/heads/main`, so builds dispatched from
other branches are never taken in.

```sh
just build https://git.bioconductor.org/packages/BiocBaseUtils   # one package, devel
just build https://git.bioconductor.org/packages/BiocBaseUtils RELEASE_3_24  # release
just build https://github.com/you/pkg main "macos windows wasm"   # GitHub repo, Linux only
just build-all                                                    # every line in packages.txt
just runs; just fetch <run-id>
```

Dispatching needs write access to the repository. Otherwise fork it, enable the fork's
workflows in its Actions tab, and point `gh` at the fork with
`gh repo set-default <you>/bioc-builder-toy`.

[`just`](https://github.com/casey/just) is optional: each recipe is one `gh` command, e.g.
`gh workflow run build-package.yml -f repository=<url> -f ref=<branch|sha>`. The workflow
also takes `subdir`, `skip`, `universe`, `branch` (the upstream branch when `ref` is a sha)
and `run_id` (shown in the run name).

Dependencies come from the r-universe that matches the branch: `bioc-release.r-universe.dev`
(`universe: bioc-release`) when `ref` (or `branch`, for a sha) is a `RELEASE_3_xx` branch,
otherwise `bioc.r-universe.dev` (`universe: bioc`, devel). The Docker job takes dependency
sources from the same universe. To use another universe, dispatch with
`gh workflow run build-package.yml ... -f universe=<name>`.

`build.yml` is vendored as `.github/workflows/rubuild.yml` (pinned upstream commit, one
local change: no oldrel builds). Resync it deliberately.
