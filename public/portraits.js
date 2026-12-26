import { castCrew, crewById, crewUrl, CREW } from './meeting-crew.js';

const $ = (selector) => document.querySelector(selector);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

export function choosePortrait(name, selected, hint, save) {
  const dialog = $('#crew-pick');
  $('#crew-title').textContent = 'Star Wars · ' + name;
  $('#crew-hint').textContent = hint;
  $('#crew-grid').replaceChildren(...CREW.map(({ id, name, role }) => {
    const frame = el('span', { className: 'portrait-frame' }, el('img', { src: crewUrl(id), alt: '' }));
    const button = el('button', { type: 'button' }, frame, el('b', { textContent: name }), el('small', { textContent: role }));
    button.setAttribute('aria-pressed', String(id === selected));
    button.onclick = () => { dialog.close(); save(id); };
    return button;
  }));
  dialog.showModal();
  $('#crew-grid [aria-pressed="true"]')?.focus();
}

const prefix = 'oficina.agentPortrait.';
const cache = new Map();
function portraitId(name) {
  if (!cache.has(name)) {
    let saved;
    try { saved = localStorage.getItem(prefix + name); } catch { /* solo sesión */ }
    const fallback = castCrew({ names: { 1: name } }, [1])[1];
    cache.set(name, CREW.some(c => c.id === saved) ? saved : fallback);
  }
  return cache.get(name);
}

function paint(img) {
  const character = crewById(portraitId(img.dataset.agentPortrait));
  img.src = crewUrl(character.id);
  img.title = character.name;
}

export function agentPortrait(name) {
  const img = el('img', { className: 'agent-portrait', alt: '', draggable: false });
  img.dataset.agentPortrait = name;
  paint(img);
  return img;
}

export function initAgentPortraits(currentName) {
  const refresh = () => document.querySelectorAll('[data-agent-portrait]').forEach(paint);
  $('#a-portrait').onclick = () => {
    const name = currentName();
    if (!name) return;
    choosePortrait(name, portraitId(name), 'Este retrato se usará en la ficha, las tareas y la bandeja de este navegador.', id => {
      cache.set(name, id);
      try { localStorage.setItem(prefix + name, id); } catch { /* solo sesión */ }
      refresh();
    });
  };
  addEventListener('storage', ({ key }) => {
    if (key !== null && !key.startsWith(prefix)) return;
    if (key === null) cache.clear();
    else cache.delete(key.slice(prefix.length));
    refresh();
  });
}
