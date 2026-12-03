import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { CharacterAsset, getCharacter, getCharacterImage, type CharacterRecipe } from '../agents/character-store.js';
import type { Meeting } from '../agents/meeting-store.js';
import { isValidBasePath } from '../config/base-path.js';

export const CAMERA_JPEG_BYTES = 32 * 1024;
export const cameraRenderPath = (mid: string) => `/api/meetings/${mid}/camera-render`;

export function cameraRenderDocument(base: string): string {
  return `<!doctype html><meta charset="utf-8"><base href="${isValidBasePath(base) ? base : ''}/">
<title>Meeting cameras</title><div id="cameras"></div>
<script type="module" src="conclave/meeting-camera-render.js"></script>`;
}

export interface CameraCharacter {
  id: string;
  name: string;
  avatar: string;
  bundle: NonNullable<Awaited<ReturnType<typeof getCharacter>>>;
}

export interface CameraTile {
  key: string;
  agent: CameraCharacter;
  fps: number;
  capture: boolean;
  positionMs?: number;
}

export interface CameraScene {
  meeting?: Pick<
    Meeting,
    'id' | 'state' | 'participants' | 'queue' | 'waiting' | 'round' | 'turns' | 'createdAt' | 'updatedAt' | 'startedAt'
  >;
  live: Record<string, { sessionId?: string; working: boolean } | undefined>;
  activity: Record<string, { active: boolean; needsApproval: boolean }>;
  approval: string[];
  tiles: CameraTile[];
}

export interface CameraFrame {
  key: string;
  jpeg?: Buffer;
}

export interface CameraPage {
  render(scene: CameraScene): Promise<CameraFrame[]>;
  preview(recipe: CharacterRecipe): Promise<Buffer>;
  bake(recipe: CharacterRecipe): Promise<unknown>;
  close(): Promise<void>;
}

export interface CameraBrowser {
  page(mid: string, lost: () => void): Promise<CameraPage>;
  close(): Promise<void>;
}

export type CameraLauncher = (lost: () => void) => Promise<CameraBrowser>;

const ORIGIN = 'https://meeting-cameras.invalid';

async function openPage(browser: Browser, publicDir: string, mid: string, lost: () => void): Promise<CameraPage> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    page.on('crash', lost);
    const documentPath = cameraRenderPath(mid);
    let characters = new Map<string, CameraCharacter>();
    // Fulfill the page and its assets locally so Chromium never receives a viewer credential.
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN || route.request().method() !== 'GET') return route.abort();
      try {
        if (url.pathname === documentPath) {
          return await route.fulfill({
            contentType: 'text/html',
            headers: {
              'Content-Security-Policy':
                "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'self'",
            },
            body: cameraRenderDocument(''),
          });
        }
        if (/^\/conclave\/(?:[\w-]+\/)*[\w.-]+\.js$/.test(url.pathname)) {
          return await route.fulfill({
            contentType: 'text/javascript',
            body: await readFile(join(publicDir, url.pathname)),
          });
        }
        const asset = /^\/api\/agents\/([a-z0-9-]+)\/character(?:\/(sheet|room|still)\/([a-f0-9]{64})\.webp)?$/.exec(
          url.pathname
        );
        const character = asset && characters.get(asset[1]);
        if (asset && character) {
          if (!asset[2]) return await route.fulfill({ json: { success: true, data: character.bundle } });
          const name = CharacterAsset.parse(asset[2]);
          if (character.bundle.assets[name] === asset[3]) {
            return await route.fulfill({
              contentType: 'image/webp',
              body: await getCharacterImage(character.id, name, asset[3]),
            });
          }
        }
      } catch {
        // A character may be replaced while its images are loading.
      }
      return route.abort().catch(() => {});
    });
    await page.goto(ORIGIN + documentPath, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('typeof window.renderMeetingCameras === "function"', undefined, { timeout: 5000 });
    type WireFrame = { key: string; base64?: string };
    async function make<T>(recipe: CharacterRecipe, preview: boolean) {
      return page.evaluate<T, { recipe: CharacterRecipe; preview: boolean }>(
        (value) =>
          (globalThis as unknown as { renderCharacterMaker(input: typeof value): Promise<T> }).renderCharacterMaker(
            value
          ),
        { recipe, preview }
      );
    }
    return {
      async render(scene) {
        const { tiles, ...state } = scene;
        characters = new Map(tiles.map(({ agent }) => [agent.id, agent]));
        const input = {
          ...state,
          tiles: tiles.map(({ agent: { bundle: _, ...agent }, ...tile }) => ({ ...tile, agent })),
        };
        const frames = await page.evaluate<WireFrame[], typeof input>(
          (value) =>
            (globalThis as unknown as { renderMeetingCameras(scene: typeof value): WireFrame[] }).renderMeetingCameras(
              value
            ),
          input
        );
        return frames.map(({ key, base64 }) => ({ key, jpeg: base64 ? Buffer.from(base64, 'base64') : undefined }));
      },
      async preview(recipe) {
        return Buffer.from(await make<string>(recipe, true), 'base64');
      },
      bake: (recipe) => make<unknown>(recipe, false),
      close: () => context.close(),
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

export function launchMeetingCameras(publicDir: string): CameraLauncher {
  return async (lost) => {
    if (process.env.VITEST) throw new Error('Camera tests must supply a launcher');
    const { chromium } = await import('playwright');
    // The isolated renderer needs WebGL for the maker on hosts without a GPU.
    const browser = await chromium.launch({ timeout: 15_000, args: ['--enable-unsafe-swiftshader'] });
    browser.on('disconnected', lost);
    return { page: (mid, pageLost) => openPage(browser, publicDir, mid, pageLost), close: () => browser.close() };
  };
}
