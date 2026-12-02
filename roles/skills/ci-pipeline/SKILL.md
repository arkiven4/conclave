---
name: ci-pipeline
description: Write or fix a pipeline in GitHub Actions, GitLab CI or Jenkins.
---

# CI pipeline

Files: `ls -a .github/workflows .gitlab-ci.yml Jenkinsfile`. File search tools often skip hidden folders.

**Existing file: answer these five first, each "found, line" or "not found":**
- `pull_request_target` (or fork secrets) together with a checkout of the pull request's code: anyone can run code with your secrets. Use `pull_request`.
- A token or password written in the file. Report it, move it to the CI store, and tell the user to revoke it: it stays in git history.
- `|| true`, `continue-on-error` or an ignored exit code on tests.
- Deploy that also runs for pull requests or after red tests. Gate it (own job, `needs: test`, `if: github.event_name == 'push'` on the release branch); do not delete a step the user did not ask to remove.
- No lock-file install, no pinned versions, no `permissions:`.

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
