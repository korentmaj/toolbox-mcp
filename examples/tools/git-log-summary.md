---
name: git-log-summary
summary: Show what changed in a git repository since a date, one line per commit.
kind: cli
keywords: [git, log, history, commits, changes, changelog, summary, week]
run: git -C "{repo}" log --since="{since}" --no-merges --date=short --pretty=format:"%h %ad %an  %s"
inputs:
  repo:
    type: string
    required: true
    description: Path to the repository
  since:
    type: string
    required: true
    description: Start point, for example "1 week ago" or "2026-12-01"
updated: 2026-12-17
---

Prints one line per commit: short hash, date, author and subject. Merge commits are left out.

Variations:

- Add `--stat` to list the changed files per commit.
- Add `--author="name"` to see one person's commits.
- Add `-- path/to/folder` at the end to limit it to one folder.
- Add `--until="2026-12-15"` to close the range.
