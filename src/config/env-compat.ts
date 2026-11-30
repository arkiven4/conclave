/**
 * @fileoverview Conclave rename step 2 (BRAINSTORM G): `CONCLAVE_*` environment variables are the
 * names from now on, and the old `CODEMAN_*` names keep working for one release. Rather than touch
 * every reader, each `CONCLAVE_<X>` is copied onto `CODEMAN_<X>` at process start (the new name
 * wins when both are set). Import this FIRST in every entry point: modules such as
 * config/instance.ts read the environment when they load.
 * shortcut: readers still use the CODEMAN_* names internally; rename them when the fallback ends.
 */
export function applyConclaveEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('CONCLAVE_') && value !== undefined) env[`CODEMAN_${key.slice(9)}`] = value;
  }
}

applyConclaveEnv();
