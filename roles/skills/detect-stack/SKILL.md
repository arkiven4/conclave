---
name: detect-stack
description: Find out how a project builds, tests and runs before changing it. Use at the start of work in an unfamiliar repo.
---

# Detect the stack

1. Read the project's own rules first: CONCLAVE.md, AGENTS.md, CLAUDE.md, CONTRIBUTING.md, README.md. What they say wins over everything below.
2. Look for the manifest:
   - `package.json`: scripts, dependencies; the lock file names the package manager (package-lock: npm, pnpm-lock, yarn.lock, bun.lock)
   - `pyproject.toml`, `requirements.txt`, `uv.lock`, `environment.yml`: Python
   - `composer.json` + `artisan`: Laravel. `go.mod`: Go. `Cargo.toml`: Rust
   - `pubspec.yaml`: Flutter. `build.gradle*`: Android. `*.xcodeproj`, `Package.swift`: Apple
   - `project.godot`: Godot. `ProjectSettings/ProjectVersion.txt`: Unity
3. Read CI (`.github/workflows`, `.gitlab-ci.yml`, `Jenkinsfile`): its commands are the real checks.
4. Run the fast check once BEFORE changing anything. Note failures that were already there.
5. Write down: language and version, framework and version, install, test, lint, run. Save it with `memory_add` (target project) if it is not in the project notes.

Use versions from the lock file. Do not upgrade anything unless the task asks.
