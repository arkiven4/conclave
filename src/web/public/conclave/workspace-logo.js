import { html, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';

export const workspaceIcons = {
  code: ['Code', 'M8 6 2 12l6 6m8-12 6 6-6 6m-2-14-4 16'],
  flask: ['Flask', 'M9 3h6m-5 0v7l-6 8a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-8V3M7 15h10'],
  gamepad: [
    'Gamepad',
    'M7 7h10c2 0 3 2 4 5l1 4c0 3-3 4-5 1l-2-2H9l-2 2c-2 3-5 2-5-1l1-4c1-3 2-5 4-5Zm0 3v4m-2-2h4m7-1h.1m2 2h.1',
  ],
  rocket: [
    'Rocket',
    'M9 15 6 12c3-5 8-8 14-8 0 6-3 11-8 14l-3-3Zm-3-3H3l-1 5 5-1m5 2v3l-5 1 1-5m5-6a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z',
  ],
  chart: ['Chart', 'M4 4v16h16M8 16v-4m5 4V8m5 8V5'],
  book: ['Book', 'M12 6C9 4 6 4 3 5v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v13M6 9h3m6 0h3'],
  brain: [
    'Brain',
    'M12 6c0-4-6-4-6 1-4 1-5 6-2 8-1 4 4 7 6 4 1 2 2 1 2-1V6Zm0 0c0-4 6-4 6 1 4 1 5 6 2 8 1 4-4 7-6 4-1 2-2 1-2-1M6 7l2 2m10-2-2 2m-12 6c2 0 3-1 3-3m13 3c-2 0-3-1-3-3',
  ],
  leaf: ['Leaf', 'M4 20 16 8M7 17C1 10 9 5 20 4c-1 11-6 19-13 13Z'],
  globe: ['Globe', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18m-9-9c-5 4-5 14 0 18 5-4 5-14 0-18Z'],
  camera: [
    'Camera',
    'M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Zm11 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  ],
  music: ['Music note', 'M9 17V6l11-2v11M9 9l11-2M9 17c0 3-5 4-5 1s5-4 5-1Zm11-2c0 3-5 4-5 1s5-4 5-1Z'],
  bag: ['Shopping bag', 'M5 8h14l1 12H4L5 8Zm4 2V6a3 3 0 0 1 6 0v4'],
  wrench: ['Wrench', 'M15 4c-4-1-7 3-5 7l-6 6a2 2 0 0 0 3 3l6-6c4 2 8-1 7-5l-3 3-4-4 2-4Z'],
  paw: [
    'Paw',
    'M8 12c-2 2-5 4-3 7 1 2 5 0 7 0s6 2 7 0c2-3-1-5-3-7-2-2-6-2-8 0Zm-2-3c-2 1-4-2-2-3s4 2 2 3Zm4-2c-2 0-3-4-1-4s3 4 1 4Zm4 0c-2 0-1-4 1-4s1 4-1 4Zm4 2c-2-1 0-4 2-3s0 4-2 3Z',
  ],
  star: ['Star', 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z'],
};

const colors = {
  teal: ['Teal', '--accent'],
  blue: ['Blue', '--working'],
  green: ['Green', '--ok'],
  red: ['Red', '--error'],
  amber: ['Amber', '--brand'],
  slate: ['Slate', '--chrome'],
};
const maxImageBytes = 512 * 1024;
const imageError = 'Choose a PNG, JPEG or WebP image up to 512 KB.';

export function WorkspaceLogo({ ws, variant = '' }) {
  const { logo, name } = ws;
  const initials = (name || '?').trim();
  const first = (initials.charAt(0) || '?').toUpperCase();
  const fallback = variant === 'rail' ? first + initials.charAt(1).toLowerCase() : first;
  const path = logo?.kind === 'icon' && Object.hasOwn(workspaceIcons, logo.icon) && workspaceIcons[logo.icon][1];
  const color = path && Object.hasOwn(colors, logo.color) && colors[logo.color][1];
  const src =
    logo?.kind === 'image' &&
    (logo.data
      ? 'data:image/png;base64,' + logo.data
      : /^[a-f0-9]{64}$/.test(logo.hash) && `api/workspaces/${encodeURIComponent(ws.id)}/logo/${logo.hash}`);
  const [failed, setFailed] = useState(null);
  return html`<span
    class=${'ws-icon' + (variant ? ' ws-logo-' + variant : '')}
    style=${color
      ? { background: `var(${color})`, color: logo.color === 'amber' ? 'var(--chrome)' : 'white' }
      : undefined}
    aria-hidden="true"
  >
    ${path && color
      ? html`<svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d=${path} />
        </svg>`
      : src && failed !== src
        ? html`<img key=${src} src=${src} alt="" onError=${() => setFailed(src)} />`
        : fallback}
  </span>`;
}

async function resizeLogo(file) {
  if (file.size > maxImageBytes) throw new Error(imageError);
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const prefix = String.fromCharCode(...head);
  const png = prefix.startsWith('\x89PNG\r\n\x1a\n');
  const jpeg = head[0] === 255 && head[1] === 216 && head[2] === 255;
  const webp = prefix.startsWith('RIFF') && /^WEBPVP8[ LX]/.test(prefix.slice(8));
  if (!png && !jpeg && !webp) throw new Error(imageError);
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const side = Math.min(image.width, image.height);
    canvas
      .getContext('2d')
      .drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
    return { kind: 'image', data: canvas.toDataURL('image/png').split(',')[1] };
  } finally {
    image.close();
  }
}

export function LogoPicker({ ws, onChange, busy, onBusy }) {
  const [err, setErr] = useState('');
  const input = useRef(null);
  const icon = ws.logo?.kind === 'icon' ? ws.logo : null;
  const select = (logo) => {
    setErr('');
    onChange(logo);
  };
  async function upload(e) {
    const file = e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!file) return;
    onBusy(true);
    setErr('');
    try {
      select(await resizeLogo(file));
    } catch {
      setErr(imageError);
    } finally {
      onBusy(false);
    }
  }
  return html`<fieldset class="bare ws-logo-picker" disabled=${busy}>
    <legend>Workspace logo</legend>
    <div class="ws-logo-options">
      <${WorkspaceLogo} ws=${ws} />
      <button type="button" class="btn" onClick=${() => input.current.click()}>Upload image</button>
      <input ref=${input} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange=${upload} />
      <button
        type="button"
        class="btn"
        onClick=${() => select({ kind: 'initials' })}
        disabled=${!ws.logo || ws.logo.kind === 'initials'}
      >
        Use initials
      </button>
    </div>
    ${err && html`<p class="error" role="alert">${err}</p>`}
    <div class="ws-logo-options" role="group" aria-label="Built-in icons">
      ${Object.entries(workspaceIcons).map(
        ([id, [label]]) =>
          html`<button
            key=${id}
            type="button"
            class="ws-logo-option"
            title=${label}
            aria-label=${label}
            aria-pressed=${icon?.icon === id}
            onClick=${() => select({ kind: 'icon', icon: id, color: icon?.color || 'teal' })}
          >
            <${WorkspaceLogo} ws=${{ ...ws, logo: { kind: 'icon', icon: id, color: icon?.color || 'teal' } }} />
          </button>`
      )}
    </div>
    ${icon &&
    html`<div class="ws-logo-options" role="group" aria-label="Background color">
      ${Object.entries(colors).map(
        ([id, [label, token]]) =>
          html`<button
            key=${id}
            type="button"
            class="ws-logo-option"
            title=${label}
            aria-label=${label}
            aria-pressed=${icon.color === id}
            onClick=${() => select({ ...icon, color: id })}
          >
            <span class="ws-logo-swatch" style=${{ background: `var(${token})` }}></span>
          </button>`
      )}
    </div>`}
  </fieldset>`;
}
