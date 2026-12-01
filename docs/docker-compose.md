# Docker Compose deployment

This configuration builds the Conclave application image locally from this checkout. It does not download or depend on a pre-built Conclave image.

For the Compose configuration, environment settings, storage migration, and macvlan networking examples, see the [Docker deployment guide](../docker/README.md).

The image includes Claude Code, Codex, Gemini CLI, and OpenCode. Authenticate a CLI from its Conclave session; credentials are never baked into the image.

CLIs installed from **App Settings → Agents & CLIs → CLI management** (DeepSeek Harness, Pi, and the other npm-based ones) go to `~/.local` on the `CONCLAVE_APPDATA_PATH` mount, so they survive an image rebuild and a container recreate. Releases up to 1.33.1 installed them into the image instead, so a CLI installed from Settings on one of those has to be installed again once after the rebuild. The same applies to a hand-run `npm install -g` inside a session: it writes to the image prefix (`/opt/conclave-cli`) and is lost on the next rebuild, so use `npm install -g --prefix ~/.local <package>` instead.

It can also include the GitHub CLI (`gh`) and the Azure CLI (`az`) with the `azure-devops` extension, wired in as Git credential helpers, so Clone Repo and `git clone` reach private GitHub and Azure DevOps repositories once they are signed in. Both are off by default; [Turning them on](../docker/README.md#turning-them-on) shows the `docker-compose.override.yml` settings.

## Prerequisites

- Docker Engine or Docker Desktop with the Docker Compose v2 plugin, version 2.27.2 or newer
- A reachable Docker daemon, usable by your account without sudo (on Linux, membership of the `docker` group)

The application container mounts the Docker daemon socket so Conclave can create and manage its isolated Docker cases. Treat anyone who can administer this Compose project as having Docker-host-equivalent access.

## Start

On Linux, clone the repository and run the start script:

```sh
git clone https://github.com/arkiven4/conclave.git && cd Conclave
bash docker/Start-Conclave.sh
```

The first run checks Docker, Compose and the daemon, then asks for a data folder (default `~/conclave-docker`), a port (default 3000, or the next free one) and a password (Enter generates one, shows it on your terminal and keeps it in `docker/.env`). It writes `docker/.env` from `docker/.env.example`, builds the image, starts the container and waits until Conclave answers, then prints the URL and how to sign in. `--yes` takes every default without asking, and `--setup-only` writes `docker/.env` and stops so it can be reviewed first. The full description, including the options, is the Start section of the [Docker deployment guide](../docker/README.md#start).

The data folder is mounted at `/home/${CONCLAVE_RUNTIME_USER}` in the container, so Conclave state and CLI credentials stay on the host outside Docker-managed volumes. On every start the script determines `PUID` and `PGID` from the owner of that folder, and `DOCKER_SOCKET_GID` from the configured Docker socket, before invoking Compose. A root-owned data folder is rejected so the runtime account cannot become UID 0.

To write `docker/.env` by hand instead (Unraid and other root-only hosts, or Compose without the script), copy the template, set a strong password, and confirm `CONCLAVE_APPDATA_PATH`. The example value `/mnt/user/appdata/conclave` is an Unraid layout.

```sh
cp docker/.env.example docker/.env
```

On PowerShell, use the following command instead.

```powershell
Copy-Item docker/.env.example docker/.env
```

On other platforms, run Compose directly. `PUID` and `PGID` default to `1000:1000`; set them in `docker/.env` when the application-data directory has a different owner. Naming the file with `-f` disables Compose's own discovery of `docker/docker-compose.override.yml`, so add a second `-f` for it when you keep one (see `docker/README.md`, Local customisation).

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yaml up --build -d
```

The container starts as root, corrects the ownership of a bind source the daemon had to create, and drops to `PUID:PGID` with `setpriv` before Conclave starts; the capabilities that needs are declared in `docker/docker-compose.yaml` and named by the entrypoint when a compose file written elsewhere lacks them.

Open the URL the script printed (`http://localhost:3000` by default) and sign in with the username and password from `docker/.env`.

## Operations

The local image is tagged `conclave:local` by default. Change `CONCLAVE_IMAGE` in `docker/.env` if a different local tag suits your environment.

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yaml logs -f conclave
bash docker/Start-Conclave.sh
docker compose --env-file docker/.env -f docker/docker-compose.yaml down
```

`CONCLAVE_APPDATA_PATH` holds Conclave state and survives container recreation. Remove that host directory only when deliberately resetting the installation.

`CONCLAVE_CASES_PATH` must be an absolute path on the Docker host. Compose mounts it at the same path inside Conclave, so the host daemon can bind the managed workspace into isolated Docker cases. Do not set it to `/home/${CONCLAVE_RUNTIME_USER}/conclave-cases`.

Compose passes `CONCLAVE_APPDATA_PATH` into Conclave as `CONCLAVE_DOCKER_HOST_HOME`. Conclave uses that value to translate generated Docker seed, credential and hook-secret bind sources from the container's home path into paths visible to the host Docker daemon.

If `docker info` reports `SwapLimit=false`, set `CONCLAVE_DOCKER_DISABLE_SWAP_LIMIT=1`. Isolated cases retain their configured memory limit. Conclave omits the unsupported swap-limit option and filters only the daemon's exact swap-capability warning while retaining every other Docker create error.

If that directory was created by an earlier root-running image, change its ownership to the configured `PUID:PGID` before starting this version. This preserves existing CLI credentials and session state while allowing the unprivileged runtime account to use them.

## Updating

Conclave updates itself from **App Settings → Updates**, as it does on a bare host. The checkout mounted at `/opt/conclave` is the same directory Compose builds from, so the update's `git checkout` and rebuild land on the host and survive container recreation; the restart is the server exiting, which `restart: unless-stopped` turns into a relaunch on the new build.

That applies application code only. A release that changes `docker/server.Dockerfile`, `docker/docker-compose.yaml`, or adds a key to `docker/.env.example` needs the image rebuilt or the container recreated, which a container cannot do to itself. The updater detects each case and refuses with a message naming what changed; run `docker/Start-Conclave.sh` on the host to apply those. For a major update, or a base-image change `Start-Conclave.sh` does not fully pick up, `docker/Update-Conclave.sh` rebuilds with no layer cache and clears the two build-artefact volumes before handing off to it (see "Major updates" in `docker/README.md`).

`CONCLAVE_REPO_PATH` overrides which checkout is mounted. It defaults to the compose project's parent directory, so it normally needs no setting. Point it at a directory that is not a git checkout and in-app updates are reported as unavailable.

Full detail, including the fingerprint baseline and the troubleshooting table: [`docker-self-update.md`](docker-self-update.md).

## Docker cases

The default socket path is `/var/run/docker.sock`, which works with a standard Linux Docker Engine. The Bash start script detects its numeric group ID. When running Compose directly, set `DOCKER_SOCKET_GID`, for example using `stat -c '%g' /var/run/docker.sock`, so the unprivileged `CONCLAVE_RUNTIME_USER` account can create Docker cases. Docker Desktop users should set `DOCKER_SOCKET` in `docker/.env` only when their Docker installation exposes a different compatible socket path.

Conclave Docker cases are sibling containers on the host daemon, not children of the application container. The Compose configuration handles their workspace bind mount through `CONCLAVE_CASES_PATH`; the `/home/${CONCLAVE_RUNTIME_USER}` application-data mapping is for Conclave state and ordinary in-container sessions, not sibling-case workspaces.
