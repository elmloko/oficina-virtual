// Retratos pixel-art del líder de cada mapa (orquestación sincronizada). Mismo lienzo de 16x22 que los demás sprites.
import { ARCHETYPES, buildSprite } from './sprites.js';

const POSE = { leg: 0, arm: 'down', bob: 0, blink: false, slump: false, dome: 0, saber: false };

/** Líderes que se parecen a un arquetipo existente: [arquetipo, paleta, pose]. */
const COSTUMES = {
  clasico: ['officer', { U: '#b8a078', shade: '#8a7450', cap: '#6a5636', badge: '#e0553a' }],
  imperio: ['sith', { cape: '#0c0c10', armor: '#101014', eye: '#2a2a34' }, { saber: true }],
  hoth: ['officer', { U: '#d8dce4', shade: '#a8aebc', cap: '#4a5262', badge: '#4aa3ff' }],
  mandaloriano: ['mandalorian', { armor: '#c4ccd8', shade: '#8a94a4', cape: '#4a3a2a' }],
  sith: ['hooded', { cloak: '#141418', cloakShade: '#060608', eyes: '#ffd84a', belt: '#5a0e12' }, { saber: false }],
  rogue: ['officer', { U: '#4a4e40', shade: '#34372c', cap: '#5a3a26', badge: '#c9a96a', pants: '#2a2620' }],
};

const eyes = (r, y, a, b, col = '#14141a') => { r(a, y, 1, 1, col); r(b, y, 1, 1, col); };

/** Líderes con silueta propia. */
const CUSTOM = {
  jedi(r) { // Yoda: pequeño, verde y de orejas largas
    const g = '#8fb35a', gs = '#6a8a40', robe = '#8a6a45', rs = '#5f4528';
    r(0, 7, 3, 2, gs); r(11, 7, 3, 2, gs); // orejas
    r(3, 5, 8, 6, g); r(4, 4, 6, 1, g); r(5, 4, 4, 1, '#d8d8c8'); eyes(r, 7, 5, 8); r(5, 9, 4, 1, gs);
    r(3, 11, 8, 8, robe); r(6, 11, 2, 7, '#e9e2d0'); r(3, 14, 8, 1, rs); r(2, 12, 1, 5, rs); r(11, 12, 1, 5, rs);
    r(12, 10, 1, 9, '#6a4a2a'); // bastón
    r(4, 19, 2, 1, gs); r(8, 19, 2, 1, gs);
  },
  rebelion(r) { // Leia: vestido blanco y dos moños
    const hair = '#4a2a18', skin = '#f1c9a5', white = '#eef0f6', ws = '#c2c6d4';
    r(4, 1, 6, 2, hair); r(1, 2, 3, 4, hair); r(10, 2, 3, 4, hair); // moños
    r(4, 3, 6, 4, skin); eyes(r, 4, 5, 8); r(6, 6, 2, 1, '#c0605a');
    r(3, 7, 8, 7, white); r(2, 7, 1, 6, ws); r(11, 7, 1, 6, ws); r(3, 12, 8, 1, '#c9a96a');
    r(3, 14, 8, 4, white); r(2, 17, 10, 3, white); r(5, 14, 1, 6, ws); r(8, 14, 1, 6, ws);
  },
  tatooine(r) { // Jabba: babosa enorme de ojos naranjas
    const b = '#9a9a4a', s = '#6e6a30', belly = '#c2b46a';
    r(3, 3, 8, 3, b); r(2, 6, 10, 5, b); eyes(r, 6, 4, 9, '#ff8a1a'); r(3, 5, 3, 1, s); r(8, 5, 3, 1, s);
    r(3, 9, 8, 1, '#4a2a1a'); r(2, 11, 10, 3, belly); r(1, 14, 12, 4, b); r(3, 14, 8, 3, belly);
    r(0, 18, 14, 2, s); r(12, 16, 2, 2, s); r(2, 12, 2, 2, s); r(10, 12, 2, 2, s); // bracitos y cola
  },
};

const cache = new Map();

/** Lienzo de 16x22 con el personaje líder del mapa `id` (si no existe, el de Clásico). */
export function getLeaderSprite(id) {
  const key = CUSTOM[id] || COSTUMES[id] ? id : 'clasico';
  let c = cache.get(key);
  if (!c) {
    if (CUSTOM[key]) c = buildSprite(CUSTOM[key]);
    else {
      const [name, pal, pose] = COSTUMES[key];
      c = buildSprite((r) => ARCHETYPES[name](r, { h: 7, pal }, { ...POSE, ...pose }), [74, 80, 98]);
    }
    cache.set(key, c);
  }
  return c;
}
