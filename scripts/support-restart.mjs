#!/usr/bin/env node
/**
 * Restart helper for the Support agent (src/agents/support.ts, BRAINSTORM W). Started detached by the
 * server right before it stops itself after applying a change:
 *
 * 1. wait until the old server process is gone;
 * 2. start the server again with the same command line (or let systemd do it, `Restart=always`);
 * 3. wait up to 60 s for it to answer HTTP (any status, 401 included, means it runs);
 * 4. if it never answers: `git revert` the applied commit, rebuild when the server runs from dist/,
 *    start it again, and record a rollback.
 *
 * The result lands in `result-<ticket>.json`, which the server reads at boot. Never `git reset`: the
 * checkout is shared with other sessions.
 */
import { execFileSync, spawn } from 'node:child_process';
import { openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const cfgPath = process.argv[2];
const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'));
rmSync(cfgPath, { force: true });
const log = (m) => console.log(`[support-restart ${new Date().toISOString()}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function answers(url) {
  return new Promise((done) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { timeout: 3000, rejectUnauthorized: false }, (res) => {
      res.resume();
      done(true);
    });
    req.on('error', () => done(false));
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
  });
}

async function waitUp(seconds) {
  for (let i = 0; i < seconds; i++) {
    if (await answers(cfg.statusUrl)) return true;
    await sleep(1000);
  }
  return false;
}

function start() {
  if (!cfg.relaunch) return null; // systemd starts it again
  const out = openSync(cfg.logFile, 'a');
  const child = spawn(cfg.relaunch.cmd, cfg.relaunch.args, {
    cwd: cfg.relaunch.cwd,
    detached: true,
    stdio: ['ignore', out, out],
    env: process.env,
  });
  child.unref();
  log(`started server pid ${child.pid}`);
  return child;
}

const result = (r) => writeFileSync(cfg.resultFile, JSON.stringify({ id: cfg.ticketId, ...r }), { mode: 0o600 });

for (let i = 0; i < 300 && alive(cfg.parentPid); i++) await sleep(100);
if (alive(cfg.parentPid)) log(`old server ${cfg.parentPid} still running after 30 s; starting anyway`);

let child = start();
if (await waitUp(60)) {
  log('new server answers');
  result({ ok: true });
  process.exit(0);
}

log('new server did not answer in 60 s; rolling back');
if (child && alive(child.pid)) process.kill(child.pid, 'SIGTERM');
let revert;
let reason = 'The new version did not start within 60 seconds, so it was undone.';
try {
  const git = (args) =>
    execFileSync('git', args, { cwd: cfg.repo, encoding: 'utf-8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  git(['-c', 'user.name=Conclave Support', '-c', 'user.email=support@conclave.invalid', 'revert', '--no-edit', cfg.commit]);
  revert = git(['rev-parse', 'HEAD']);
  if (cfg.build) execFileSync('npm', ['run', 'build'], { cwd: cfg.repo, stdio: 'inherit' });
} catch (err) {
  reason += ` The rollback itself failed: ${err instanceof Error ? err.message : err}`;
  log(reason);
}
child = start();
const back = await waitUp(60);
log(back ? 'old version answers again' : 'old version does not answer either');
result({ ok: false, revert, reason: back ? reason : `${reason} Conclave does not answer; see ${cfg.logFile}.` });
