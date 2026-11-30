/**
 * @fileoverview First import of every entry point (src/index.ts). Order matters: the environment
 * aliases (`CONCLAVE_*` -> `CODEMAN_*`) must be in place before config/instance.ts reads
 * `CODEMAN_INSTANCE`, and the one-shot data-dir move must run before any module computes a
 * data path at load time (several do, e.g. route-helpers' SETTINGS_PATH). Only the `web`
 * command moves the data dir; every other command reads whichever layout is in place.
 */
import './env-compat.js';
import { migrateLegacyLayout } from './instance.js';

// Only a server start moves it: never `web --help`, `--status` or `--stop`.
const INFO_FLAGS = ['-h', '--help', '--status', '--stop'];
if (process.argv[2] === 'web' && !process.argv.slice(3).some((a) => INFO_FLAGS.includes(a))) {
  const result = migrateLegacyLayout();
  if (result === 'moved') console.log('[conclave] Moved the data folder from ~/.codeman to ~/.conclave');
  else if (result === 'kept-live-sessions')
    console.warn(
      '[conclave] Still using ~/.codeman and its tmux socket: sessions are running on it. Close them and restart to move to ~/.conclave.'
    );
  else if (result === 'failed')
    console.warn('[conclave] Could not move ~/.codeman to ~/.conclave; still using the old folder.');
}
