import { DESK } from './desk.js';

/* One short line per preset. Tag: f = feminine, m = masculine, none = both (random only; anyone may pick anything). */
const rows = (s) =>
  Object.fromEntries(
    s
      .trim()
      .split('\n')
      .map((l) => {
        const [n, ...r] = l.trim().split(':');
        return [n.trim(), r.join(':').trim().split(/\s+/)];
      })
  );
/* hair: fringe back side tag */
export const HAIR = rows(`
Panjang lurus: lurus long long f
Panjang gelombang: kanan wave long f
Hime: lurus long hime f
Bob: lurus bob long f
Bob samping: kiri bob short f
Twintail tinggi: lurus twin long f
Twintail rendah: belah twinlow long f
Kuncir kuda: kanan pony long f
Kuncir samping: kiri sidepony short f
Kuncir rendah: belah lowpony long
Cepol satu: belah onebun long f
Cepol dua: lurus buns long f
Kepang satu: kanan braid short f
Kepang dua: lurus braids long f
Ikal bor: lurus drill long f
Satu mata: mata bob long
Satu mata panjang: mata long long f
Wolf cut: kanan wolf short
Mullet: kiri wolf none m
Pendek rapi: kanan none short m
Pendek belah: belah none short m
Cepak: cepak none none m
Jambul: jambul none none m
Jabrik: jabrik none none m
Jabrik besar: jabrik spikes none m
Undercut: kiri undercut none m
Keriting: keriting none none
Afro: afro none none
Samurai: naik onebun none m
Ekor ikal: kiri drillpony long f`);
/* outfit: body sleeve parts... (1 2 w d s = main, accent, white, dark, skin) */
export const OUTFIT = rows(`
Hoodie: 1 1 hood strings
Sailor: 1 1 sailor bow
Jas: 1 1 lapel shirt tie
Kimono: 1 1 cross obi wide
Yukata: 1 1 cross obi wide dots
Kebaya: 1 1 cross dots gem
Batik: 1 1 collar dots buttons
Kaos: 1 s ring badge
Polo: 1 1 collar buttons
Kemeja: w w collar buttons tie
Sweter: 1 1 turtle stripe
Kardigan: 1 1 lapel shirt buttons
Jaket kulit: d d lapel zip
Bomber: 1 1 ring zip badge
Varsity: 1 w ring zip badge
Jas lab: w w lapel shirt tie pocket
Perawat: w w collar plus
Koki: w w scarf buttons2
Barista: w w collar apron
Maid: 1 w apron frill bow
Pelayan: d w shirt bow buttons
Overall: 1 w straps pocket
Ninja: d d cross scarf belt
Ksatria: 1 1 armor gem belt
Penyihir: d d cape gem
Pangeran: w w epaulet sash buttons
Idol: 1 w frill bow gem
Astronot: w w ringbig panel belt
Siber: d d ringbig glow
Silat: w w cross belt`);
/* eyes: width height tilt lid lash pupil brow (pupil: o slit star heart plus ring sq none) */
export const EYES = rows(`
Bulat: 1 1 0 0 1 o 0
Besar: 1.12 1.12 0 0 1 o -.1
Kecil: .85 .78 0 0 1 o 0
Titik: .6 .62 0 0 .6 none 0
Tajam: 1.05 .85 .22 .1 1.2 o .25
Elang: 1 .75 .3 .2 1.3 o .35
Sayu: 1 .95 -.1 .42 1.1 o -.15
Mengantuk: 1 .9 0 .6 1.2 o -.1
Turun: 1.05 1 -.22 0 1 o -.2
Kucing: 1.05 1 .2 0 1.1 slit .1
Ular: .95 .85 .25 .15 1.2 slit .3
Naga: 1.05 1.05 .12 0 1.3 slit .2
Bintang: 1.08 1.08 0 0 1 star -.1
Hati: 1.08 1.08 0 0 1 heart -.1
Plus: 1 1 0 0 1 plus 0
Cincin: 1 1 0 0 1 ring 0
Robot: 1 .9 0 0 .7 sq 0
Kosong: 1 1 0 .15 1 none 0
Tinggi: .88 1.2 0 0 1 o 0
Lebar: 1.2 .85 0 0 1 o 0
Lentik: 1.02 1.05 .1 0 1.8 o 0
Tebal: 1 .95 .05 .1 2.2 o .1
Polos: 1 1 0 0 .4 o 0
Tegas: 1 .85 .1 .22 1.4 o .4
Lembut: 1.05 1.05 -.12 0 .9 ring -.2
Licik: 1.05 .8 .28 .35 1.2 o .2
Kagum: 1.1 1.18 0 0 1 star -.25
Galak: 1 .9 .18 .28 1.5 slit .5
Cemas: 1 1.05 -.18 0 .9 o -.4
Tenang: 1 .9 0 .32 1 o 0`);
/* rooms: wall side floor sky things name@x[,z] */
export const ROOM = rows(`
Kamar: #e8b7a0 #dca38d #c98f62 #ffe1a6 win@-1.75,2.4,#ffdf9a bed@1.9 poster@1.1,2.6,#5a5f9e poster@2.2,2.5,#e07a5f plant@-2.5 bulbs
Kamar biru: #a9c4e8 #94b2da #b98f6a #e6f2ff win@1.8,2.4,#cfeaff bed@-1.9,0,#5a7fd0 shelf@-1.7,2.6 plant@2.5 clock@-.9,3.3
Kantor: #b9cfe0 #a5bdd2 #8fa0b0 #dff0ff city@-1.8,2.4 cabinet@2.4 board@1.75,2.7 plant@-2.5
Kantor malam: #3f4a66 #36405a #2f3646 #8fa8ff night@-1.7,2.4 cabinet@2.4 tv@1.7,2.6 floorlamp@-2.6
Ruang rapat: #dcd3c4 #cfc4b2 #9a8a78 #fff4e0 tv@-1.7,2.5 board@1.8,2.6 plant@2.5 plant@-2.6
Perpustakaan: #6f4f4a #5f423f #8a5a3c #f7c98a books@-2 books@0 books@2 floorlamp@-2.2
Kafe: #8fb3a0 #7da391 #b98457 #fff0d0 win@-1.8,2.2,#ffe9b8 counter@1.9 menu@1.9,2.8 pendant@-2.2 pendant@-1 plant@-2.5
Toko roti: #f2dcc0 #e6cba8 #c98f62 #fff4da counter@-1.9 menu@-1.8,2.8 win@1.8,2.3,#fff0c0 pendant@1.2 pendant@2.3
Ruang game: #4a3f78 #3f3568 #2f2b4f #7fe0f0 tv@1.8,2.4 neon@.35,#f28cb8 neon@3.75,#5ce0e8 arcade@-2.35 poster@-1.1,2.8,#5ce0e8 sofa@1.8
Studio siar: #33304a #2b2840 #24223a #d0a0ff foam@-1.8 foam@1.8 neon@3.6,#c08cff floorlamp@2.6 poster@0,3.3,#f28cb8
Studio musik: #8a5f7a #7a526c #5f4356 #ffd0e0 foam@-1.8 guitar@1.4 guitar@2.2 sofa@-1.8 bulbs
Rumah kaca: #cfe8d0 #bfdcc2 #a8b88a #e8ffe8 win@-2,2.3,#d8f4ff win@0,2.3,#d8f4ff win@2,2.3,#d8f4ff plant@-2.4 plant@-1.4 plant@1.4 plant@2.4 vines
Balkon kota: #cdb8d8 #b9a3c8 #9a8aa8 #ffd8c0 city@-1.7,2.4 city@1.7,2.4 plant@-2.5 plant@2.5 bulbs
Pantai: #bfe6f0 #a9d8e6 #f0d9a8 #e0f8ff sea@-1.7,2.4 sea@1.7,2.4 plant@-2.6 plant@2.6
Gunung: #c8d6c0 #b4c6ac #9a8a6a #e8f6ff mount@-1.7,2.4 mount@1.7,2.4 books@2.6 plant@-2.6
Kabin kayu: #a8703f #96622f #7a4f30 #ffd08a fire@1.8 snow@-1.8,2.4 shelf@1.8,3 sofa@-1.9
Musim salju: #cfdcec #bccde2 #a0aec2 #f4faff snow@-1.8,2.4 snow@1.8,2.4 tree@-2.4 bulbs
Sakura: #f6d3de #eac0d0 #c9a08a #fff0f6 sakura@-1.8,2.4 sakura@1.8,2.4 lantern@-1 lantern@1
Dojo: #e3d0a8 #d6c090 #b08a5a #fff4d8 paper@-2 paper@0 paper@2 lantern@-2.4 lantern@2.4
Kuil: #b8483f #a33d36 #6f4a3a #ffd8a0 paper@-1.8 paper@1.8 lantern@-2.4 lantern@-1 lantern@1 lantern@2.4
Kastil: #8a8a98 #7a7a8a #5f5f6c #ffe0b0 banner@-1.8 banner@1.8 night@0,2.8 fire@2.2
Menara sihir: #4f3f78 #44366a #382c58 #d8c0ff stars@-1.8,2.5 books@2 plant@-2.5 bulbs
Luar angkasa: #2a3350 #232b46 #1c2338 #a0c8ff stars@-1.7,2.4 stars@1.7,2.4 panel@-2.3 panel@2.3 neon@3.8,#5ce0e8
Lab: #dfe8ec #cddae0 #aebcc4 #f0ffff panel@-2.2 shelf@1.8,2.8 counter@1.9 clock@-1,3.2 board@-1.6,2.6
Server: #2f3a4a #28323f #20282f #9fe8d0 rack@-2.4 rack@-1.4 rack@1.4 rack@2.4 neon@3.8,#4fe0a8
Kelas: #d8c79a #cab888 #a88458 #fff8dc menu@-1.6,2.5 clock@0,3.4 win@1.9,2.4,#d8f4ff shelf@1.9,1
Galeri: #f2eee6 #e4dfd4 #b9a68a #ffffff poster@-2.2,2.5,#c8553d poster@-1,2.6,#2f7f8f poster@1,2.6,#e0a030 poster@2.2,2.5,#5a5f9e plant@2.6
Akuarium: #2f6f8a #27607a #1f4f66 #a0f0ff tank@-1.8 tank@1.8 neon@3.8,#7ff0ff plant@2.6
Ruang tamu: #e0cdb8 #d2bca4 #a8784f #fff0dc sofa@-1.9 poster@-1.8,2.6,#4f8f7a win@1.8,2.4,#ffe9c0 floorlamp@2.5 plant@-2.7
Dapur: #cfe0d0 #bfd2c0 #b98f6a #f8fff0 counter@1.9 counter@-1.9 shelf@1.8,2.6 win@-1.8,2.5,#dff6ff pendant@0`);
export const EARS = [
  'tidak ada',
  'kucing',
  'rubah',
  'serigala',
  'kelinci',
  'anjing',
  'tikus',
  'beruang',
  'iblis',
  'oni',
  'naga',
  'domba',
  'elf',
  'unicorn',
  'axolotl',
];
export const HEAD = [
  'tidak ada',
  'pita',
  'bando',
  'bunga',
  'mahkota',
  'halo',
  'headphone',
  'goggles',
  'baret',
  'kupluk',
  'topi',
  'topi koki',
  'topi penyihir',
  'topi bajak laut',
  'topi perawat',
];
export const FACE = [
  'tidak ada',
  'kacamata bulat',
  'kacamata kotak',
  'kacamata hitam',
  'monokel',
  'masker',
  'penutup mata',
  'plester',
  'bintik',
  'visor',
  'kumis',
  'janggut',
];
export const BACK = ['tidak ada', 'sayap malaikat', 'sayap kelelawar', 'sayap peri', 'pedang', 'jubah', 'ransel'];
export const SHAPE = ['bulat', 'lonjong', 'tajam', 'kotak', 'hati'];
export const SKIN = {
  Terang: '#ffe0cc',
  Persik: '#fbd3b4',
  Madu: '#f0bd92',
  Sawo: '#d49a6c',
  Cokelat: '#a8714c',
  Gelap: '#7a4f38',
};
/* hair tip main accent eye */
export const PAL = {
  Teh: ['#8a4a34', '#f0dcb8', '#35536b', '#e9c27a', '#e0a030'],
  Laut: ['#2f7f8f', '#9fe0d8', '#e9dfe9', '#e07a94', '#3fa0c8'],
  Sakura: ['#f2a7bd', '#c96b93', '#4f5f9e', '#f7d6e4', '#d8507f'],
  Senja: ['#7c2f5c', '#f08a5d', '#3b2a4f', '#f2a13a', '#f0a53c'],
  Hutan: ['#6f9f4f', '#d9e59a', '#3f6a56', '#f0e2b0', '#5fb36a'],
  Malam: ['#2b3350', '#6d8fd6', '#2c2f45', '#d8433f', '#6aa8e0'],
  Arang: ['#2a2730', '#5a5060', '#8f3f4a', '#f0dcc0', '#8a5a3c'],
  Pirang: ['#e6bd62', '#fbe6b0', '#4f7fb8', '#fff0d0', '#4f8fd0'],
  Perak: ['#cfd3de', '#8fa3c9', '#4a4f78', '#b0d0f0', '#7f8fd0'],
  Merah: ['#b8403a', '#f0906a', '#2f3a4c', '#f2d08a', '#c8324f'],
  Anggur: ['#5f3f8f', '#b9a0e6', '#e6c34a', '#5a3f8f', '#a064d0'],
  Mint: ['#8fd0b8', '#4f8fa0', '#f2b0a0', '#fff0e0', '#4fae9c'],
};
export const SMALLD = ['mug', 'bebek', 'rubik', 'kue', 'catatan', 'kaktus', 'donat', 'boba', 'dadu', 'lilin', 'dino'];

