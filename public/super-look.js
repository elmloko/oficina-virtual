// Apariencia de los super agentes: traje (arquetipo) y color elegidos; sin elección, se visten como su departamento.
import { ARCHETYPES, buildSprite, getSprite } from './sprites.js';
import { deptOf } from './office-layout.js';

export const COSTUME_NAMES = {
  officer: 'Oficial', pilot: 'Piloto', trooper: 'Soldado', astromech: 'Droide', protocol: 'Protocolo', sage: 'Sabio',
  scout: 'Explorador', hooded: 'Encapuchado', sith: 'Señor oscuro', mandalorian: 'Cazador', tallDroid: 'Droide alto',
};
export const COLORS = ['#e0553a', '#ff9a3c', '#e8c84a', '#4ab868', '#3ac8c0', '#4a8ae8', '#8a68e0', '#d85aa8', '#c8ccd8', '#4a4e5c'];

const shade = (hex) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.65).toString(16).padStart(2, '0')).join('')}`;
/** Cada arquetipo llama distinto a su color principal: aquí se rellenan todos. */
const palette = (c) => (c ? { U: c, shade: shade(c), suit: c, suitShade: shade(c), armor: c, body: c, robe: c, robeShade: shade(c), cloak: c, cloakShade: shade(c), gold: [c, shade(c)], cape: c, acc: c } : {});

const STILL = { leg: 0, arm: 'down', bob: 0, blink: false, slump: false, dome: 0, saber: false };
const cache = new Map();

export function getSuperSprite({ name = '', costume = '', color = '' }, pose = STILL, skin = null) {
  if (!ARCHETYPES[costume] && !color) return getSprite(deptOf(name), name, pose, skin);
  const kind = ARCHETYPES[costume] ? costume : 'officer';
  const key = [kind, color, pose.arm, pose.bob, pose.blink].join('|');
  let c = cache.get(key);
  if (!c) {
    c = buildSprite((r) => ARCHETYPES[kind](r, { h: 7, pal: palette(color) }, pose), [74, 80, 98]);
    cache.set(key, c);
  }
  return c;
}
