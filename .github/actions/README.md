# Vendored r-universe actions

Copied from [r-universe-org/actions](https://github.com/r-universe-org/actions) at commit
`f2bcdeb07a19d2d92ad1a0524fb197e550753187` (v12), by Jeroen Ooms, MIT license (`LICENSE`). Only the
actions `rubuild.yml` uses are here.

They are copied, not referenced, because upstream saves tool caches after package code has run and
calls other actions by tag. Our changes, each marked `Local change` in the file:

- no `actions/cache` steps (`macos-prep`, `windows-prep`);
- every action they call is pinned by commit;
- the source package is downloaded by artifact id (`source-artifact`), not by name;
- file names reach the shell as environment variables, not pasted into the script.

To see them all: `diff -r <upstream checkout> .github/actions`. To update, copy the new versions
over these and make the changes again.
