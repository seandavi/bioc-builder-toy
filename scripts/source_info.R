# Usage: Rscript source_info.R PKGDIR DEPSDIR
#
# What the build needs to know about a checked-out package, as step outputs, and a stub package
# DEPSDIR/<pkg>_<version>.tar.gz for r-universe's linux-deps action, which reads the dependencies
# out of a tarball's DESCRIPTION. System packages go in the stub's Config/pak/sysreqs, where that
# action looks for them; r-universe writes that field into the package itself.
args <- commandArgs(TRUE)
desc <- as.list(read.dcf(file.path(args[1], "DESCRIPTION"))[1, ])
output <- function(key, value) cat(key, "=", value, "\n", sep = "", file = Sys.getenv("GITHUB_OUTPUT"), append = TRUE)
output("package", desc$Package)
output("version", desc$Version)
output("ostype", desc$OS_type)
output("rversion", format(getRversion()))
output("sourcepkg", paste0(desc$Package, "_", desc$Version, ".tar.gz"))
output("compiled", if (dir.exists(file.path(args[1], "src"))) "yes")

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
lookup <- "writeLines(as.character(unlist(pak::pkg_sysreqs(commandArgs(TRUE), upgrade = FALSE)$packages$system_packages)))"
sysreqs <- system2("Rscript", c("-e", shQuote(lookup), shQuote(paste0("local::", normalizePath(args[1])))),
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
tarball <- file.path(args[2], paste0(desc$Package, "_", desc$Version, ".tar.gz"))
if (system2("tar", c("czf", shQuote(tarball), "-C", shQuote(args[2]), desc$Package))) stop("tar failed")
