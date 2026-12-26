// Tripulación de las reuniones: doce personajes originales en pixel-art y la sala de la nave donde se sientan.
// Cada voz recibe uno; quien ya tiene nombre conserva el suyo en todas las reuniones.
const SIZE = 20;
const E = '#12131c'; // ojos y bocas

const eyes = (r, p, y, xs, col = E, w = 1) => { for (const x of xs) r(x, p.blink ? y + 1 : y, w, p.blink ? 1 : 2, col); };
const mouth = (r, p, x, y, w, col = E) => r(x, y, w, p.talk ? 2 : 1, col);
const body = (r, col, dark, trim) => { r(4, 15, 12, 1, col); r(2, 16, 16, 4, col); r(2, 17, 1, 3, dark); r(17, 17, 1, 3, dark); r(8, 15, 4, 5, dark); r(9, 15, 2, 5, trim); };

export const CREW = [
  { id: 'brisa', name: 'Capitana Brisa', role: 'Manda la nave', draw(r, p) {
    body(r, '#e0604a', '#a03c30', '#ffe2a0'); r(8, 13, 4, 2, '#7a4a30');
    r(5, 4, 10, 9, '#9c6240'); r(4, 1, 11, 4, '#f2f0f8'); r(3, 3, 3, 6, '#f2f0f8'); r(14, 2, 2, 4, '#cfcbe0'); r(4, 9, 1, 2, '#ffd060'); r(15, 9, 1, 2, '#ffd060');
    eyes(r, p, 7, [7, 12]); mouth(r, p, 8, 11, 4, '#5c2a22');
  } },
  { id: 'musgo', name: 'Doctora Musgo', role: 'Cultiva ideas', draw(r, p) {
    body(r, '#e8ecf0', '#b0bac8', '#58b878'); r(6, 7, 8, 8, '#f0dcc0');
    r(6, 0, 8, 2, '#b8448a'); r(3, 2, 14, 2, '#b8448a'); r(1, 4, 18, 3, '#b8448a'); r(2, 7, 16, 1, '#7c2c60'); r(5, 3, 3, 2, '#ffd8ec'); r(12, 1, 2, 2, '#ffd8ec'); r(14, 5, 2, 1, '#ffd8ec');
    eyes(r, p, 9, [8, 11]); mouth(r, p, 9, 12, 2); r(6, 11, 1, 1, '#f0a0a0'); r(13, 11, 1, 1, '#f0a0a0');
  } },
  { id: 'marea', name: 'Marea', role: 'Navegante de tres ojos', draw(r, p) {
    body(r, '#2c4c94', '#1c3064', '#8cf0e0'); r(8, 13, 4, 2, '#28a0a0');
    r(5, 3, 10, 10, '#48ccc4'); r(9, 0, 2, 3, '#f0788c'); r(8, 1, 4, 1, '#f0788c'); r(2, 5, 3, 5, '#f0788c'); r(15, 5, 3, 5, '#f0788c'); r(3, 6, 2, 3, '#c04c68'); r(15, 6, 2, 3, '#c04c68');
    eyes(r, p, 7, [6, 12], '#12304a', 2); eyes(r, p, 4, [9], '#12304a', 2); mouth(r, p, 8, 11, 4, '#12304a');
  } },
  { id: 'chispa', name: 'Chispa', role: 'Zorra mecánica', draw(r, p) {
    body(r, '#5a7a3c', '#3c5428', '#e8c060'); r(8, 13, 4, 2, '#fff0dc');
    r(3, 1, 3, 5, '#e88838'); r(14, 1, 3, 5, '#e88838'); r(4, 3, 1, 2, '#4a2418'); r(15, 3, 1, 2, '#4a2418'); r(4, 5, 12, 7, '#e88838'); r(4, 10, 4, 2, '#fff0dc'); r(12, 10, 4, 2, '#fff0dc'); r(7, 10, 6, 4, '#fff0dc');
    r(5, 4, 10, 2, '#4a5468'); r(6, 4, 3, 2, '#8ce8ff'); r(11, 4, 3, 2, '#8ce8ff');
    eyes(r, p, 7, [6, 13]); r(9, 10, 2, 1, E); mouth(r, p, 9, 12, 2);
  } },
  { id: 'cobalto', name: 'Cobalto', role: 'Paseante espacial', draw(r, p) {
    body(r, '#3c68d8', '#2444a0', '#ffffff'); r(2, 16, 2, 1, '#ffb040'); r(16, 16, 2, 1, '#ffb040');
    r(5, 1, 10, 14, '#dce8ff'); r(3, 3, 14, 10, '#dce8ff'); r(5, 3, 10, 10, '#223054'); r(6, 5, 8, 8, '#e8b48c'); r(6, 4, 8, 2, '#382018'); r(13, 3, 1, 3, '#8cb4ff'); r(12, 3, 2, 1, '#8cb4ff');
    eyes(r, p, 7, [8, 11]); mouth(r, p, 8, 11, 4, '#8a4038');
  } },
  { id: 'prisma', name: 'Prisma', role: 'Ser de cristal', draw(r, p) {
    r(4, 16, 12, 4, '#4c3494'); r(2, 18, 16, 2, '#4c3494'); r(8, 14, 4, 6, '#8c6cf0');
    r(9, 0, 2, 2, '#e0ccff'); r(7, 2, 6, 2, '#b898ff'); r(5, 4, 10, 6, '#9878f0'); r(6, 10, 8, 2, '#7c58d8'); r(8, 12, 4, 2, '#6844c0'); r(5, 4, 3, 5, '#cdb4ff'); r(13, 5, 2, 5, '#6844c0'); r(1, 11, 2, 4, '#e0ccff'); r(17, 11, 2, 4, '#e0ccff');
    eyes(r, p, 6, [7, 12], '#ffffff'); mouth(r, p, 9, 10, 2, '#ffffff');
  } },
  { id: 'crater', name: 'Don Cráter', role: 'Roca con paciencia', draw(r, p) {
    r(1, 14, 18, 6, '#6c6470'); r(3, 16, 3, 2, '#4c4654'); r(13, 17, 3, 2, '#4c4654'); r(9, 15, 1, 3, '#ff9838'); r(10, 17, 1, 3, '#ff9838');
    r(3, 2, 14, 12, '#8c8490'); r(5, 1, 8, 1, '#8c8490'); r(3, 2, 4, 2, '#aca4b0'); r(13, 3, 3, 2, '#5c5664'); r(3, 11, 2, 3, '#5c5664'); r(8, 2, 1, 3, '#ff9838'); r(9, 4, 1, 1, '#ff9838');
    r(5, 5, 4, 1, '#5c5664'); r(11, 5, 4, 1, '#5c5664'); eyes(r, p, 7, [6, 12], '#ffd060', 2); mouth(r, p, 7, 11, 6, '#38323c');
  } },
  { id: 'cometa', name: 'Lía Cometa', role: 'Comunicaciones', draw(r, p) {
    body(r, '#f0c040', '#b88820', '#ffffff'); r(8, 13, 4, 2, '#e0a080');
    r(3, 2, 14, 12, '#f068a8'); r(5, 1, 9, 2, '#f068a8'); r(16, 0, 3, 5, '#ff98c8'); r(5, 5, 10, 8, '#ffd0b0'); r(5, 4, 6, 2, '#f068a8'); r(3, 7, 2, 4, '#38405c'); r(4, 11, 3, 1, '#38405c');
    eyes(r, p, 7, [7, 12]); mouth(r, p, 8, 11, 4, '#c04860');
  } },
  { id: 'zumbo', name: 'Zumbo', role: 'Explorador alado', draw(r, p) {
    r(0, 13, 5, 6, '#c8f0ff'); r(15, 13, 5, 6, '#c8f0ff'); r(4, 15, 12, 5, '#f0c838'); r(4, 17, 12, 1, '#38281c'); r(4, 19, 12, 1, '#38281c');
    r(5, 0, 1, 4, '#38281c'); r(14, 0, 1, 4, '#38281c'); r(4, 0, 2, 1, '#f0c838'); r(14, 0, 2, 1, '#f0c838'); r(4, 4, 12, 10, '#f0c838'); r(6, 3, 8, 1, '#f0c838');
    r(3, 6, 5, p.blink ? 2 : 5, '#583070'); r(12, 6, 5, p.blink ? 2 : 5, '#583070'); if (!p.blink) { r(4, 7, 2, 2, '#e0a8ff'); r(13, 7, 2, 2, '#e0a8ff'); } mouth(r, p, 8, 12, 4, '#38281c');
  } },
  { id: 'farol', name: 'Farol', role: 'Ilumina las dudas', draw(r, p) {
    body(r, '#3c3058', '#281e40', '#e0b050'); r(7, 13, 6, 2, '#a07828');
    r(9, 0, 2, 1, '#e0b050'); r(6, 1, 8, 1, '#a07828'); r(4, 2, 12, 2, '#e0b050'); r(4, 4, 12, 9, '#fff0b0'); r(6, 5, 8, 8, '#ffc850'); r(4, 4, 1, 9, '#a07828'); r(15, 4, 1, 9, '#a07828'); r(4, 12, 12, 1, '#a07828');
    eyes(r, p, 6, [7, 12], '#7c3414'); mouth(r, p, 8, 9, 4, '#7c3414');
  } },
  { id: 'orbita', name: 'Abuelo Órbita', role: 'Lo recuerda todo', draw(r, p) {
    body(r, '#388070', '#245448', '#f0d890');
    r(5, 1, 10, 4, '#5868b0'); r(7, 0, 6, 1, '#5868b0'); r(7, 2, 3, 1, '#8c9ce0'); r(1, 5, 18, 1, '#f0d890'); r(5, 6, 10, 5, '#f0c0a0'); r(4, 9, 12, 6, '#e8e8f0'); r(6, 15, 8, 2, '#e8e8f0'); r(8, 17, 4, 1, '#c8c8d8'); r(8, 9, 4, 1, '#f0a890');
    eyes(r, p, 7, [7, 12]); mouth(r, p, 8, 11, 4, '#8a4038');
  } },
  // va el último: también es quien responde en el chat, así que solo se reparte si no quedan otros
  { id: 'tuerca', name: 'Tuerca', role: 'Robot de notas', draw(r, p) {
    r(4, 15, 12, 5, '#c8662a'); r(6, 16, 8, 3, '#7c3a18'); r(7, 17, 2, 1, '#6ef0c0'); r(11, 17, 2, 1, '#ffd060'); r(8, 13, 4, 2, '#6a7080');
    r(3, 4, 14, 9, '#f08a3c'); r(4, 5, 12, 7, '#18242e'); r(1, 7, 2, 3, '#9aa2b4'); r(17, 7, 2, 3, '#9aa2b4'); r(13, 1, 1, 3, '#9aa2b4'); r(12, 0, 3, 1, '#ff5a6a');
    eyes(r, p, 7, [6, 12], '#6ef0c0', 2); mouth(r, p, 8, 10, 4, '#6ef0c0');
  } },
];
export const crewById = (id) => CREW.find((c) => c.id === id) ?? CREW[0];

