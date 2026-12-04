#!/usr/bin/env node
/**
 * Upload the built Android release APK to a Conclave server's OTA endpoint.
 *
 * Reads versionCode, versionName, and APK filename from Gradle's
 * `deploy/android/app/build/outputs/apk/release/output-metadata.json`.
 *
 * Usage:
 *   node scripts/publish-android-ota.mjs --token <cmdt_...> [--url http://localhost:3155] [--notes "..."] [--build]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID_DIR = join(ROOT, 'deploy', 'android');
const RELEASE_DIR = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'release');

const { values } = parseArgs({
  options: {
    url: { type: 'string', short: 'u', default: process.env.CONCLAVE_URL || 'http://localhost:3155' },
    token: { type: 'string', short: 't', default: process.env.CONCLAVE_TOKEN || '' },
    user: { type: 'string', default: process.env.CONCLAVE_USER || '' },
    password: { type: 'string', default: process.env.CONCLAVE_PASSWORD || '' },
    notes: { type: 'string', short: 'n', default: '' },
    apk: { type: 'string', default: '' },
    'version-code': { type: 'string', default: '' },
    'version-name': { type: 'string', default: '' },
    build: { type: 'boolean', short: 'b', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: node scripts/publish-android-ota.mjs [options]

Options:
  -u, --url <url>           Conclave server URL (default: CONCLAVE_URL or http://localhost:3155)
  -t, --token <token>       Admin device token (default: CONCLAVE_TOKEN)
      --user <user>         Admin username (alternative to --token, with --password)
      --password <pass>     Admin password
  -n, --notes <text>        Release notes shown on the tablet
  -b, --build               Run ./gradlew assembleRelease before uploading
      --apk <path>          Override APK path (default: from output-metadata.json)
      --version-code <n>    Override versionCode (default: from output-metadata.json)
      --version-name <v>    Override versionName (default: from output-metadata.json)
  -h, --help                Show this help`);
  process.exit(0);
}

if (values.build) {
  const javaHome = process.env.JAVA_HOME || (existsSync('/usr/lib/jvm/java-21-openjdk') ? '/usr/lib/jvm/java-21-openjdk' : undefined);
  console.log('Building release APK...');
  execFileSync('./gradlew', ['assembleRelease'], {
    cwd: ANDROID_DIR,
    stdio: 'inherit',
    env: javaHome ? { ...process.env, JAVA_HOME: javaHome } : process.env,
  });
}

let metaVersionCode = '';
let metaVersionName = '';
let metaApkPath = '';
const metaPath = join(RELEASE_DIR, 'output-metadata.json');
if (existsSync(metaPath)) {
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const el = meta.elements?.[0];
  if (el) {
    if (el.versionCode) metaVersionCode = String(el.versionCode);
    if (el.versionName) metaVersionName = String(el.versionName);
    if (el.outputFile) metaApkPath = join(RELEASE_DIR, el.outputFile);
  }
}

const versionCode = values['version-code'] || metaVersionCode;
const versionName = values['version-name'] || metaVersionName;
const apkPath = values.apk ? resolve(values.apk) : metaApkPath || join(RELEASE_DIR, 'app-release.apk');

if (!versionCode || !versionName) {
  console.error('Missing versionCode or versionName (run assembleRelease first or pass --version-code / --version-name).');
  process.exit(1);
}
if (!existsSync(apkPath)) {
  console.error(`APK not found: ${apkPath}`);
  process.exit(1);
}

const headers = {};
if (values.token) {
  headers.Authorization = `Bearer ${values.token}`;
} else if (values.user && values.password) {
  headers.Authorization = `Basic ${Buffer.from(`${values.user}:${values.password}`).toString('base64')}`;
} else {
  console.error('Provide --token (or CONCLAVE_TOKEN) or --user/--password.');
  process.exit(1);
}

// Append text fields before the file part so @fastify/multipart exposes them on part.fields.
const form = new FormData();
form.append('versionCode', versionCode);
form.append('versionName', versionName);
if (values.notes) form.append('releaseNotes', values.notes);
const apkBytes = readFileSync(apkPath);
form.append('file', new Blob([apkBytes], { type: 'application/vnd.android.package-archive' }), `conclave-${versionName}.apk`);

const endpoint = `${values.url.replace(/\/+$/, '')}/api/android/apk`;
console.log(`Uploading ${apkPath} (${versionName} / build ${versionCode}, ${(apkBytes.length / (1024 * 1024)).toFixed(2)} MB) to ${endpoint}...`);

const res = await fetch(endpoint, { method: 'POST', headers, body: form });
const text = await res.text();
let json;
try {
  json = JSON.parse(text);
} catch {
  console.error(`HTTP ${res.status}: ${text}`);
  process.exit(1);
}
if (!res.ok || !json.success) {
  console.error(`Upload failed (HTTP ${res.status}): ${json.error || text}`);
  process.exit(1);
}

console.log('Published OTA release:', json.data);
