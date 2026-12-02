import { html, useEffect, useRef, useState } from '../vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from '../api.js';
import { characterAssetUrl } from './assets.js';
import { create, SIZE } from './player.js';
import { PRESETS, randomRecipe, recipeForId } from './presets.js';

const groups = [
  [
    'Face',
    [
      ['base', 'Base'],
      ['shape', 'Face shape'],
      ['skin', 'Skin'],
      ['eyes', 'Eyes'],
    ],
  ],
  ['Hair', [['hair', 'Hairstyle']]],
  [
    'Clothes',
    [
      ['outfit', 'Outfit'],
      ['pal', 'Color palette'],
    ],
  ],
  [
    'Accessories',
    [
      ['ears', 'Ears'],
      ['head', 'Headwear'],
      ['face', 'Face accessory'],
      ['back', 'Back accessory'],
    ],
  ],
  ['Room', [['room', 'Background']]],
  [
    'Desk',
    [
      ['d1', 'Left side'],
      ['d2', 'Right side'],
      ['d3', 'Front'],
    ],
  ],
];

const desk =
  'Plant|Monstera|Cactus|Mug|Books|Lamp|Photo frame|Pencils|Clock|Rubber duck|Speaker|Cupcake|Puzzle cube|Globe|Notebook|Cat|Donut|Bubble tea|Dice|Candle|Dinosaur|Thermos|Bottle|Camera|Radio|Crystal|Robot|Ramen|Trophy|Rocket'.split(
    '|'
  );
const labels = {
  base: ['Feminine', 'Masculine'],
  shape: ['Round', 'Oval', 'Angular', 'Square', 'Heart'],
  skin: ['Fair', 'Peach', 'Honey', 'Tan', 'Brown', 'Deep brown'],
  hair: 'Long straight|Long waves|Hime|Bob|Side bob|High pigtails|Low pigtails|Ponytail|Side ponytail|Low ponytail|Bun|Double buns|Single braid|Double braids|Ringlets|Side fringe|Long side fringe|Wolf cut|Mullet|Short sweep|Short part|Buzz cut|Quiff|Spiky|Tall spikes|Undercut|Curly|Afro|Samurai|Curly ponytail'.split(
    '|'
  ),
  eyes: 'Round|Big|Small|Dot|Sharp|Hawk|Soft|Sleepy|Downturned|Cat|Snake|Dragon|Star|Heart|Plus|Ring|Robot|Blank|Tall|Wide|Curled lashes|Thick lashes|Plain|Stern|Gentle|Sly|Amazed|Fierce|Worried|Calm'.split(
    '|'
  ),
  outfit:
    'Hoodie|Sailor|Suit|Kimono|Yukata|Kebaya|Batik|T-shirt|Polo|Dress shirt|Sweater|Cardigan|Leather jacket|Bomber|Varsity|Lab coat|Nurse|Chef|Barista|Maid|Waiter|Overalls|Ninja|Knight|Wizard|Prince|Idol|Astronaut|Cyber|Silat'.split(
      '|'
    ),
  pal: 'Tea|Sea|Sakura|Sunset|Forest|Night|Charcoal|Blond|Silver|Red|Grape|Mint'.split('|'),
  ears: 'None|Cat|Fox|Wolf|Rabbit|Dog|Mouse|Bear|Devil|Oni|Dragon|Ram|Elf|Unicorn|Axolotl'.split('|'),
  head: 'None|Bow|Headband|Flower|Crown|Halo|Headphones|Goggles|Beret|Beanie|Cap|Chef hat|Witch hat|Pirate hat|Nurse cap'.split(
    '|'
  ),
  face: 'None|Round glasses|Square glasses|Sunglasses|Monocle|Mask|Eye patch|Bandage|Freckles|Visor|Mustache|Beard'.split(
    '|'
  ),
  back: 'None|Angel wings|Bat wings|Fairy wings|Sword|Cape|Backpack'.split('|'),
  room: 'Bedroom|Blue bedroom|Office|Night office|Meeting room|Library|Café|Bakery|Game room|Streaming studio|Music studio|Greenhouse|City balcony|Beach|Mountains|Log cabin|Winter|Sakura|Dojo|Temple|Castle|Wizard tower|Outer space|Lab|Server room|Classroom|Gallery|Aquarium|Living room|Kitchen'.split(
    '|'
  ),
  d1: desk,
  d2: desk,
  d3: PRESETS.d3.map((name) => desk[PRESETS.d1.indexOf(name)]),
};

const encode = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

