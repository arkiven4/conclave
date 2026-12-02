---
name: ci-pipeline
description: Write or fix a pipeline in GitHub Actions, GitLab CI or Jenkins.
---

# CI pipeline

1. Run the project's commands locally first. The pipeline only repeats them.
2. Order: install (from the lock file), lint and types, tests, build, then publish. Fail fast; jobs that do not depend on each other run at the same time.
3. Cache by lock file hash. Never cache build results that tests depend on.
4. Pin versions: images, runtimes, actions. Third-party actions by commit hash.
5. Secrets: from the CI store only, only in the job that needs them, never printed, never for pull requests from forks.
6. Permissions: read by default; write only in the publish job.
7. Timeouts on every job. Cancel older runs of the same branch (not on main releases).

**GitHub Actions:** `permissions:` at the top, `concurrency:`. Do not check out fork code under `pull_request_target`. Never put `${{ github.event... }}` text straight into `run:`; pass it through `env:`.
**GitLab CI:** `rules:` instead of `only/except`, `needs:` for order, artifacts with `expire_in`, protected variables for protected branches.
**Jenkins:** declarative Jenkinsfile in the repo, `credentials()` binding, `options { timeout(...) }`, clean workspace.

Fixing red: read the first failing line, repeat it locally with the same versions, fix the cause. A retry is not a fix.
Prove it: link or log of one green run. Cannot run it: say "not run", and validate the file.
