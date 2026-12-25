# Usage: Rscript source_info.R PKGDIR DEPSDIR SOURCEPKG
#
# What it takes to build a checked-out package, as step outputs, and a stub package
# DEPSDIR/SOURCEPKG for r-universe's linux-deps action, which reads the dependencies
# out of a tarball's DESCRIPTION. System packages go in the stub's Config/pak/sysreqs, where that
# action looks for them; r-universe writes that field into the package itself.
args <- commandArgs(TRUE)
here <- dirname(sub("^--file=", "", grep("^--file=", commandArgs(), value = TRUE)))
candidates <- normalizePath(file.path(here, "../.github/actions/candidates.R"))
source(candidates)
use_candidates()
desc <- as.list(read.dcf(file.path(args[1], "DESCRIPTION"))[1, ])
# SOURCEPKG is from resolve.py, which validated the name and version; R must read the same ones.
stopifnot(identical(paste0(desc$Package, "_", desc$Version, ".tar.gz"), args[3]))
output <- function(key, value) cat(key, "=", value, "\n", sep = "", file = Sys.getenv("GITHUB_OUTPUT"), append = TRUE)
output("rversion", format(getRversion()))

# Toolchains the Windows and macOS jobs install only when asked to
split_deps <- function(x) trimws(sub("\\(.*", "", unlist(strsplit(as.character(x), ","))))
fields <- c("Depends", "Imports", "LinkingTo", "Suggests")
direct <- setdiff(split_deps(unlist(desc[c(fields, "VignetteBuilder")])), "")
deps <- c(desc$Package, direct, unlist(tools::package_dependencies(direct, recursive = TRUE)))
sysreq <- function(pattern) isTRUE(grepl(pattern, desc$SystemRequirements, ignore.case = TRUE))
output("jags", if (any(c("rjags", "runjags") %in% deps)) "true")
output("quarto", if ("quarto" %in% deps) "true")
output("golang", if (sysreq("golang")) "true")
output("cargo", if (sysreq("cargo|rustc")) "true")

# System packages, from pak's database, the way r-universe's build-source finds them. In a process
# of its own because pak can hang. A failed lookup is not fatal: the image already has most system
# packages, and the build log says what is missing.
install.packages("pak", repos = "https://r-lib.github.io/p/pak/devel/source/linux-gnu/x86_64")
lookup <- "source(commandArgs(TRUE)[2]); use_candidates(); writeLines(as.character(unlist(pak::pkg_sysreqs(commandArgs(TRUE)[1], upgrade = FALSE)$packages$system_packages)))"
sysreqs <- system2("Rscript", c("-e", shQuote(lookup), shQuote(paste0("local::", normalizePath(args[1]))), shQuote(candidates)),
                   stdout = TRUE, timeout = 180)
if (length(attr(sysreqs, "status"))) {
  message("::warning::pak could not look up system requirements")
  sysreqs <- character()
}
sysreqs <- grep("^[a-z0-9][a-z0-9.+-]+$", unique(sysreqs), value = TRUE)
sysreqs <- paste(grep("libcurl|pandoc|cargo|rustc", sysreqs, value = TRUE, invert = TRUE), collapse = " ")
output("sysreqs", sysreqs)

# Also installed, though a package may not declare them: tinytex, which the image's pdflatex wrapper
# calls and which only its release R has, and what many knitr vignettes use without saying so.
direct <- union(direct, c("tinytex", if (length(desc$VignetteBuilder)) c("rmarkdown", "markdown")))
stub <- c(desc[c("Package", "Version")], Suggests = paste(setdiff(direct, "R"), collapse = ", "),
          if (nzchar(sysreqs)) c("Config/pak/sysreqs" = sysreqs))
dir.create(file.path(args[2], desc$Package), recursive = TRUE)
write.dcf(stub, file.path(args[2], desc$Package, "DESCRIPTION"))
tarball <- file.path(args[2], args[3])
if (system2("tar", c("czf", shQuote(tarball), "-C", shQuote(args[2]), shQuote(desc$Package)))) stop("tar failed")
