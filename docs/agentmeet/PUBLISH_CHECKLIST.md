# Conclave: before the repo goes public

Decision (human, 2026-11-30): Conclave will be open source (AGPL-3.0-only, open core), but stays
**private** until the human says it is ready. Work through this list on that day, top to bottom.

## Already done

- [x] `LICENSE` is AGPL-3.0-only; `package.json` says so.
- [x] `THIRD_PARTY_NOTICES.md` keeps the MIT notices of Codeman, Hermes Agent, agent-standup, plus
      DiceBear, Preact/htm (Apache-2.0) and the Unsplash backgrounds.
- [x] Secret scan of our commits (2026-11-30): nothing found.
- [x] Push to Codeman's repo disabled locally (`git remote set-url --push upstream DISABLED-...`).

## Before the first push anywhere (even a private GitHub repo)

- [ ] Codeman's workflows still publish as Codeman. Remove or disable them first:
      `release.yml` (npm `aicodeman`), `publish-mcp.yml` (MCP registry), `wiki-sync.yml` (wiki),
      `desktop-dmg.yml` (signed app). Keep `ci.yml`, adjusted.
- [ ] New `origin` remote, private.

## On publish day

- [ ] Rename done (build steps 1 and 8): no user-facing "Codeman" left except the credits.
- [ ] npm package name `conclave` (check it is free) or another; MCP server name.
- [x] README rewritten for Conclave (2026-11-30): what it is, install verified on a fresh clone,
      first run, free mode, credits. Left: replace `YOUR-ORG/conclave` with the real clone URL, add a
      demo GIF/video, refresh the screenshots in `docs/images/conclave/` on publish day.
- [ ] `README.zh-CN.md` is still Codeman's: translate the new README or drop it.
- [ ] `.github/SECURITY.md` and `.github/CONTRIBUTING.md` rewritten for Conclave (where to report,
      supported versions).
- [ ] Contributor agreement: decide CLA (keeps the option to sell other licenses) or DCO
      (sign-off only). If paid licenses are planned, set up a CLA (e.g. CLA Assistant) BEFORE the
      first outside pull request. Have a lawyer check it once.
- [ ] Re-run the secret scan over the whole history; decide on the author email in commit metadata
      and the member hostname named in `BRAINSTORM.md`.
- [ ] `code_reference/` still gitignored and not in history.
- [ ] Full test gate green.
- [ ] Optional: thank-you note to the Codeman maintainer; announce (Reddit, Hacker News).
