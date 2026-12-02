const PREVIEW_LIMIT = 4000;
const ROW_LIMIT = 160;
const DWELL_MS = 4000;
// A finished call stays on screen this long; then the room goes back to the cameras.
export const LINGER_MS = 30_000;

export function parseTestOutput(output) {
  const text = output?.slice(0, PREVIEW_LIMIT) ?? '';
  const lines = text.split(/\r?\n/);
  const summary = lines.findLast((line) => /^\s*(?:Tests(?::|\s{2,})\s*\d|=+\s*\d.*\bin [\d.]+s\s*=+\s*$)/.test(line));
  const suites = summary ? [summary] : lines.filter((line) => /^test result: (?:ok|FAILED)\. \d/.test(line));
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let unit = 'Tests';
  const names = [];
  if (suites.length) {
    const count = (status) => {
      const pattern = new RegExp(`\\b(\\d{1,9}) ${status}\\b`);
      return suites.reduce((total, line) => total + Number(pattern.exec(line)?.[1] ?? 0), 0);
    };
    passed = count('passed') + count('xpassed');
    failed = count('failed') + count('errors?');
    skipped = count('skipped') + count('ignored') + count('pending') + count('todo') + count('xfailed');
    const jest = lines.some((line) => /^\s*●\s+/.test(line));
    for (const line of lines) {
      const match =
        /^\s*(?:(?:FAIL(?:ED)?|ERROR)\s+(?!\s|\[)(.+?)\s*(?: - .*|$)|●\s+(.+)|test (.+) \.\.\. FAILED\s*$)/.exec(line);
      if (match && (!jest || match[2])) names.push(match[1] ?? match[2] ?? match[3]);
    }
  } else {
    const tests = lines.map((line) => /^\s*--- (PASS|FAIL|SKIP): (.+?) \([\d.]+s\)\s*$/.exec(line)).filter(Boolean);
    for (const [, status, name] of tests) {
      if (status === 'PASS') passed++;
      if (status === 'FAIL') {
        failed++;
        names.push(name);
      }
      if (status === 'SKIP') skipped++;
    }
    if (!passed && !skipped) {
      const packages = lines
        .map((line) =>
          /^(ok|FAIL|\?)\s+(\S+)\s+(?:[\d.]+s|\(cached\)|\[(?:no test files|(?:build|setup) failed)\])\s*$/.exec(line)
        )
        .filter(Boolean);
      if (packages.length) {
        unit = 'Packages';
        failed = 0;
        for (const [, status, name] of packages) {
          if (status === 'ok') passed++;
          if (status === 'FAIL') {
            failed++;
            if (!tests.length) names.push(name);
          }
          if (status === '?') skipped++;
        }
      }
    }
  }
  if (passed + failed + skipped === 0) return null;
  return { passed, failed, skipped, unit, names: [...new Set(names)].slice(0, 12).map((name) => name.slice(0, 180)) };
}

export function parseUnifiedDiff(patch, fallbackFile) {
  const lines = patch?.slice(0, PREVIEW_LIMIT).split(/\r?\n/) ?? [];
  const files = [];
  let file;
  let oldPath;
  let oldLine;
  let newLine;
  let oldLeft = 0;
  let newLeft = 0;
  let count = 0;
  const startFile = (path) => {
    file = { path, rows: [] };
    files.push(file);
    oldLine = newLine = undefined;
    oldLeft = newLeft = 0;
  };
  for (const [index, line] of lines.entries()) {
    if (count >= ROW_LIMIT) break;
    const openHunk = oldLeft > 0 || newLeft > 0;
    const header = !openHunk && /^(?:\+\+\+ |\*\*\* (?:Update|Add|Delete|Move to) File: )(.+)$/.exec(line);
    if (header) {
      const path = line.startsWith('+++ ') ? header[1].split('\t')[0].replace(/^b\//, '') : header[1];
      startFile(path === '/dev/null' ? oldPath : path);
      continue;
    }
    if (!openHunk && line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) {
      oldPath = line.slice(4).split('\t')[0].replace(/^a\//, '');
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      if (!file) startFile(fallbackFile);
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      continue;
    }
    if (!/^[ +\-]/.test(line)) continue;
    if (!file && fallbackFile) startFile(fallbackFile);
    if (!file) continue;
    const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : 'context';
    const before = kind !== 'add' && oldLeft > 0 ? oldLine++ : undefined;
    const after = kind !== 'remove' && newLeft > 0 ? newLine++ : undefined;
    if (before !== undefined) oldLeft--;
    if (after !== undefined) newLeft--;
    file.rows.push({ kind, before, after, text: line });
    count++;
  }
  return files.filter((entry) => entry.rows.length);
}

export function screenCandidate(participants, agents, live, hasTasks, now) {
  let presenter;
  for (const agent of participants) {
    const data = agents[agent];
    if (!data || (live[agent]?.sessionId && data.sessionId !== live[agent].sessionId)) continue;
    const call = data.active?.screen ? data.active : data.calls?.findLast((entry) => entry.screen);
    if (!call) continue;
    const active = Boolean(data.active?.screen || live[agent]?.working);
    if (!active && now - (call.end ?? call.at) > LINGER_MS) continue;
    if (!presenter || (presenter.active === active ? call.at > presenter.call.at : active)) {
      presenter = { agent, session: data.sessionId, call, active };
    }
  }
  if (!presenter) return hasTasks ? { kind: 'tasks' } : null;
  const { agent, session, call } = presenter;
  const test = call.screen.kind === 'terminal' && parseTestOutput(call.output);
  return { agent, session, call, kind: test ? 'tests' : call.screen.kind };
}

export function screenKey(view) {
  return view ? JSON.stringify([view.kind, view.agent, view.session]) : '';
}

export function screenDelay(current, next, since, now) {
  return current && screenKey(current) !== screenKey(next) ? Math.max(0, since + DWELL_MS - now) : 0;
}
