// Listas de agentes de Sistema → Agentes y del constructor de super agentes: filtrar y agrupar por modo y sala (sin DOM).
import { SPACES, SPACE_IDS, DEFAULT_SPACE } from './spaces.js';
import { deptOf, deptsOf } from './office-layout.js';

export const SPACE_TITLES = { sistemas: `${SPACES.sistemas.icon} Sistemas`, marketing: `${SPACES.marketing.icon} Marketing` };
const spacesOf = (a) => a.spaces ?? [DEFAULT_SPACE];
const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Agentes que contienen todas las palabras (sin distinguir acentos) y cumplen el filtro: '', edit, read, super o used. */
export function filterAgents(agents, { query = '', filter = '', supers = new Set(), used = new Map(), canEdit = () => false } = {}) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const pass = {
    edit: (a) => canEdit(a.tools), read: (a) => !canEdit(a.tools),
    super: (a) => supers.has(a.name), used: (a) => used.has(a.name),
  }[filter] ?? (() => true);
  return agents.filter((a) => { const text = plain(`${a.name} ${a.description}`); return pass(a) && words.every((w) => text.includes(w)); });
}

/**
 * Agentes por modo de la oficina y, dentro, por sala. Primero el modo activo; quien trabaja en los dos sale una sola vez.
 * Con `view` (un modo) salen todos los de ese modo y nada más. No hay grupos vacíos.
 */
export function groupBySpace(agents, { active, view = '' }) {
  const placed = new Set();
  return (view ? [view] : [active, ...SPACE_IDS.filter((s) => s !== active)]).map((space) => {
    const own = agents.filter((a) => !placed.has(a.name) && spacesOf(a).includes(space));
    for (const a of own) placed.add(a.name);
    return { space, title: SPACE_TITLES[space], total: own.length, groups: deptsOf(space).map((dept) => ({ dept, agents: own.filter((a) => deptOf(a.name, space) === dept.id) })).filter((g) => g.agents.length) };
  }).filter((s) => s.total);
}

/** Botones Todos / Sistemas / Marketing con cuántos hay en cada uno. Sin agentes de un modo, su botón no sale. */
export function spaceTabs(el, agents, view, onPick) {
  const count = (s) => agents.filter((a) => spacesOf(a).includes(s)).length;
  const tab = (id, text, n) => { const b = el('button', { type: 'button', className: 'sup-chip', textContent: `${text} (${n})`, onclick: () => onPick(id) }); b.setAttribute('aria-pressed', String(view === id)); return b; };
  return [tab('', 'Todos', agents.length), ...SPACE_IDS.filter(count).map((s) => tab(s, SPACE_TITLES[s], count(s)))];
}