const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);
/** Clave con la que se guarda la elección: el nombre (vale en todas las reuniones) o, sin él, esta voz de esta reunión. */
export const crewKey = (m, n) => (m.names?.[n] ? `n:${m.names[n].trim().toLowerCase()}` : `m:${m.id}:${n}`);
/** Personaje de cada voz: primero lo elegido, luego quien tiene nombre y al final el resto; no se repiten mientras alcancen. */
export function castCrew(m, speakers, chosen = {}) {
  const out = {}; const used = new Set();
  const take = (n, id) => { out[n] = id; used.add(id); };
  for (const n of speakers) { const id = chosen[crewKey(m, n)]; if (CREW.some((c) => c.id === id)) take(n, id); }
  const rest = speakers.filter((n) => !out[n]);
  for (const n of [...rest.filter((x) => m.names?.[x]), ...rest.filter((x) => !m.names?.[x])]) {
    const from = m.names?.[n] ? hash(crewKey(m, n)) : n - 1;
    let i = 0; while (i < CREW.length - 1 && used.has(CREW[(from + i) % CREW.length].id)) i++;
    take(n, CREW[(from + i) % CREW.length].id);
  }
  return out;
}

// ---------- dibujo ----------
const sprites = new Map(); const urls = new Map();
function sprite(id, pose = {}) {
  const key = `${id}|${!!pose.blink}|${!!pose.talk}`;
  if (sprites.has(key)) return sprites.get(key);
  const c = document.createElement('canvas'); c.width = c.height = SIZE + 2;
  const ctx = c.getContext('2d');
  const paint = (dx, dy, only) => crewById(id).draw((x, y, w, h, col) => { ctx.fillStyle = only ?? col; ctx.fillRect(x + 1 + dx, y + 1 + dy, w, h); }, pose);
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) paint(dx, dy, '#080a12'); // contorno
  paint(0, 0);
  sprites.set(key, c);
  return c;
}
/** Retrato como imagen: se repite en cada intervención, así que se dibuja una sola vez. */
export function crewUrl(id) {
  if (!urls.has(id)) urls.set(id, sprite(id).toDataURL());
  return urls.get(id);
}

