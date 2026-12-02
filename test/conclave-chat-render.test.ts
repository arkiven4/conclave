import { describe, expect, it } from 'vitest';
// @ts-expect-error plain browser module
import {
  continues,
  firstNewIndex,
  isJumbo,
  mdBlocks,
  mentionQuery,
  mentionsMe,
  notifyReason,
  pendingRepliers,
  textBlocks,
} from '../src/web/public/conclave/chat-text.js';

describe('chat rendering helpers', () => {
  it('splits text into paragraphs, lists and fenced code', () => {
    const b = textBlocks('Plan:\n- one\n- two\n\n```sql\nSELECT 1;\n```\nDone.\n1. a\n2. b');
    expect(b).toEqual([
      { kind: 'p', text: 'Plan:' },
      { kind: 'ul', items: ['one', 'two'] },
      { kind: 'code', text: 'SELECT 1;', lang: 'sql' },
      { kind: 'p', text: 'Done.' },
      { kind: 'ol', items: ['a', 'b'] },
    ]);
  });
  it('renders Markdown in a message and keeps its line breaks', () => {
    expect(textBlocks('## Plan\nline one\nline two\n> note\n\n| a | b |\n|---|---|\n| 1 | 2 |')).toEqual([
      { kind: 'h', level: 2, text: 'Plan' },
      { kind: 'p', text: 'line one\nline two' },
      { kind: 'quote', blocks: [{ kind: 'p', text: 'note' }] },
      { kind: 'table', head: ['a', 'b'], rows: [['1', '2']] },
    ]);
    expect(textBlocks('#general is busy')).toEqual([{ kind: 'p', text: '#general is busy' }]);
  });
  it('counts a message toward my mention badge only for a DM or an @mention of me', () => {
    const agent = { kind: 'agent', id: 'mira' };
    const msg = (text: string, channel = 'general', author: object = agent) => ({ text, channel, author });
    expect(mentionsMe(msg('hi @Dev, done'), 'dev')).toBe(true);
    expect(mentionsMe(msg('plain update'), 'dev')).toBe(false);
    expect(mentionsMe(msg('@devops look'), 'dev')).toBe(false);
    expect(mentionsMe(msg('mail a@dev'), 'dev')).toBe(false);
    expect(mentionsMe(msg('anything', 'dm-mira'), 'dev')).toBe(true);
    expect(mentionsMe(msg('@dev me', 'dm-mira', { kind: 'human', id: 'dev' }), 'dev')).toBe(false);
  });
  it('shows emoji-only text large', () => {
    expect(isJumbo('🎉')).toBe(true);
    expect(isJumbo('👍🏽 🚀')).toBe(true);
    expect(isJumbo('ok 🎉')).toBe(false);
    expect(isJumbo('🎉🎉🎉🎉🎉')).toBe(false);
  });
  it('knows which agents still owe a reply to my latest message', () => {
    const agents = [
      { id: 'mira', name: 'Mira' },
      { id: 'bo', name: 'Bo' },
    ];
    const m = (kind: string, id: string, text = '') => ({ author: { kind, id }, text });
    const opts = { me: 'dev', agents, lead: 'mira', working: () => true };
    expect(pendingRepliers([m('human', 'dev', 'hi @bo')], opts)).toEqual(['bo']);
    expect(pendingRepliers([m('human', 'dev', 'hi all')], opts)).toEqual(['mira']);
    expect(pendingRepliers([m('human', 'dev', 'hi'), m('agent', 'mira', 'yo')], opts)).toEqual([]);
    expect(pendingRepliers([m('human', 'dev', 'hi')], { ...opts, working: () => false })).toEqual([]);
    expect(pendingRepliers([m('agent', 'mira', 'yo')], opts)).toEqual([]);
  });
  it('groups a message with the one before it only for the same author within 5 minutes', () => {
    const a = { id: 'x', name: 'X', kind: 'agent' };
    const m = (ts: number, author = a) => ({ ts, author });
    const t = new Date(2026, 11, 1, 12).getTime();
    expect(continues(m(t), m(t + 60_000))).toBe(true);
    expect(continues(m(t), m(t + 6 * 60_000))).toBe(false);
    expect(continues(m(t), m(t + 60_000, { ...a, id: 'y' }))).toBe(false);
    expect(continues(undefined, m(t))).toBe(false);
    const sys = { id: 'c', name: 'C', kind: 'system' };
    expect(continues(m(t, sys), m(t + 1000, sys))).toBe(false);
  });
  it('finds the first message newer than the read mark that someone else wrote', () => {
    const me = { kind: 'human', id: 'dev', name: 'dev' };
    const ai = { kind: 'agent', id: 'mira', name: 'Mira' };
    const list = [
      { ts: 1, author: ai },
      { ts: 5, author: me },
      { ts: 6, author: ai },
    ];
    expect(firstNewIndex(list, 2, 'dev')).toBe(2);
    expect(firstNewIndex(list, 9, 'dev')).toBe(-1);
  });
  it('reads the @mention being typed before the caret', () => {
    expect(mentionQuery('hi @Mi', 6)).toEqual({ start: 3, query: 'mi' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('mail a@b', 8)).toBeNull();
    expect(mentionQuery('hi @Mira and', 12)).toBeNull();
  });
  it('reads Markdown for the file viewer: headings, quotes, tables, code, rules, lists', () => {
    const md = [
      '# Title #',
      'one',
      'two',
      '> quoted',
      '> - item',
      '| A | B |',
      '|---|:-:|',
      '| 1 | 2 |',
      '```js',
      '# not a heading',
      '```',
      '---',
      '- [x] done',
      '  carried on',
    ].join('\n');
    expect(mdBlocks(md)).toEqual([
      { kind: 'h', level: 1, text: 'Title' },
      { kind: 'p', text: 'one two' },
      {
        kind: 'quote',
        blocks: [
          { kind: 'p', text: 'quoted' },
          { kind: 'ul', items: ['item'] },
        ],
      },
      { kind: 'table', head: ['A', 'B'], rows: [['1', '2']] },
      { kind: 'code', text: '# not a heading', lang: 'js' },
      { kind: 'hr' },
      { kind: 'ul', items: ['done carried on'], checks: [true] },
    ]);
  });
});

describe('task lists (C9)', () => {
  it('keeps the check state of task items', () => {
    const [list] = textBlocks('- [ ] todo\n- [x] done\n- plain');
    expect(list).toMatchObject({ kind: 'ul', items: ['todo', 'done', 'plain'], checks: [false, true] });
  });
});

describe('notifications (C10)', () => {
  const msg = (o = {}) => ({
    id: 'm1',
    channel: 'general',
    ts: 1,
    text: 'hello',
    author: { kind: 'agent', id: 'mira', name: 'Mira' },
    ...o,
  });
  const base = { me: 'boss', ws: 'w', here: false, prefs: {} };
  it('notifies mentions and DMs by default, not plain messages', () => {
    expect(notifyReason(msg({ text: 'hi @boss' }), base)).toBe('mention');
    expect(notifyReason(msg({ channel: 'dm-mira' }), base)).toBe('mention');
    expect(notifyReason(msg(), base)).toBeNull();
  });
  it('follows levels, keywords, mute, DND and where I am reading', () => {
    const all = { ...base, prefs: { notify: { desktop: 'all' } } };
    expect(notifyReason(msg(), all)).toBe('message');
    expect(notifyReason(msg({ thread: 'r' }), all)).toBeNull();
    expect(notifyReason(msg({ text: 'Deploy now' }), { ...base, prefs: { notify: { keywords: ['deploy'] } } })).toBe(
      'keyword'
    );
    expect(
      notifyReason(msg({ text: 'redeploy' }), { ...base, prefs: { notify: { keywords: ['deploy'] } } })
    ).toBeNull();
    expect(
      notifyReason(msg({ text: '@boss' }), { ...base, prefs: { notify: { channels: { 'w:general': 'none' } } } })
    ).toBeNull();
    expect(notifyReason(msg(), { ...base, prefs: { notify: { channels: { 'w:general': 'all' } } } })).toBe('message');
    expect(
      notifyReason(msg({ text: '@boss' }), { ...base, prefs: { sidebar: { w: { muted: ['general'] } } } })
    ).toBeNull();
    expect(notifyReason(msg({ text: '@boss' }), { ...base, prefs: { status: { state: 'dnd' } } })).toBeNull();
    expect(
      notifyReason(msg({ text: '@boss' }), { ...base, prefs: { status: { state: 'dnd', until: 5 } }, now: 10 })
    ).toBe('mention');
    expect(notifyReason(msg({ text: '@boss' }), { ...base, here: true })).toBeNull();
    expect(notifyReason(msg({ author: { kind: 'human', id: 'boss', name: 'b' }, channel: 'dm-x' }), base)).toBeNull();
  });
});
