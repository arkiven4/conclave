---
name: release-deploy
description: Release and deploy with a check before and a way back.
---

# Release and deploy

Never deploy without the user's clear yes for THIS deploy.

1. Before: branch and commit, clean tree, green CI, changelog, version number by the project's rule.
2. Differences since the last release: code, config, migrations, dependencies. Which one cannot be undone?
3. Way back: previous version tag, command to restore it, what happens to migrated data. Not possible: say so first.
4. Backup of data a migration touches; check the backup can be read.
5. Deploy to the smallest place first (staging, one server).
6. Check: health URL, main user path, error log for five minutes, version shown is the new one.
7. Bad: go back first, find out why later.
8. Report: version, time, commit, checks with results, what to watch.
