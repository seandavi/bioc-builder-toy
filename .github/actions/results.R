first <- tools:::check_packages_in_dir_results('.')[1]
package <- names(first)
results <- first[[1]]
write_output <- function(key, value){
  cat(paste0(key, '=', value, '\n'), file = Sys.getenv("GITHUB_OUTPUT"), append = TRUE)
}
write_output('CHECKSTATUS', results$status)

# Containers with a cgroup memory limit: the kernel kills the process that
# exceeds it, and R CMD check only shows 'Killed'. Say why in an annotation.
report_oom_kills <- function(){
  events <- '/sys/fs/cgroup/memory.events'
  if(!file.exists(events)) return()
  lines <- strsplit(readLines(events, warn = FALSE), ' ', fixed = TRUE)
  values <- setNames(as.numeric(vapply(lines, `[`, '', 2)), vapply(lines, `[`, '', 1))
  kills <- values['oom_kill']
  if(is.na(kills) || kills < 1) return()
  limit <- readLines('/sys/fs/cgroup/memory.max', warn = FALSE)[1]
  limit <- if(identical(limit, 'max')) 'the available memory' else
    sprintf('the memory limit of %.0f GB', as.numeric(limit) / 1024^3)
  msg <- sprintf(paste('A process was killed %d time(s) because it exceeded %s.',
    'If R CMD check shows "Killed", your package (e.g. tests or examples) uses too much memory.'),
    as.integer(kills), limit)
  cat(sprintf("::error title=Out of memory::%s\n", msg))
}
try(report_oom_kills())
writeLines(results$lines, 'checkresults.txt')

if(results$status == 'FAILURE'){
  details <- tools:::check_packages_in_dir_details('.')
  writeLines(paste(format(details), collapse = "\n\n"), "checkdetails.txt")
  errors <- details[details$Status=='FAILURE',]
  errors$Flags <- NULL
  errors$Package <- NULL
  errmsg <- paste(format(errors), collapse = "\n\n")
  cat(sprintf("::error file=%s::%s\n", package, gsub("\n", "%0A", errmsg, fixed = TRUE)))
  quit(status = 1)
} else if(results$status == 'ERROR'){
  details <- tools:::check_packages_in_dir_details('.')
  writeLines(paste(format(details), collapse = "\n\n"), "checkdetails.txt")
  errors <- details[details$Status=='ERROR',]
  errors$Flags <- NULL
  errors$Package <- NULL
  errmsg <- paste(format(errors), collapse = "\n\n")
  cat(sprintf("::error file=%s::%s\n", package, gsub("\n", "%0A", errmsg, fixed = TRUE)))
  quit(status = 1)
} else if(results$status == 'WARNING'){
  details <- tools:::check_packages_in_dir_details('.')
  writeLines(paste(format(details), collapse = "\n\n"), "checkdetails.txt")
  errors <- details[details$Status=='WARNING',]
  errors$Flags <- NULL
  errors$Package <- NULL
  errmsg <- paste(format(errors), collapse = "\n\n")
  cat(sprintf("::warning file=%s::%s\n", package, gsub("\n", "%0A", errmsg, fixed = TRUE)))
}