export function CharacterEditor({ agent, quality, onSaved }) {
  const path = `api/agents/${encodeURIComponent(agent.id)}/character`;
  const [saved, setSaved] = useState(undefined);
  const [recipe, setRecipe] = useState(null);
  const [history, setHistory] = useState([]);
  const [baked, setBaked] = useState(null);
  const [bakeError, setBakeError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const canvas = useRef(null);
  const pending = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    api(path)
      .then((r) => {
        if (!active) return;
        if (!r.ok) throw new Error(errorText(r, 'Could not load the character.'));
        setSaved(r.json.data);
        setRecipe(r.json.data?.recipe ?? recipeForId(agent.id));
      })
      .catch((err) => {
        if (active) setLoadError(err.message);
      });
    return () => {
      active = false;
    };
  }, [path]);

  const needsBake = !!recipe && recipe !== saved?.recipe;
  const draft = baked?.recipe === recipe ? baked : null;

  useEffect(() => {
    if (!needsBake) return;
    let active = true;
    setBakeError('');
    const timer = setTimeout(() => {
      pending.current = pending.current
        .then(async () => {
          if (!active) return;
          const { bakeCharacter } = await import('./maker.js');
          if (!active) return;
          const result = await bakeCharacter(recipe);
          if (active) setBaked({ ...result, recipe });
        })
        .catch(() => {
          if (active) setBakeError('Could not make the preview. Choose another part or undo.');
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [recipe, needsBake]);

  const source = needsBake ? draft : saved;
  useEffect(() => {
    if (!source || !canvas.current) return;
    const target = canvas.current;
    const abort = new AbortController();
    const urls = [];
    const assets = {};
    for (const name of quality === 'avatar' ? ['still'] : ['sheet', 'room', 'still']) {
      if (source.assets) {
        assets[name] = characterAssetUrl(agent.id, name, source.assets[name]);
      } else {
        assets[name] = URL.createObjectURL(source[name]);
        urls.push(assets[name]);
      }
    }
    let player;
    setPreviewError('');
    create(target, { assets, layout: source.layout, recipe: source.recipe, quality, signal: abort.signal })
      .then((p) => {
        if (abort.signal.aborted) {
          p.destroy();
          return;
        }
        player = p;
        player.setState('working');
      })
      .catch(() => {
        if (!abort.signal.aborted) setPreviewError('Could not show the preview.');
      });
    return () => {
      abort.abort();
      player?.destroy();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [source, quality, agent.id]);

  const change = (next) => {
    setHistory([...history, recipe]);
    setRecipe(next);
    setStatus('');
  };
  const undo = () => {
    setRecipe(history.at(-1));
    setHistory(history.slice(0, -1));
    setStatus('');
  };
  const act = async (action) => {
    setBusy(true);
    setStatus(action === 'save' ? 'Saving…' : '');
    try {
      let result;
      if (action === 'save') {
        const { layout, sheet, room, still } = draft;
        result = await api(path, {
          method: 'PUT',
          body: { recipe, layout, sheet: await encode(sheet), room: await encode(room), still: await encode(still) },
        });
      } else if (action === 'remove') {
        result = await api(path, { method: 'DELETE' });
      } else {
        result = await api(`api/agents/${encodeURIComponent(agent.id)}`, {
          method: 'PATCH',
          body: { avatar: `character:${saved.assets.still}` },
        });
      }
      if (!result.ok) throw new Error(errorText(result, 'Could not update the character.'));
      if (action !== 'select') {
        const next = result.json.data ?? null;
        setSaved(next);
        setRecipe(next?.recipe ?? recipeForId(agent.id));
        setBaked(null);
        setHistory([]);
      }
      setStatus({ save: 'Saved.', remove: 'Removed.', select: 'Avatar updated.' }[action]);
      onSaved();
    } catch (err) {
      setStatus(err.message || 'Could not update the character.');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return html`<p class="error" role="alert">${loadError}</p>`;
  if (!recipe) return html`<p class="hint" role="status">Loading character…</p>`;

  return html`<div class="pg-detail pg-character">
    <aside class="pg-detail-side pg-box" aria-label="Character preview">
      <h2>Preview</h2>
      <canvas
        class="pg-character-preview"
        ref=${canvas}
        width=${SIZE}
        height=${SIZE}
        role="img"
        aria-label=${`${agent.name}'s character`}
      ></canvas>
      <p class="meta" role="status">${status || (needsBake && !draft && !bakeError ? 'Making preview…' : '')}</p>
      ${(bakeError || previewError) && html`<p class="error" role="alert">${bakeError || previewError}</p>`}
      <div class="pg-actions">
        <button type="button" class="btn" disabled=${busy} onClick=${() => change(randomRecipe(recipe.base))}>
          Random
        </button>
        <button type="button" class="btn" disabled=${busy || !history.length} onClick=${undo}>Undo</button>
        <button type="button" class="btn primary" disabled=${busy || !draft} onClick=${() => act('save')}>Save</button>
        ${saved &&
        agent.avatar !== `character:${saved.assets.still}` &&
        html` <button type="button" class="btn" disabled=${busy} onClick=${() => act('select')}>Use as avatar</button>`}
        ${saved &&
        html`<button
          type="button"
          class="btn"
          disabled=${busy}
          onClick=${() => confirm('Remove this character?') && act('remove')}
        >
          Remove
        </button>`}
      </div>
    </aside>
    <div class="pg-tab-body pg-character-parts">
      ${groups.map(
        ([group, parts]) =>
          html` <fieldset key=${group} class="bare" disabled=${busy}>
            <legend>${group}</legend>
            <div class="pg-character-fields">
              ${parts.map(
                ([key, label]) =>
                  html`<label key=${key}
                    >${label}
                    <select value=${recipe[key]} onChange=${(e) => change({ ...recipe, [key]: e.currentTarget.value })}>
                      ${PRESETS[key].map((value, i) =>
                        key.startsWith('d') && ['d1', 'd2', 'd3'].some((slot) => slot !== key && recipe[slot] === value)
                          ? null
                          : html`<option key=${value} value=${value}>${labels[key][i]}</option>`
                      )}
                    </select>
                  </label>`
              )}
            </div>
          </fieldset>`
      )}
    </div>
  </div>`;
}
