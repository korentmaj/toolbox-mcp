---
name: ripgrep-search
summary: Search file contents recursively with ripgrep, with line numbers and smart case.
kind: cli
keywords: [grep, search, find, text, code, ripgrep, rg, files]
run: rg --line-number --smart-case "{pattern}" "{path}"
inputs:
  pattern:
    type: string
    required: true
    description: Regular expression to look for
  path:
    type: string
    required: true
    description: File or folder to search
updated: 2026-12-17
---

Uses `rg` (ripgrep). It skips files listed in `.gitignore`, hidden files and binary files by default.

Useful additions to the command:

- `--glob "*.ts"` limits the search to matching file names; `--glob "!dist"` excludes a folder.
- `--type py` limits it to one language (`rg --type-list` shows the names).
- `--fixed-strings` treats the pattern as plain text, not a regular expression.
- `--files-with-matches` prints only the names of the matching files.
- `--hidden --no-ignore` also searches hidden and ignored files.
