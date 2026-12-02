/**
 * @fileoverview Pure helpers of the workspace chat (no DOM): message text as blocks, and message grouping.
 */
const day = (ts) => new Date(ts).toDateString();

/** Pure: message text as blocks: the file viewer's Markdown, with a paragraph's line breaks kept. */
export const textBlocks = (text) => mdBlocks(text, '\n');

const GROUP_MS = 5 * 60_000;
/** Pure: the message continues the one before it (same author, same day, within 5 minutes). */
export const continues = (prev, m) =>
  !!prev &&
  m.author.kind !== 'system' &&
  prev.author.kind === m.author.kind &&
  prev.author.id === m.author.id &&
  m.ts - prev.ts < GROUP_MS &&
  day(prev.ts) === day(m.ts);

/** The reactions offered; the server accepts exactly these (chat-store REACTIONS). */
export const REACTIONS = ['👍', '❤️', '😄', '🎉', '👀', '🙏', '✅', '🚀'];

/** Pure: index of the first message newer than `after` that someone else wrote, or -1. */
export function firstNewIndex(messages, after, me) {
  return messages.findIndex((m) => m.ts > after && !(m.author.kind === 'human' && m.author.id === me));
}

/** Pure: the @mention being typed just before the caret, as { start (index of @), query (lowercase) }, or null. */
export function mentionQuery(text, caret) {
  const m = /(^|\s)@([\w-]{0,40})$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/**
 * Pure: Markdown for the file viewer, as blocks (no HTML): fenced code, # headings, ---, > quotes,
 * | tables |, lists and paragraphs. Inline marks are left to the renderer.
 */
export function mdBlocks(text, sep = ' ') {
  const blocks = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let para = [];
  let list = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(sep) });
    if (list) blocks.push(list);
    para = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = /^\s*```\s*([\w+#.-]*)/.exec(line))) {
      flush();
      const lang = m[1].toLowerCase();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      blocks.push({ kind: 'code', text: code.join('\n'), ...(lang && { lang }) });
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
      flush();
      blocks.push({ kind: 'h', level: m[1].length, text: m[2] });
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push({ kind: 'hr' });
    } else if (/^\s*>/.test(line)) {
      flush();
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      blocks.push({ kind: 'quote', blocks: mdBlocks(quote.join('\n'), sep) });
    } else if (
      /^\s*\|.*\|\s*$/.test(line) &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '') &&
      lines[i + 1].includes('-')
    ) {
      flush();
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ kind: 'table', head, rows });
    } else if ((m = /^\s*(?:([-*+])|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line))) {
      const kind = m[1] ? 'ul' : 'ol';
      if (para.length || (list && list.kind !== kind)) flush();
      list ??= { kind, items: [] };
      // A task list item `- [ ]` / `- [x]`: checks[i] is true / false, undefined for a plain item.
      if (m[3] !== undefined) (list.checks ??= [])[list.items.length] = m[3] !== ' ';
      list.items.push(m[4]);
    } else if (!line.trim()) flush();
    else if (list && /^\s+\S/.test(line)) list.items[list.items.length - 1] += ' ' + line.trim();
    else {
      if (list) flush();
      para.push(sep === ' ' ? line.trim() : line.trimEnd());
    }
  }
  flush();
  return blocks;
}

/**
 * Pure: the message counts toward my mention badge (Mattermost's rule): someone else wrote it, and it is
 * in a direct message or names me (@me, any case).
 */
export function mentionsMe(m, me, channel = m.channel) {
  if (!me || (m.author.kind === 'human' && m.author.id === me)) return false;
  if (channel.startsWith('dm-')) return true;
  const esc = me.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w@])@${esc}(?![\\w-])`, 'i').test(m.text ?? '');
}

/** Pure: the text is one to four emoji and nothing else (shown large, like Mattermost). */
export function isJumbo(text) {
  const t = (text ?? '').replace(/\s+/g, '');
  if (!t || /[\p{L}\p{N}]/u.test(t)) return false;
  const n = t.match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu);
  return !!n && n.length <= 4 && n.join('') === t;
}

/**
 * Pure: the agents still answering my latest message in this list: the ones it went to (its @mentions,
 * else the DM's agent, else the lead) that are working and have not posted since. For "X is typing…".
 */
export function pendingRepliers(messages, { me, agents, lead, dmAgent, working }) {
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i].author.kind === 'human' && messages[i].author.id === me)) i--;
  if (i < 0) return [];
  const text = messages[i].text.toLowerCase();
  let to = agents
    .filter((a) =>
      new RegExp(`@(${a.id}|${a.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\w-])`).test(text)
    )
    .map((a) => a.id);
  if (!to.length) to = dmAgent ? [dmAgent] : lead ? [lead] : [];
  const answered = new Set(messages.slice(i + 1).map((m) => m.author.kind === 'agent' && m.author.id));
  return to.filter((a) => working(a) && !answered.has(a));
}

/** Notification defaults (Mattermost parity C10); the user's own are `notify` in /api/me/prefs. */
export const NOTIFY0 = { desktop: 'mentions', sound: true, keywords: [], channels: {} };

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Pure: why this message should notify me ('mention' | 'keyword' | 'message'), or null.
 * ctx: { me, ws, prefs (from /api/me/prefs), here (the channel is open in a focused tab), now }.
 * Never for my own or a deleted message, while I am on do not disturb, in a muted channel, or where I am reading.
 */
export function notifyReason(m, { me, ws, prefs, here, now = Date.now() }) {
  if (!me || m.deleted || (m.author?.kind === 'human' && m.author.id === me)) return null;
  if (here) return null;
  const st = prefs?.status;
  if (st?.state === 'dnd' && !(st.until && st.until <= now)) return null;
  if (prefs?.sidebar?.[ws]?.muted?.includes(m.channel)) return null;
  const n = { ...NOTIFY0, ...prefs?.notify };
  const level = n.channels?.[`${ws}:${m.channel}`] ?? n.desktop;
  if (level === 'none') return null;
  if (mentionsMe(m, me)) return 'mention';
  const words = (n.keywords ?? []).filter(Boolean);
  if (words.length && new RegExp(`(^|\\W)(${words.map(escRe).join('|')})(?!\\w)`, 'i').test(m.text ?? ''))
    return 'keyword';
  return level === 'all' && !m.thread ? 'message' : null;
}
