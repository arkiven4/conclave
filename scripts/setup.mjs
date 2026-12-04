#!/usr/bin/env node
/**
 * Unified Conclave setup helper for non-Docker (native) and Docker deployments.
 * Usage:
 *   node scripts/setup.mjs           # Native setup: check deps, install, rebuild node-pty, build
 *   node scripts/setup.mjs --check   # Check prerequisites only
 *   node scripts/setup.mjs --docker  # Delegate to docker/Start-Conclave.sh
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const useDocker = args.has('--docker');

function hasCmd(cmd) {
  const res = spawnSync('which', [cmd], { stdio: 'ignore' });
  return res.status === 0;
}

function runStep(label, cmd, cmdArgs) {
  console.log(`\n==> ${label}`);
  execFileSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit' });
}

if (useDocker) {
  const script = join(root, 'docker', 'Start-Conclave.sh');
  if (!existsSync(script)) {
    console.error('Missing docker/Start-Conclave.sh');
    process.exit(1);
  }
  if (!hasCmd('docker')) {
    console.error('Docker is not installed or not in PATH.');
    process.exit(1);
  }
  const pass = process.argv.slice(2).filter((a) => a !== '--docker');
  const res = spawnSync('bash', [script, ...pass], { cwd: root, stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

const nodeMajor = Number(process.versions.node.split('.')[0]);
const missing = [];
if (nodeMajor < 22) missing.push(`Node.js 22+ (found ${process.versions.node})`);
for (const bin of ['git', 'tmux']) {
  if (!hasCmd(bin)) missing.push(bin);
}

if (missing.length > 0) {
  console.error('Missing prerequisites for native setup:\n  - ' + missing.join('\n  - '));
  process.exit(1);
}

console.log(`Prerequisites OK (Node ${process.versions.node}, git, tmux).`);
if (checkOnly) process.exit(0);

const hasLock = existsSync(join(root, 'package-lock.json'));
runStep('Installing dependencies (without postinstall scripts)', 'npm', [
  hasLock ? 'ci' : 'install',
  '--ignore-scripts',
]);
runStep('Building native node-pty', 'npm', ['rebuild', 'node-pty']);
runStep('Building Conclave', 'npm', ['run', 'build']);

console.log('\nSetup complete. Start Conclave with:\n  npm run web\n');
