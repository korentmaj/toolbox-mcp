---
name: backup-system
summary: How the nightly restic backup works, how to list snapshots and how to restore a file.
kind: system
keywords: [backup, restore, restic, snapshot, recovery, disaster, nightly]
run: restic -r "{repo}" snapshots
inputs:
  repo:
    type: string
    required: true
    description: Restic repository path or URL
updated: 2026-12-17
---

Example of a `system` entry: it documents a setup, not one command. Replace the details with your own.

Setup (example):

- A scheduled job runs `restic -r <repo> backup <folders>` every night.
- The repository password is read from the `RESTIC_PASSWORD_FILE` environment variable. Never put it in a command line.
- Old snapshots are thinned weekly with `restic -r <repo> forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune`.

Common tasks:

- List snapshots: the run line above.
- Restore the newest snapshot into a scratch folder: `restic -r <repo> restore latest --target <folder>`.
- Restore one file: add `--include "<path inside the backup>"`.
- Check the repository is healthy: `restic -r <repo> check`.

Always restore into an empty scratch folder first, then copy files over by hand.
