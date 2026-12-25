# Ours, not r-universe's. The registry's candidates (bioc-infrastructure#440) before every other repository: the newest
# version of each Bioconductor package that any trusted builder has built. They come first, so of equal versions theirs
# is taken; r-universe stays behind them, for what they lack and for when the registry does not answer.
use_candidates <- function() {
  url <- Sys.getenv("CANDIDATES")
  if (!nzchar(url) || "candidates" %in% names(getOption("repos"))) return(invisible())
  # Linux binaries are in repositories of their own, laid out as r-universe's are.
  if (grepl("linux", R.version$platform)) {
    codename <- sub("^VERSION_CODENAME=", "", grep("^VERSION_CODENAME=", readLines("/etc/os-release"), value = TRUE))
    url <- sprintf("%s/bin/linux/%s-%s/%s", url, codename, R.version$arch, getRversion()[, 1:2])
  }
  options(repos = c(candidates = url, getOption("repos")))
}
