/** Conclave chat store: channels and DMs, threads, mentions, redaction, paging, private files. */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import { dataPath } from '../src/config/instance.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { createWorkspace, updateWorkspace, type Workspace } from '../src/agents/workspace-store.js';
import {
  appendMessage,
  parseMentions,
  readChannel,
  readThread,
  repliesForUser,
  mentionCount,
  mentionsOf,
  editText,
  tombstone,
  REACTIONS,
  channelLastTs,
  pinnedMessages,
  searchMessages,
  taskThreadRoot,
  toggleReaction,
  updateMessage,
  ONE_EMOJI,
  toggleAck,
  threadsForUser,
  parseSearchQuery,
} from '../src/agents/chat-store.js';
import { cancelScheduled, schedulePost, scheduledFor, takeDue } from '../src/agents/scheduled-posts.js';
import { isOneEmoji, replaceShortcodes, shortcodeQuery } from '../src/web/public/conclave/emoji.js';
// @ts-expect-error plain browser module
import { REACTIONS as PAGE_REACTIONS } from '../src/web/public/conclave/chat-text.js';
import { resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import {
  markChannelRead,
  markChannelUnread,
  markThreadsRead,
  readMarksOf,
  threadMarksOf,
} from '../src/agents/read-marks.js';
import {
  SidebarSchema,
  setSidebar,
  addReminder,
  liveStatus,
  prefsOf,
  removeReminder,
  setDraft,
  setFollow,
  setTeamOrder,
  setUserStatus,
} from '../src/agents/user-prefs.js';

const human = { kind: 'human' as const, id: 'boss', name: 'Boss' };
const mira = { kind: 'agent' as const, id: 'mira', name: 'Mira' };
let ws: Workspace;

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveDbForTests();
  await createAgent({ id: 'mira', name: 'Mira' });
  await createAgent({ id: 'coder', name: 'Coder' });
  ws = await createWorkspace({ name: 'Shop', caseName: 'shop', lead: 'mira', agents: ['coder'] });
});

