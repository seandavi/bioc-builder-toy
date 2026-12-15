# bioc-builder-toy

A toy: build any R package from a git URL on GitHub Actions, using
[r-universe's reusable `build.yml`](https://github.com/r-universe-org/workflows/blob/v3/.github/workflows/build.yml)
without a universe monorepo or r-universe's deploy step.

One dispatch runs the r-universe matrix, minus R-oldrel: source package and vignettes,
R CMD check and binaries on Linux, Windows and macOS, WebAssembly, and BiocCheck.
Results stay as run artifacts (`package-*`, `bioc-checks`, `result`).

After that, `docker.yml` builds the same source tarball into Linux binaries inside
`bioconductor/bioconductor_docker` (x86_64 and arm64; the image tag is the branch when `ref`
(or `branch`, for a sha) is a `RELEASE_3_xx` branch, otherwise `devel`), as artifacts `package-docker-<tag>-<arch>`. These
are what Bioconductor's container-binaries repository serves. Each job also tries loading
r-universe's Linux binary from the same run in that image and reports the result in the run
summary. Skip it with `docker` in `skip`.

```sh
just build https://git.bioconductor.org/packages/BiocBaseUtils   # one package, devel
just build https://git.bioconductor.org/packages/BiocBaseUtils RELEASE_3_24  # release
just build https://github.com/you/pkg main "macos windows wasm"   # GitHub repo, Linux only
just build-all                                                    # every line in packages.txt
just runs; just fetch <run-id>
```

Dependencies come from the r-universe that matches the branch: `bioc-release.r-universe.dev`
(`universe: bioc-release`) when `ref` (or `branch`, for a sha) is a `RELEASE_3_xx` branch,
otherwise `bioc.r-universe.dev` (`universe: bioc`, devel). The Docker job takes dependency
sources from the same universe. To use another universe, dispatch with
`gh workflow run build-package.yml ... -f universe=<name>`.

`build.yml` is vendored as `.github/workflows/rubuild.yml` (pinned upstream commit, one
local change: no oldrel builds). Resync it deliberately.
