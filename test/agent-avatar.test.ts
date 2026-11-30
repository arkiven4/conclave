import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AVATAR_STYLES, renderAvatar, type AvatarStyle } from '../src/agents/avatar.js';

describe('agent avatars', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = renderAvatar('notionists', 'Coder');
    expect(a.startsWith('<svg')).toBe(true);
    expect(renderAvatar('notionists', 'Coder')).toBe(a);
    expect(renderAvatar('notionists', 'Tester')).not.toBe(a);
  });

  it('refuses a style outside the CC0 allowlist', () => {
    expect(() => renderAvatar('fun-emoji' as AvatarStyle, 'x')).toThrow(/not allowed/);
  });

  it('every allowed style is CC0 in the installed LICENSE.md and renders', () => {
    // LICENSE.md is not in the package's exports map; it sits next to dist/.
    const dist = dirname(createRequire(import.meta.url).resolve('@dicebear/styles/notionists.json'));
    const lic = readFileSync(join(dist, '..', 'LICENSE.md'), 'utf8');
    for (const s of AVATAR_STYLES) {
      const block = lic.split(`src/${s}.json)`)[1]?.split('|    File |')[0] ?? '';
      expect(block, s).toMatch(/License \| \[CC0 1\.0\]/);
      expect(renderAvatar(s, 'Mira')).toContain('<svg');
    }
  });
});
