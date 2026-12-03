import { createHash } from 'node:crypto';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { AgentStoreError } from './agent-store.js';

const MAX_IMAGE_BYTES = 512 * 1024;
const icons = [
  'code',
  'flask',
  'gamepad',
  'rocket',
  'chart',
  'book',
  'brain',
  'leaf',
  'globe',
  'camera',
  'music',
  'bag',
  'wrench',
  'paw',
  'star',
] as const;
const colors = ['teal', 'blue', 'green', 'red', 'amber', 'slate'] as const;

const initials = z.object({ kind: z.literal('initials') }).strict();
const icon = z.object({ kind: z.literal('icon'), icon: z.enum(icons), color: z.enum(colors) }).strict();
export const WorkspaceLogoHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const WorkspaceLogoSchema = z.discriminatedUnion('kind', [
  initials,
  icon,
  z.object({ kind: z.literal('image'), hash: WorkspaceLogoHashSchema }).strict(),
]);
export const WorkspaceLogoInputSchema = z.discriminatedUnion('kind', [
  initials,
  icon,
  z.object({ kind: z.literal('image'), data: z.base64().max(4 * Math.ceil(MAX_IMAGE_BYTES / 3)) }).strict(),
]);

export type WorkspaceLogo = z.infer<typeof WorkspaceLogoSchema>;

export const workspaceLogoPath = (id: string, hash: string) => dataPath('workspace-logos', `${id}.${hash}`);

export function imageLogoType(bytes: Buffer) {
  if (bytes.length > MAX_IMAGE_BYTES) return undefined;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16))
  )
    return 'image/webp';
  return undefined;
}

export function prepareWorkspaceLogo(input: z.infer<typeof WorkspaceLogoInputSchema>): {
  logo: WorkspaceLogo;
  bytes?: Buffer;
} {
  if (input.kind !== 'image') return { logo: input };
  const bytes = Buffer.from(input.data, 'base64');
  if (!imageLogoType(bytes)) {
    throw new AgentStoreError('Choose a PNG, JPEG or WebP image up to 512 KB.', 'invalid');
  }
  return { logo: { kind: 'image', hash: createHash('sha256').update(bytes).digest('hex') }, bytes };
}