const rnd = (i, k) => { const v = Math.sin(i * 78.233 + k * 37.719) * 43758.5453; return v - Math.floor(v); };
/**
 * Sala de la nave: ventanal con un planeta anillado, mesa con holograma y la tripulación sentada.
 * `state()` devuelve { crew: [{ id, color, talk }], active }, con `color` como nombre de variable CSS sin los guiones; `active` agita el holograma.
 */
export function createScene(canvas, state, scale = 3) {
  const ctx = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const px = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  function draw() {
    if (!canvas.clientWidth || document.hidden) return;
    const W = Math.ceil(canvas.clientWidth / scale); const H = Math.ceil(canvas.clientHeight / scale);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const css = getComputedStyle(document.documentElement); const v = (n) => css.getPropertyValue(`--${n}`).trim();
    const t = still.matches ? 0 : performance.now() / 1000;
    const { crew: seated, active } = state();
    const crew = seated.map((c) => ({ ...c, color: v(c.color) })); // el lienzo no entiende var(--…)
    const top = 4; const sill = H - 24; const mid = Math.round(W / 2);
    px(0, 0, W, H, v('panel'));
    // espacio
    ctx.save(); ctx.beginPath(); ctx.rect(4, top, W - 8, sill - top); ctx.clip();
    px(0, 0, W, H, '#070a18');
    for (let i = 0; i < 7; i++) { ctx.globalAlpha = 0.09; px(W * 0.08 + i * 9, sill - 8 - i * 5, W * 0.34, 7, i % 2 ? v('violet') : v('blue')); }
    ctx.globalAlpha = 1;
    for (let i = 0; i < W / 4; i++) { const far = rnd(i, 3) < 0.7; ctx.globalAlpha = 0.45 + 0.5 * Math.abs(Math.sin(t * 0.8 + i)); px(((rnd(i, 1) * W - t * (far ? 0.7 : 2)) % W + W) % W, rnd(i, 2) * sill, 1, 1, far ? '#9fb0e0' : '#ffffff'); }
    ctx.globalAlpha = 1;
    const R = Math.min(17, sill * 0.3); const cx = W * 0.8; const cy = top + sill * 0.36;
    const ring = (front) => { for (let a = 0; a < 90; a++) { const g = (a / 90) * Math.PI * 2; if (Math.sin(g) > 0 === front) for (const k of [1.55, 1.75]) px(cx + Math.cos(g) * R * k, cy + Math.sin(g) * R * 0.38 * k - Math.cos(g) * 4, 1, 1, v('gold')); } };
    ring(false);
    for (let y = -R; y <= R; y++) { const w = Math.sqrt(R * R - y * y); px(cx - w, cy + y, w * 2, 1, Math.floor((y + R) / 5) % 2 ? '#d87858' : '#e89a6c'); px(cx + w * 0.35, cy + y, w * 0.65, 1, '#8c4458'); }
    ring(true);
    ctx.restore();
    // marco
    for (let x = 4; x < W; x += Math.max(48, Math.round((W - 8) / Math.max(1, Math.round(W / 80))))) px(x - 1, top, 2, sill - top, v('line'));
    px(0, sill, W, 2, v('line')); px(0, sill + 2, W, H, v('panel-2'));
    // tripulación
    const table = H - 13; const n = crew.length; const gap = Math.min(30, (W - 30) / Math.max(1, n));
    crew.forEach((c, i) => {
      const x = Math.round(mid + (i - (n - 1) / 2) * gap - 11);
      const hop = c.talk && Math.sin(t * 9) > 0 ? 1 : 0;
      const img = sprite(c.id, { blink: t > 0 && (t + i * 1.7) % 4.3 < 0.16, talk: c.talk && Math.sin(t * 13) > 0 });
      ctx.drawImage(img, x, table - 20 - hop);
      if (c.talk) { px(x + 8, table - 27 - hop, 7, 4, c.color); px(x + 10, table - 23 - hop, 2, 1, c.color); for (let d = 0; d < 3; d++) px(x + 9 + d * 2, table - 25 - hop, 1, 1, '#0b0f1a'); }
    });
    // mesa y holograma
    const tw = Math.min(W - 12, Math.max(70, n * gap + 24)); const tx = mid - tw / 2;
    px(tx + 3, table, tw - 6, 1, v('muted')); px(tx, table + 1, tw, 5, v('line')); px(tx + 4, table + 6, tw - 8, 7, v('bg'));
    crew.forEach((c, i) => px(mid + (i - (n - 1) / 2) * gap - 5, table + 3, 10, 1, c.color));
    ctx.globalAlpha = 0.85;
    for (let i = 0; i < 9; i++) { const h = 1 + Math.abs(Math.sin(t * (active ? 7 : 1.2) + i * 0.9)) * (active ? 5 : 2); px(mid - 9 + i * 2, table + 11 - h, 1, h, v('blue')); }
    ctx.globalAlpha = 1;
  }
  setInterval(() => { if (!still.matches) draw(); }, 110);
  new ResizeObserver(draw).observe(canvas);
  return { draw };
}
