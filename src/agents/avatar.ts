/**
 * @fileoverview Agent avatars, drawn locally with DiceBear (engine MIT). Only styles whose art is
 * CC0 1.0 per `@dicebear/styles` LICENSE.md (11.0.0) are allowed, so no attribution page is needed.
 * Never call DiceBear's public HTTP API: the seed is an agent name and must not leave the machine.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Avatar, Style } from '@dicebear/core';

/** Re-check against `node_modules/@dicebear/styles/LICENSE.md` whenever the package is bumped. */
export const AVATAR_STYLES = [
  'notionists',
  'notionists-neutral',
  'lorelei',
  'lorelei-neutral',
  'open-peeps',
  'pixel-art',
  'pixel-art-neutral',
  'thumbs',
  'voxel-bot',
  'pixelbot',
  'initials',
] as const;
export type AvatarStyle = (typeof AVATAR_STYLES)[number];
export const DEFAULT_AVATAR_STYLE: AvatarStyle = 'notionists';

const require = createRequire(import.meta.url);
const styles = new Map<AvatarStyle, Style>();

export function isAvatarStyle(s: unknown): s is AvatarStyle {
  return typeof s === 'string' && (AVATAR_STYLES as readonly string[]).includes(s);
}

/** Same style + seed always gives the same SVG. Throws on a style outside the CC0 allowlist. */
export function renderAvatar(style: AvatarStyle, seed: string, size = 128): string {
  if (!isAvatarStyle(style)) throw new Error(`avatar style not allowed: ${String(style)}`);
  let st = styles.get(style);
  if (!st) {
    st = new Style(JSON.parse(readFileSync(require.resolve(`@dicebear/styles/${style}.json`), 'utf8')));
    styles.set(style, st);
  }
  return new Avatar(st, { seed: seed.slice(0, 200), size }).toString();
}
