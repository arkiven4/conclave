import { html, render } from './vendor/htm-preact-standalone-3.1.1.js';
import { CharacterTile } from './meeting-motion.js';
import { BREATH_MS, SETTLE_MS, enqueueSpeech, tileState } from './meeting-logic.js';
import { buildReplay, replayFrame } from './meeting-replay-logic.js';
import { create, SIZE } from './character/player.js';

const root = document.querySelector('#cameras');
root.style.cssText = 'display:grid;grid-template-columns:repeat(3, 360px)';
const output = document.createElement('canvas');
output.width = 360;
output.height = 270;
const ctx = output.getContext('2d');
ctx.globalCompositeOperation = 'copy';
const tiles = { current: new Map() };
const noAudio = () => undefined;

let meeting;
let replay;
let queue = [];
let speech = null;
let deadline = 0;
let glance;
let nextGlance = 0;
let baked;
let preview;
const makerCanvas = document.createElement('canvas');
makerCanvas.width = makerCanvas.height = SIZE;

const encode = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

function jpeg() {
  const base64 = output.toDataURL('image/jpeg', 0.3).split(',')[1];
  return base64.length <= Math.ceil((32 * 1024) / 3) * 4 ? base64 : '';
}

window.renderCharacterMaker = async ({ recipe, preview: animate }) => {
  const key = JSON.stringify(recipe);
  if (baked?.key !== key) {
    const { bakeCharacter } = await import('./character/maker.js');
    baked = { key, ...(await bakeCharacter(recipe)) };
  }
  const { sheet, room, still, layout } = baked;
  if (!animate) {
    const [atlas, background, portrait] = await Promise.all([sheet, room, still].map(encode));
    return { recipe, layout, sheet: atlas, room: background, still: portrait };
  }
  if (preview?.key !== key) {
    preview?.player.destroy();
    preview = undefined;
    const assets = {
      sheet: URL.createObjectURL(sheet),
      room: URL.createObjectURL(room),
      still: URL.createObjectURL(still),
    };
    try {
      const player = await create(makerCanvas, {
        assets,
        layout,
        recipe,
        quality: 'medium',
        onError: () => {
          preview = undefined;
        },
      });
      player.setState('working');
      preview = { key, player };
    } finally {
      Object.values(assets).forEach((url) => URL.revokeObjectURL(url));
    }
  }
  ctx.clearRect(0, 0, output.width, output.height);
  ctx.drawImage(makerCanvas, (output.width - output.height) / 2, 0, output.height, output.height);
  return jpeg();
};

function liveSpeech(now) {
  while (now >= deadline) {
    const line = queue[0];
    if (!line) {
      speech = null;
      break;
    }
    if (!meeting.participants.includes(line.by)) {
      queue.shift();
      speech = null;
      continue;
    }
    if (!speech && line.breath) {
      speech = { ...line, phase: 'breath' };
      deadline = now + BREATH_MS;
    } else if (speech?.phase !== 'line') {
      speech = { ...line, phase: 'line' };
      deadline = now + line.ms;
    } else {
      queue.shift();
      speech = null;
      if (line.settle) deadline = now + SETTLE_MS;
    }
  }
  return meeting.participants.includes(speech?.by) ? speech : null;
}

window.renderMeetingCameras = ({ meeting: update, live, activity, approval, tiles: wanted }) => {
  const now = performance.now();
  if (update) {
    if (speech && !update.participants.includes(speech.by)) {
      speech = null;
      deadline = now;
      queue = queue.filter(({ by }) => update.participants.includes(by));
    }
    if (meeting) queue = enqueueSpeech(queue, update.turns.slice(meeting.turns.length), update.participants);
    meeting = update;
    replay = meeting.state === 'ended' ? buildReplay(meeting) : null;
  }
  const cue = liveSpeech(now);
  const speaker = cue?.by || (['running', 'closing'].includes(meeting.state) && meeting.waiting[0]) || '';
  const cameras = wanted.map(({ key, agent, fps, positionMs }) => {
    const frame = positionMs === undefined ? null : replayFrame(replay, positionMs);
    const state = frame
      ? frame.states[agent.id]
      : tileState(
          meeting,
          agent.id,
          live[agent.id],
          activity[agent.id]?.needsApproval || approval.includes(agent.id),
          cue?.by,
          activity[agent.id]
        );
    return { key, agent, fps, positionMs, frame, state };
  });
  if (speaker || !nextGlance) nextGlance = now + 9000;
  if (now >= nextGlance && meeting.state !== 'ended') {
    const idle = cameras.filter(({ state }) => state.mood === 'idle');
    if (idle.length) glance = { id: idle[Math.floor(Math.random() * idle.length)].agent.id };
    nextGlance = now + 9000;
  }
  const layout = wanted.map(({ key }) => key).join(',');
  render(
    cameras.map(({ key, agent, fps, positionMs, frame, state }) => {
      return html`<div
        key=${key}
        ref=${(el) => {
          if (!key.includes(':')) {
            if (el) tiles.current.set(agent.id, el);
            else tiles.current.delete(agent.id);
          }
        }}
        style="width:360px;height:270px"
      >
        <${CharacterTile}
          key=${agent.avatar}
          agent=${agent}
          visible=${true}
          quality=${fps <= 5 ? 'low' : 'medium'}
          pose=${state.pose}
          speech=${frame ? frame.speech : cue}
          speaker=${frame ? frame.speaker : speaker}
          tiles=${tiles}
          motion=${true}
          mouthLevel=${noAudio}
          glance=${glance}
          layout=${layout}
          replayTime=${positionMs}
        />
      </div>`;
    }),
    root
  );
  return wanted.flatMap(({ key, capture }, index) => {
    if (!capture) return [];
    const tile = root.children[index];
    const canvas = tile.querySelector('canvas:not([hidden])');
    if (!canvas) return tile.querySelector('img') ? [{ key }] : [];
    const height = (canvas.width * output.height) / output.width;
    ctx.drawImage(canvas, 0, (canvas.height - height) * 0.55, canvas.width, height, 0, 0, output.width, output.height);
    const base64 = jpeg();
    return base64 ? [{ key, base64 }] : [];
  });
};
