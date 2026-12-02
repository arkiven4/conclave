import { describe, expect, it } from 'vitest';
import {
  parseTestOutput,
  parseUnifiedDiff,
  screenCandidate,
  screenDelay,
} from '../src/web/public/conclave/meeting-screen-logic.js';

describe('shared screen test summaries', () => {
  it.each([
    ['FAIL  app.test.ts > saves changes\nTests  1 failed | 4 passed | 1 skipped (6)', 4, 1, 1, 'saves changes'],
    ['FAIL app.test.js\n  ● saves changes\nTests: 1 failed, 2 passed, 3 total', 2, 1, 0, 'saves changes'],
    [
      'FAILED tests/test_app.py::test_save - AssertionError\n=== 1 failed, 4 passed, 1 xfailed in 0.4s ===',
      4,
      1,
      1,
      'test_save',
    ],
    [
      'test suite::test_save ... FAILED\ntest result: FAILED. 2 passed; 1 failed; 1 ignored; 0 measured',
      2,
      1,
      1,
      'test_save',
    ],
    ['--- PASS: TestLoad (0.00s)\n--- FAIL: TestSave (0.00s)\n--- SKIP: TestRead (0.00s)', 1, 1, 1, 'TestSave'],
  ])('extracts reported counts and failure names from %s', (output, passed, failed, skipped, name) => {
    expect(parseTestOutput(output)).toMatchObject({
      passed,
      failed,
      skipped,
      unit: 'Tests',
      names: [expect.stringContaining(name)],
    });
  });

  it('identifies Go package counts and leaves unrecognized output in Terminal', () => {
    expect(
      parseTestOutput('ok  example/good (cached)\nFAIL\texample/bad\t0.01s\n?\texample/empty\t[no test files]')
    ).toEqual({ passed: 1, failed: 1, skipped: 1, unit: 'Packages', names: ['example/bad'] });
    expect(parseTestOutput('Compiled app. Try again.')).toBeNull();
  });

  it('combines Cargo suites and uses available package counts for non-verbose Go', () => {
    expect(parseTestOutput('test result: ok. 3 passed; 0 failed\ntest result: ok. 0 passed; 0 failed')).toMatchObject({
      passed: 3,
      failed: 0,
      unit: 'Tests',
    });
    expect(
      parseTestOutput('--- FAIL: TestSave (0.00s)\nFAIL\texample/bad\t0.01s\nok\texample/good\t0.01s')
    ).toMatchObject({ passed: 1, failed: 1, unit: 'Packages', names: ['TestSave'] });
  });
});

describe('shared screen editor', () => {
  it('tracks both hunk line numbers and leaves code as text', () => {
    expect(
      parseUnifiedDiff(
        [
          'diff --git a/app.ts b/app.ts',
          '--- a/app.ts',
          '+++ b/app.ts',
          '@@ -7,2 +10,3 @@',
          ' context',
          '--- old',
          '+++ new',
          '+<script>',
          '\\ No newline at end of file',
          '--- a/deleted.ts',
          '+++ /dev/null',
          '@@ -1 +0,0 @@',
          '-gone',
        ].join('\n')
      )
    ).toEqual([
      {
        path: 'app.ts',
        rows: [
          { kind: 'context', before: 7, after: 10, text: ' context' },
          { kind: 'remove', before: 8, after: undefined, text: '--- old' },
          { kind: 'add', before: undefined, after: 11, text: '+++ new' },
          { kind: 'add', before: undefined, after: 12, text: '+<script>' },
        ],
      },
      { path: 'deleted.ts', rows: [{ kind: 'remove', before: 1, after: undefined, text: '-gone' }] },
    ]);
  });

  it('parses tool patches without inventing line numbers and bounds their size', () => {
    const patch = '*** Begin Patch\n*** Update File: a/app.ts\n@@\n-old\n' + '+new\n'.repeat(300);
    const [file] = parseUnifiedDiff(patch);
    expect(file.path).toBe('a/app.ts');
    expect(file.rows).toHaveLength(160);
    expect(file.rows[0]).toMatchObject({ before: undefined, after: undefined, text: '-old' });
  });
});

describe('shared screen switching', () => {
  const shell = { at: 20, testCommand: true, output: 'Tests: 1 passed, 1 total', screen: { kind: 'terminal' } };
  const edit = { at: 10, screen: { kind: 'editor' } };
  const agents = { ann: { sessionId: 'a', calls: [shell] }, bob: { sessionId: 'b', active: edit } };

  it('prefers active work, ignores replaced sessions, and falls back to tasks', () => {
    expect(screenCandidate(['ann', 'bob'], agents, {}, false, 100)).toMatchObject({ agent: 'bob', kind: 'editor' });
    expect(screenCandidate(['ann', 'bob'], agents, { bob: { sessionId: 'replacement' } }, false, 100)).toMatchObject({
      agent: 'ann',
      kind: 'tests',
    });
    expect(
      screenCandidate(['ann'], { ann: { sessionId: 'a', calls: [{ ...shell, output: 'unknown' }] } }, {}, true, 100)
    ).toMatchObject({ kind: 'terminal' });
    expect(screenCandidate([], agents, {}, true, 100)).toEqual({ kind: 'tasks' });
    // Nobody worked for over 30 s: back to the cameras.
    expect(screenCandidate(['ann'], agents, {}, false, 30_021)).toBeNull();
  });

  it('enforces the full four-second dwell and updates content in place', () => {
    const current = { agent: 'ann', kind: 'terminal', session: 'a', call: shell };
    const next = { agent: 'bob', kind: 'editor', session: 'b' };
    expect(screenDelay(current, next, 100, 4099)).toBe(1);
    expect(screenDelay(current, next, 100, 4100)).toBe(0);
    expect(screenDelay(current, { ...current, call: { ...shell, output: 'updated' } }, 100, 200)).toBe(0);
  });
});
