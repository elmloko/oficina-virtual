import { drawSkinPreview } from './office.js';
import { AUTO, SKIN_LIST, resolveSkin, skinById } from './skins.js';

const $ = (selector) => document.querySelector(selector);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const SKIN_KEY = 'oficina.skin';
const UI_VARS = { bg: '--bg', panel: '--panel', panel2: '--panel-2', line: '--line', text: '--text', muted: '--muted', gold: '--gold', blue: '--blue', red: '--red', green: '--green', violet: '--violet', star1: '--star1', star2: '--star2' };
const skinStore = {
  get() { try { return localStorage.getItem(SKIN_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(SKIN_KEY, v); } catch { /* sin almacenamiento: el skin vale solo esta sesión */ } },
};
let skinChoice = new URLSearchParams(location.search).get('skin') || skinStore.get() || 'clasico';
if (skinChoice !== AUTO.id && !skinById(skinChoice)) skinChoice = 'clasico';

/** Colores del skin activo. */
export function paintUi(ui) { for (const [k, v] of Object.entries(UI_VARS)) document.documentElement.style.setProperty(v, ui[k]); }

export function setupSkins(onChange) {
  function applySkin(announce = false) {
    const sk = resolveSkin(skinChoice);
    const root = document.documentElement;
    root.dataset.skin = sk.id;
    $('#skin-fab-label').textContent = skinChoice === AUTO.id ? 'Auto · ' + sk.name : sk.name;
    for (const card of panel.children) {
      const active = card.dataset.skin === skinChoice;
      card.setAttribute('aria-checked', String(active));
      card.tabIndex = active ? 0 : -1;
    }
    onChange(sk, skinChoice, announce); // quien escucha pinta la interfaz (paintUi): depende también del modo de la oficina
  }
  const panel = $('#skin-panel'); const fab = $('#skin-fab');
  const entries = [...SKIN_LIST, AUTO];
  for (const e of entries) {
    const canvas = el('canvas');
    if (e.id === AUTO.id) drawSkinPreview(canvas, skinById(AUTO.day), skinById(AUTO.night)); else drawSkinPreview(canvas, e);
    const card = el('button', { type: 'button', className: 'skin-card' }, canvas, el('span', { className: 'sk-name', textContent: e.name }), el('span', { className: 'sk-tag', textContent: e.tagline }));
    const colors = el('span', { className: 'sk-colors' });
    const { ui } = resolveSkin(e.id);
    for (const color of [ui.gold, ui.blue, ui.green, ui.violet]) {
      const swatch = el('i');
      swatch.style.backgroundColor = color;
      colors.append(swatch);
    }
    card.append(colors);
    card.dataset.skin = e.id;
    card.setAttribute('role', 'radio');
    card.onclick = () => { skinChoice = e.id; skinStore.set(e.id); applySkin(true); };
    panel.append(card);
  }
  const toggle = (open) => {
    panel.hidden = !open; fab.setAttribute('aria-expanded', String(open));
    if (open) panel.querySelector('[aria-checked="true"]')?.focus();
  };
  fab.onclick = () => toggle(panel.hidden);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !panel.hidden) { toggle(false); fab.focus(); } });
  document.addEventListener('click', (ev) => { if (!panel.hidden && !ev.target.closest('#skin-widget')) toggle(false); });
  panel.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const cards = [...panel.children];
    const next = cards[(cards.indexOf(event.target) + step + cards.length) % cards.length];
    next.click();
    next.focus();
  });
  addEventListener('storage', (event) => {
    if (event.key !== SKIN_KEY && event.key !== null) return;
    skinChoice = skinStore.get() || 'clasico';
    if (skinChoice !== AUTO.id && !skinById(skinChoice)) skinChoice = 'clasico';
    applySkin();
  });
  applySkin();
  setInterval(() => { if (skinChoice === AUTO.id) applySkin(); }, 60_000); // Auto cambia con la hora
}