describe('chat store', () => {
  it('has #general, #tasks and one DM per agent; refuses others', async () => {
    expect(ws.channels.map((c) => c.id)).toEqual(['general', 'tasks']);
    await appendMessage(ws, { channel: 'dm-coder', author: human, text: 'hi' });
    await expect(appendMessage(ws, { channel: 'random', author: human, text: 'x' })).rejects.toThrow(/No channel/);
    await expect(appendMessage(ws, { channel: 'dm-ghost', author: human, text: 'x' })).rejects.toThrow(/No channel/);
    await expect(appendMessage(ws, { channel: '../x', author: human, text: 'x' })).rejects.toThrow();
    await expect(appendMessage(ws, { channel: 'general', author: human, text: '  ' })).rejects.toThrow(/Empty/);
    await expect(updateWorkspace(ws.id, { channels: [{ id: 'general', topic: '' }] })).rejects.toThrow(/#tasks/);
    await expect(updateWorkspace(ws.id, { channels: [{ id: 'dm-x', topic: '' }] })).rejects.toThrow();
  });

  it('threads: replies summarize on the root, a reply to a reply joins the root', async () => {
    const root = await appendMessage(ws, { channel: 'general', author: human, text: 'plan?' }, 1000);
    const r1 = await appendMessage(ws, { channel: 'general', thread: root.id, author: mira, text: 'yes' }, 2000);
    const r2 = await appendMessage(ws, { channel: 'general', thread: r1.id, author: human, text: 'ok' }, 3000);
    expect(r2.thread).toBe(root.id);
    const { messages } = await readChannel(ws.id, 'general');
    expect(messages).toHaveLength(1);
    expect(messages[0].replies).toEqual({ count: 2, lastTs: 3000, authors: [mira, human] });
    expect((await readThread(ws.id, 'general', root.id)).map((m) => m.text)).toEqual(['plan?', 'yes', 'ok']);
    await expect(appendMessage(ws, { channel: 'tasks', thread: root.id, author: human, text: 'x' })).rejects.toThrow(
      /thread/
    );
  });

  it('pages older messages with before + limit', async () => {
    for (let i = 1; i <= 5; i++) await appendMessage(ws, { channel: 'general', author: human, text: `m${i}` }, i * 10);
    const last = await readChannel(ws.id, 'general', { limit: 2 });
    expect(last.messages.map((m) => m.text)).toEqual(['m4', 'm5']);
    expect(last.more).toBe(true);
    const older = await readChannel(ws.id, 'general', { before: 40, limit: 10 });
    expect(older.messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3']);
    expect(older.more).toBe(false);
  });

  it('redacts secrets in agent posts only, and finds the task thread', async () => {
    const key = 'sk-or-v1-' + 'a'.repeat(64);
    const a = await appendMessage(ws, { channel: 'tasks', author: mira, text: `key ${key}`, taskId: 't-1' });
    expect(a.text).not.toContain(key);
    expect((await taskThreadRoot(ws.id, 't-1'))?.id).toBe(a.id);
    expect(await taskThreadRoot(ws.id, 't-2')).toBeUndefined();
  });

  it('parses @mentions by id or name, once each, not emails', () => {
    const agents = [
      { id: 'mira', name: 'Mira' },
      { id: 'coder', name: 'Coder' },
    ];
    expect(parseMentions('@Coder and @mira, then @coder again; mail a@mira.dev @nobody', agents)).toEqual([
      'coder',
      'mira',
    ]);
  });

  it('keeps the database private and history whole', async () => {
    for (let i = 0; i < 260; i++) await appendMessage(ws, { channel: 'general', author: human, text: `n${i}` }, i + 1);
    expect((await fs.stat(dataPath('conclave.db'))).mode & 0o077).toBe(0);
    const first = await readChannel(ws.id, 'general', { before: 2, limit: 5 });
    expect(first.messages.map((m) => m.text)).toEqual(['n0']);
  });

  it('searches a workspace by words, prefix and a phrase FTS cannot parse', async () => {
    await appendMessage(ws, { channel: 'general', author: human, text: 'deploy the billing service' }, 10);
    await appendMessage(ws, { channel: 'dm-coder', author: human, text: 'billing bug in checkout' }, 20);
    await appendMessage(ws, { channel: 'general', author: human, text: 'lunch?' }, 30);
    expect((await searchMessages(ws.id, 'billing')).map((m) => m.ts)).toEqual([20, 10]);
    expect((await searchMessages(ws.id, 'check*')).map((m) => m.ts)).toEqual([20]);
    expect(await searchMessages(ws.id, 'bill AND "')).toEqual([]);
    expect(await searchMessages('other-ws', 'billing')).toEqual([]);
  });

  it('reactions toggle per person, pins list newest first, an edit re-indexes the text', async () => {
    const a = await appendMessage(ws, { channel: 'general', author: human, text: 'old words' }, 1000);
    const b = await appendMessage(ws, { channel: 'general', author: mira, text: 'second' }, 2000);
    let m = await updateMessage(ws.id, 'general', a.id, (x) => toggleReaction(x, '👍', 'boss'));
    m = await updateMessage(ws.id, 'general', a.id, (x) => toggleReaction(x, '👍', 'ann'));
    expect(m.reactions).toEqual({ '👍': ['boss', 'ann'] });
    m = await updateMessage(ws.id, 'general', a.id, (x) =>
      toggleReaction(toggleReaction(x, '👍', 'boss'), '👍', 'ann')
    );
    expect(m.reactions).toBeUndefined();

    await updateMessage(ws.id, 'general', a.id, (x) => ({ ...x, pinned: true }));
    await updateMessage(ws.id, 'general', b.id, (x) => ({ ...x, pinned: true }));
    expect((await pinnedMessages(ws.id, 'general')).map((x) => x.id)).toEqual([b.id, a.id]);

    await updateMessage(ws.id, 'general', a.id, (x) => ({ ...x, text: 'fresh text', editedAt: 5 }));
    expect(await searchMessages(ws.id, 'old')).toEqual([]);
    expect((await searchMessages(ws.id, 'fresh')).map((x) => x.id)).toEqual([a.id]);
    expect((await readChannel(ws.id, 'general')).messages[0].text).toBe('fresh text');
    await expect(updateMessage(ws.id, 'general', 'm-nothere0', (x) => x)).rejects.toThrow(/not found/);
  });

  it('reports the newest top-level message per channel; thread replies do not count', async () => {
    const root = await appendMessage(ws, { channel: 'general', author: human, text: 'a' }, 1000);
    await appendMessage(ws, { channel: 'general', thread: root.id, author: mira, text: 'b' }, 9000);
    await appendMessage(ws, { channel: 'dm-coder', author: human, text: 'c' }, 3000);
    expect(await channelLastTs(ws.id)).toEqual({ general: 1000, 'dm-coder': 3000 });
  });

  it('offers the page the same reactions the server accepts', () => {
    expect(PAGE_REACTIONS).toEqual([...REACTIONS]);
  });
});

describe('per-user read marks and thread replies', () => {
  it('moves a mark only forward and keeps users apart', () => {
    markChannelRead('boss', ws.id, 'general', 200);
    markChannelRead('boss', ws.id, 'general', 100);
    markChannelRead('other', ws.id, 'general', 50);
    expect(readMarksOf('boss')).toEqual({ [ws.id]: { general: 200 } });
    expect(readMarksOf('other')[ws.id]).toEqual({ general: 50 });
  });

  it("lists others' replies in threads the user started or joined, not the user's own", async () => {
    const root = await appendMessage(ws, { channel: 'general', author: human, text: 'plan?' });
    await appendMessage(ws, { channel: 'general', thread: root.id, author: mira, text: 'yes' });
    await appendMessage(ws, { channel: 'general', thread: root.id, author: human, text: 'ok' });
    const otherRoot = await appendMessage(ws, { channel: 'general', author: mira, text: 'news' });
    await appendMessage(ws, { channel: 'general', thread: otherRoot.id, author: mira, text: 'more' });
    expect((await repliesForUser(ws.id, 'boss')).map((m) => m.text)).toEqual(['yes']);
  });
});

describe('mentions and user prefs', () => {
  it('counts mentions of the user after the read mark, DMs whole, and lists Recent mentions', async () => {
    let now = Date.now();
    const add = (channel: string, author: typeof mira | typeof human, text: string) =>
      appendMessage(ws, { channel, author, text }, (now += 1000));
    const t0 = (await add('general', mira, 'old @boss')).ts;
    markChannelRead('boss', ws.id, 'general', t0);
    await add('general', mira, 'hey @Boss, done');
    await add('general', mira, 'plain update');
    await add('general', mira, '@bossy not you');
    await add('general', human, 'me @boss');
    await add('dm-mira', mira, 'private');
    expect(await mentionCount(ws.id, 'boss', readMarksOf('boss')[ws.id])).toBe(2);
    expect((await mentionsOf(ws.id, 'boss')).map((m) => m.text)).toEqual(['hey @Boss, done', 'old @boss']);
  });

  it('keeps a status per user and ends timers on their own', () => {
    expect(prefsOf('boss').status).toEqual({ state: 'online' });
    setUserStatus('boss', { state: 'dnd', until: Date.now() + 60_000, emoji: '🌴', text: 'Off' });
    expect(prefsOf('boss').status.state).toBe('dnd');
    expect(prefsOf('other').status.state).toBe('online');
    expect(liveStatus({ state: 'dnd', until: 10, emoji: '🌴', clearAt: 20 }, 30)).toEqual({ state: 'online' });
    expect(setTeamOrder('boss', ['b', 'a', 'b'])).toEqual(['b', 'a']);
  });
});

describe('message actions (C2)', () => {
  it('keeps the edit history and leaves a tombstone on delete', async () => {
    const m = await appendMessage(ws, { channel: 'general', author: human, text: 'one' });
    const e1 = editText(m, 'two', m.ts + 1);
    const e2 = editText(e1, 'three', m.ts + 2);
    expect(e2.history?.map((h) => h.text)).toEqual(['one', 'two']);
    expect(editText(e2, 'three')).toBe(e2);
    const t = tombstone({ ...e2, pinned: true, files: [] });
    expect(t).toEqual({ id: m.id, ts: m.ts, channel: 'general', author: human, text: '', deleted: true });
  });

  it('moves a read mark back for Mark as unread', () => {
    markChannelRead('boss', ws.id, 'general', 500);
    expect(markChannelUnread('boss', ws.id, 'general', 300).general).toBe(299);
  });

  it('follows and unfollows threads for the Activity replies', async () => {
    let now = Date.now();
    const add = (thread: string | undefined, author: typeof mira | typeof human, text: string) =>
      appendMessage(ws, { channel: 'general', ...(thread && { thread }), author, text }, (now += 1000));
    const mine = await add(undefined, human, 'q');
    await add(mine.id, mira, 'a1');
    const other = await add(undefined, mira, 'news');
    await add(other.id, mira, 'n1');
    expect((await repliesForUser(ws.id, 'boss')).map((m) => m.text)).toEqual(['a1']);
    setFollow('boss', ws.id, other.id, true);
    setFollow('boss', ws.id, mine.id, false);
    const f = prefsOf('boss').follows?.[ws.id];
    expect((await repliesForUser(ws.id, 'boss', 30, f)).map((m) => m.text)).toEqual(['n1']);
  });

  it('keeps drafts and reminders per user', () => {
    setDraft('boss', 'w:general', 'half');
    setDraft('boss', 'w:x', 'other');
    setDraft('boss', 'w:x', '  ');
    expect(Object.keys(prefsOf('boss').drafts ?? {})).toEqual(['w:general']);
    const r = addReminder('boss', {
      ws: 'w',
      channel: 'general',
      id: 'm-aaaaaaaa',
      text: 't',
      author: human,
      ts: 1,
      due: 2,
    });
    expect(prefsOf('boss').reminders).toHaveLength(1);
    removeReminder('boss', r.rid);
    expect(prefsOf('boss').reminders).toEqual([]);
  });
});

describe('composer (C3)', () => {
  it('accepts exactly one emoji as a reaction, the same on both sides', () => {
    for (const ok of ['👍', '❤️', '👍🏽', '🧑‍💻', '1️⃣']) expect([ONE_EMOJI.test(ok), isOneEmoji(ok)]).toEqual([true, true]);
    for (const bad of ['', 'a', '👍👍', ':)', '👍 '])
      expect([ONE_EMOJI.test(bad), isOneEmoji(bad)]).toEqual([false, false]);
  });

  it('replaces known :shortcodes: and finds the one being typed', () => {
    expect(replaceShortcodes('ok :+1: and :nope:')).toBe('ok 👍 and :nope:');
    expect(shortcodeQuery('hi :thu', 7)).toEqual({ start: 3, query: 'thu' });
    expect(shortcodeQuery('12:30', 5)).toBeNull();
  });

  it('toggles an acknowledgement only on a message that asks for it', async () => {
    const m = await appendMessage(ws, {
      channel: 'general',
      author: human,
      text: 'read this',
      requestAck: true,
      priority: 'urgent',
    });
    expect(m.priority).toBe('urgent');
    const a = toggleAck(m, 'boss');
    expect(a.acks).toEqual(['boss']);
    expect(toggleAck(a, 'boss').acks).toBeUndefined();
    const plain = await appendMessage(ws, { channel: 'general', author: human, text: 'x' });
    expect(() => toggleAck(plain, 'boss')).toThrow(/acknowledgement/);
  });

  it('keeps scheduled posts per user and hands each due one out once', () => {
    const base = { ws: 'w', channel: 'general', text: 't', author: human };
    const a = schedulePost({ ...base, user: 'boss', at: 1000 });
    schedulePost({ ...base, user: 'boss', at: 5000 });
    schedulePost({ ...base, user: 'ann', at: 1000 });
    expect(scheduledFor('boss').map((p) => p.at)).toEqual([1000, 5000]);
    expect(cancelScheduled('ann', a.id)).toBe(false);
    expect(
      takeDue(2000)
        .map((p) => p.user)
        .sort()
    ).toEqual(['ann', 'boss']);
    expect(takeDue(2000)).toEqual([]);
    expect(scheduledFor('boss')).toHaveLength(1);
  });
});

describe('sidebar (C4)', () => {
  it('refuses posts to an archived channel and skips muted channels in the mention count', async () => {
    const t0 = Date.now();
    await appendMessage(ws, { channel: 'general', author: mira, text: 'hey @boss' }, t0);
    expect(await mentionCount(ws.id, 'boss', {})).toBe(1);
    expect(await mentionCount(ws.id, 'boss', {}, ['general'])).toBe(0);
    const archived = { ...ws, channels: ws.channels.map((c) => (c.id === 'general' ? { ...c, archived: true } : c)) };
    await expect(appendMessage(archived, { channel: 'general', author: human, text: 'x' })).rejects.toThrow(/archived/);
  });

  it('keeps one sidebar per workspace and fills the defaults', () => {
    const sb = SidebarSchema.parse({
      favs: ['general'],
      categories: [{ id: 'cat-a1', name: ' Work ', items: ['dm-mira'] }],
    });
    expect(sb).toMatchObject({ muted: [], left: [], sort: 'manual', collapsed: [] });
    expect(sb.categories[0].name).toBe('Work');
    setSidebar('boss', 'w', sb);
    expect(prefsOf('boss').sidebar?.w?.favs).toEqual(['general']);
    expect(() => SidebarSchema.parse({ categories: [{ id: 'bad id', name: 'x', items: [] }] })).toThrow();
  });
});

describe('threads view (C6)', () => {
  it('lists followed threads with unread replies by others, and marks them read', async () => {
    let now = Date.now();
    const add = (thread: string | undefined, author: typeof mira | typeof human, text: string) =>
      appendMessage(ws, { channel: 'general', ...(thread && { thread }), author, text }, (now += 1000));
    const mine = await add(undefined, human, 'q');
    await add(mine.id, mira, 'a1');
    const last = await add(mine.id, mira, 'hey @boss');
    await add(undefined, human, 'no replies');
    let list = await threadsForUser(ws.id, 'boss');
    expect(list.map((t) => [t.root.id, t.unread, t.mentioned, t.root.replies.count])).toEqual([[mine.id, 2, true, 2]]);
    markThreadsRead('boss', ws.id, { [mine.id]: last.ts });
    expect(threadMarksOf('boss', ws.id)).toEqual({ [mine.id]: last.ts });
    list = await threadsForUser(ws.id, 'boss', {}, threadMarksOf('boss', ws.id));
    expect(list[0].unread).toBe(0);
    expect(await threadsForUser(ws.id, 'boss', { [mine.id]: false })).toEqual([]);
  });
});

describe('search filters (C7)', () => {
  it('parses from:, in:, on:, before:, after: and keeps the words', () => {
    const p = parseSearchQuery('deploy from:@Mira in:#general on:2026-12-01 "big thing"');
    expect(p.words).toBe('deploy "big thing"');
    expect(p.from).toEqual(['mira']);
    expect(p.in).toEqual(['general']);
    expect(p.after).toBe(new Date(2026, 11, 1).getTime());
    expect(p.before).toBe(new Date(2026, 11, 2).getTime());
    expect(parseSearchQuery('after:2026-12-01').after).toBe(new Date(2026, 11, 2).getTime());
    expect(parseSearchQuery('on:yesterday').words).toBe('on:yesterday');
  });

  it('filters by author, channel and date, with or without words', async () => {
    const t = new Date(2026, 5, 10, 12).getTime();
    await appendMessage(ws, { channel: 'general', author: mira, text: 'deploy done' }, t);
    await appendMessage(ws, { channel: 'general', author: human, text: 'deploy again' }, t + 86_400_000);
    expect((await searchMessages(ws.id, 'deploy', 50, { from: ['mira'], in: [] })).map((m) => m.text)).toEqual([
      'deploy done',
    ]);
    expect(
      (await searchMessages(ws.id, '', 50, { from: [], in: ['general'], after: t + 3_600_000 })).map((m) => m.text)
    ).toContain('deploy again');
    expect(await searchMessages(ws.id, 'deploy', 50, { from: [], in: ['tasks'] })).toEqual([]);
  });
});