const deskItems = [...DESK.keys()];

export const PRESETS = {
  base: ['cewek', 'cowok'],
  shape: SHAPE,
  skin: Object.keys(SKIN),
  hair: Object.keys(HAIR),
  eyes: Object.keys(EYES),
  outfit: Object.keys(OUTFIT),
  pal: Object.keys(PAL),
  ears: EARS,
  head: HEAD,
  face: FACE,
  back: BACK,
  room: Object.keys(ROOM),
  d1: deskItems,
  d2: deskItems,
  d3: SMALLD,
};

export function randomRecipe(base, random = Math.random) {
  const pick = (choices) => choices[Math.floor(random() * choices.length)];
  const recipe = Object.fromEntries(Object.entries(PRESETS).map(([key, choices]) => [key, pick(choices)]));
  recipe.base = base ?? recipe.base;
  const excluded = recipe.base === 'cowok' ? 'f' : 'm';
  recipe.hair = pick(PRESETS.hair.filter((name) => HAIR[name][3] !== excluded));
  for (const [key, chance] of [
    ['ears', 0.5],
    ['head', 0.55],
    ['face', 0.6],
    ['back', 0.8],
  ]) {
    if (random() < chance) recipe[key] = PRESETS[key][0];
  }
  if (excluded === 'm' && ['kumis', 'janggut'].includes(recipe.face)) {
    recipe.face = pick(FACE.filter((name) => name !== 'kumis' && name !== 'janggut'));
  }
  recipe.d1 = pick(PRESETS.d1.filter((name) => name !== recipe.d3));
  recipe.d2 = pick(PRESETS.d2.filter((name) => name !== recipe.d1 && name !== recipe.d3));
  return recipe;
}

export function recipeForId(id) {
  let seed = 2166136261;
  for (const char of id) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  return randomRecipe(undefined, () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507);
    seed ^= seed >>> 13;
    return (seed >>> 0) / 2 ** 32;
  });
}
