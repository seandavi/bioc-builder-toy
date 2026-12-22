# bioc-builder-toy

A toy: build any R package from a git URL on GitHub Actions, using
[r-universe](https://github.com/r-universe-org/actions)'s container image and its actions to
install dependencies, build and check, without a universe or r-universe's deploy step.

One dispatch builds one commit on the one R version its Bioconductor branch uses, and pushes the
finished build to the Bioconductor registry. Everything stays as run artifacts too (`package-*`,
`bioc-checks`, `record`, `receipt`).

## Jobs

Each job's name ends in its *config*, which is also what the build record calls it. A dashboard can
map a job to a platform by that prefix. A skipped matrix job keeps its unexpanded name
(`build / macos-${{ inputs.r }}-${{ matrix.arch }}`), so match the start, not the whole.

| Job | What it does |
|---|---|
| `resolve` | Turns the ref into a commit; picks the R version and images |
| `build / source` | Source package, with vignettes (`R CMD build`) |
| `build / linux-<r>-<arch>` | Binary and `R CMD check` on Linux |
| `build / windows-<r>-<arch>` | The same on Windows |
| `build / macos-release-<arch>` | The same on macOS, release only |
| `build / bioc-checks` | BiocCheck |
| `docker / docker-<tag>-<arch>` | Linux binary built in `bioconductor/bioconductor_docker` |
| `summary` | Writes and attests the build record |
| `push` | Sends the build to the registry |

`<r>` is `release` or `devel`, `<tag>` is `devel` or `RELEASE_3_xx`, `<arch>` is `x86_64` or
`arm64`. A package without compiled code gets `x86_64` only on Linux and Windows, and `arm64` only
on macOS; the docker jobs always run both. Verdicts are `OK`, `NOTE`, `WARNING`, `ERROR` or `FAIL`:
a job can end green with a `WARNING`.

The docker binaries are what Bioconductor's container-binaries repository serves. Each docker job
also tries loading the run's own r-universe-style Linux binary in that image and reports the result
in the run summary.

## Versions

| Branch | R | Linux image | Dependencies from |
|---|---|---|---|
| `RELEASE_3_xx` | release (4.6) | `base-image`, release | `bioc-release.r-universe.dev` |
| `devel`, or a sha without `branch` | devel (4.7) | `base-image`, devel | `bioc.r-universe.dev` |

There is no macOS job for devel: neither CRAN nor r-universe has package binaries for R-devel on
macOS.

- Actions are pinned by commit. r-universe's actions call a few others (`actions/cache`,
  `actions/download-artifact`) by tag, which this repository cannot pin.
- `ghcr.io/r-universe-org/base-image` is pinned by digest in the `resolve` job of
  `build-package.yml`, so R on Linux changes only when someone changes it there. To update, take the
  new digest from `docker buildx imagetools inspect ghcr.io/r-universe-org/base-image:devel`.
- `bioconductor_docker` is resolved from its tag to per-arch digests when the run starts.
- R on Windows comes from r-universe's `setup-r` action: a fixed release, but the current daily
  build for devel.
- Dependencies are whatever the repositories serve at that moment.

The record names the image each job ran in and each job's full R version.

## The source package

It is what plain `R CMD build` makes from a checkout of the commit: the author's own vignette format,
no added files, no r-universe fields. One thing is added, four `DESCRIPTION` fields in the form
Bioconductor's builders write them, because an installed package is then traceable to its commit and
Bioconductor's `VIEWS` lists them:

```
git_url: https://git.bioconductor.org/packages/BiocBaseUtils
git_branch: devel
git_last_commit: 1a2b3c4
git_last_commit_date: 2026-12-01
```

BiocCheck warns that it does not know these fields, as it does for Bioconductor's own tarballs.

If a vignette fails to build, so does the package, as on Bioconductor's builders. r-universe would
publish it without vignettes. Submodules are not fetched.

`rubuild.yml` started as r-universe's `build.yml`. Its source job is ours
(`scripts/source_checkout.sh`, `scripts/source_info.R`), in place of `r-universe-org/build-source`,
which [rewrites the package](https://seandavi.github.io/bioc-infrastructure/r-universe-tarballs.html).

## The record and the push

Every run, failed ones included, ends with `record.json` (artifact `record`): build record v2
([bioc-infrastructure#288](https://github.com/seandavi/bioc-infrastructure/issues/288)). It names
the commit built, every job with its config, R version, image and verdict, and every package file
with its artifact and sha256. `scripts/record.py` writes it, and the run attests the files it names.

The `push` job then sends the record and those files to the registry
([ADR 0021](https://seandavi.github.io/bioc-infrastructure/adr/0021-builders-push-finished-builds-the-registry-only-listens.html))
with `scripts/push.py`. It identifies itself with the run's GitHub OIDC token, so there is no secret
to store. Once the registry has every file it answers with a receipt, kept as artifact `receipt`.
Stored does not mean published: the registry decides that separately. A refusal, or a file that no
longer matches the record, fails the job with the reason.

- To push again, re-run the `summary` job, not `push`: a token can push only its own attempt, and
  `summary` writes the new attempt's record.
- The registry accepts builds from this workflow on `main` only.
- Only runs of `main` push. The job uses the environment `registry-push`, which is limited to `main`
  and which the registry requires in the token. No other job may use it.
- Repository variable `REGISTRY_PUSH`: unset, a registry without the endpoint is reported and the
  run still passes; `required` makes that an error (set it once the endpoint is live); `off` never
  pushes. `REGISTRY` overrides the registry's URL.

Jobs that run package code (`build / *`, `docker / *`) have a read-only token and cannot request an
OIDC token. `summary` and `push` run no package code.

## Use

```sh
just build https://git.bioconductor.org/packages/BiocBaseUtils   # one package, devel
just build https://git.bioconductor.org/packages/BiocBaseUtils RELEASE_3_24  # release
just build https://github.com/you/pkg main "macos windows"        # GitHub repo, Linux only
just build-all                                                    # every line in packages.txt
just runs; just fetch <run-id>
```

Dispatching needs write access to the repository. Otherwise fork it, enable the fork's
workflows in its Actions tab, and point `gh` at the fork with
`gh repo set-default <you>/bioc-builder-toy`. The registry refuses a fork's builds, so set its
repository variable `REGISTRY_PUSH` to `off`.

[`just`](https://github.com/casey/just) is optional: each recipe is one `gh` command, e.g.
`gh workflow run build-package.yml -f repository=<url> -f ref=<branch|sha>`. The workflow
also takes `subdir`, `skip`, `universe`, `branch` (the upstream branch when `ref` is a sha)
and `run_id` (shown in the run name).

`skip` takes any of `linux`, `windows`, `macos` and `docker`. To take dependencies from another
r-universe, add `-f universe=<name>`.

Tests: `just test`.
