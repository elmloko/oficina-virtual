// Retratos estáticos de Reuniones en una cuadrícula de 20 × 20.
const SIZE = 20;
const ink = '#131421', steel = '#535e7a', white = '#fff9ea', silver = '#b1c5da';
const gold = '#ffcc55', brown = '#633923', sand = '#c0864d', skin = '#ffcf99';

// Refleja detalles de los cascos y las caras alrededor del eje central.
function pair(r, x, y, w, h, color) {
  r(x, y, w, h, color);
  r(SIZE - x - w, y, w, h, color);
}
function suit(r, coat, shirt) {
  r(4, 14, 12, 6, coat);
  pair(r, 2, 16, 2, 4, coat);
  r(7, 14, 6, 6, shirt);
  r(8, 13, 4, 3, '#d88d62');
  r(9, 16, 2, 1, '#d88d62');
}
function face(r, hair, light) {
  r(4, 2, 12, 10, hair); r(6, 1, 8, 2, hair);
  r(5, 5, 10, 8, skin); r(7, 13, 6, 1, skin);
  r(5, 5, 10, 1, '#eaa169'); r(6, 2, 5, 1, light);
  pair(r, 6, 7, 2, 1, hair); pair(r, 7, 8, 1, 2, ink);
  pair(r, 5, 10, 2, 1, '#ffab7e'); r(9, 12, 2, 1, brown);
}
function blade(r, color) {
  r(0, 4, 3, 13, color); r(1, 4, 1, 13, white);
  r(0, 17, 3, 3, steel); r(0, 18, 3, 1, silver);
}

export const CREW = [
  { id: 'vader', name: 'Darth Vader', role: 'Lord Sith', draw(r) {
    suit(r, ink, steel); r(7, 13, 6, 4, ink);
    r(5, 1, 10, 13, ink); r(7, 0, 6, 2, ink);
    pair(r, 3, 3, 3, 11, ink); pair(r, 2, 9, 2, 6, ink); pair(r, 1, 12, 2, 3, ink);
    r(6, 2, 3, 1, steel); r(5, 3, 1, 2, steel); r(10, 0, 1, 6, '#343e55');
    pair(r, 4, 6, 5, 1, steel); pair(r, 6, 7, 3, 2, '#692536');
    pair(r, 5, 9, 3, 1, steel); pair(r, 4, 10, 1, 4, steel);
    r(9, 8, 2, 2, silver);
    for (let i = 0; i < 4; i++) pair(r, 9 - i, 10 + i, 1, 1, steel);
    r(9, 12, 1, 2, steel); r(11, 12, 1, 2, steel); pair(r, 6, 14, 1, 1, silver);
    r(8, 17, 2, 1, '#ff464e'); r(11, 17, 1, 1, '#4ffab4'); blade(r, '#ff3547');
  } },
  { id: 'leia', name: 'Leia Organa', role: 'Princesa de Alderaan', draw(r) {
    suit(r, white, silver); face(r, '#44283a', brown);
    r(9, 4, 2, 2, skin); pair(r, 5, 5, 3, 1, '#44283a');
    pair(r, 1, 5, 4, 8, '#44283a'); pair(r, 0, 7, 2, 4, '#44283a');
    pair(r, 2, 6, 2, 1, '#92513b'); pair(r, 1, 7, 1, 3, brown);
    pair(r, 3, 8, 1, 3, brown); r(7, 15, 6, 3, white); r(9, 12, 3, 1, '#b23d52');
  } },
  { id: 'yoda', name: 'Yoda', role: 'Maestro Jedi', draw(r) {
    suit(r, '#e6c695', brown); r(7, 14, 6, 2, brown);
    const green = '#9ccc68', moss = '#558052';
    r(5, 4, 10, 9, green); r(7, 3, 6, 1, green); r(7, 13, 6, 2, moss);
    for (let i = 0; i < 5; i++) pair(r, i, 5 + i, 1, 2 + i % 2, green);
    pair(r, 2, 7, 3, 2, green); pair(r, 3, 8, 2, 1, moss);
    r(8, 5, 4, 1, moss); pair(r, 5, 7, 3, 1, moss);
    pair(r, 6, 8, 3, 2, white); pair(r, 7, 8, 2, 2, ink);
    r(9, 10, 2, 1, moss); r(8, 12, 4, 1, ink); blade(r, '#58ed74');
  } },
  { id: 'luke', name: 'Luke Skywalker', role: 'Caballero Jedi', draw(r) {
    suit(r, '#eee1bf', white); face(r, '#bc7339', gold);
    r(5, 3, 9, 2, gold); r(4, 4, 4, 2, gold); r(8, 4, 2, 3, gold);
    r(11, 5, 2, 1, gold); pair(r, 7, 9, 1, 1, '#307eb8');
    r(12, 15, 1, 2, sand); r(10, 17, 2, 1, sand); r(9, 18, 1, 2, sand);
    blade(r, '#39caff');
  } },
  { id: 'r2d2', name: 'R2-D2', role: 'Droide astromecánico', draw(r) {
    const blue = '#244ed0';
    r(4, 4, 12, 16, silver); r(6, 2, 8, 2, silver); r(8, 1, 4, 1, blue);
    r(3, 6, 14, 5, silver); r(3, 8, 14, 2, blue); pair(r, 4, 4, 2, 3, blue);
    r(7, 3, 6, 5, blue); r(8, 4, 4, 3, ink); r(8, 4, 1, 1, white);
    r(11, 8, 2, 2, '#ff483e'); r(14, 8, 2, 2, ink);
    r(4, 11, 12, 9, white); pair(r, 1, 11, 2, 9, white); pair(r, 2, 13, 1, 5, blue);
    pair(r, 5, 12, 1, 7, silver); r(7, 12, 6, 1, blue); r(7, 14, 6, 1, blue);
    r(8, 16, 4, 4, blue); r(9, 17, 2, 2, steel);
  } },
  { id: 'han', name: 'Han Solo', role: 'Contrabandista', draw(r) {
    suit(r, ink, white); face(r, brown, sand);
    r(4, 3, 4, 4, brown); r(7, 4, 5, 2, brown); r(13, 5, 3, 2, brown);
    r(5, 3, 3, 1, sand); r(11, 11, 1, 1, brown); r(4, 16, 2, 1, steel);
    r(14, 16, 2, 1, steel); r(10, 17, 1, 3, silver);
  } },
  { id: 'chewie', name: 'Chewbacca', role: 'Copiloto wookiee', draw(r) {
    r(4, 3, 12, 17, brown); r(6, 1, 8, 3, brown); pair(r, 2, 10, 2, 10, brown);
    pair(r, 5, 4, 2, 4, sand); pair(r, 7, 2, 1, 4, sand);
    pair(r, 3, 8, 2, 6, '#904c26'); pair(r, 5, 9, 1, 7, sand);
    pair(r, 6, 7, 3, 2, ink); pair(r, 7, 7, 1, 1, white);
    r(7, 9, 6, 5, sand); r(8, 9, 4, 2, ink); r(8, 12, 4, 1, ink);
    pair(r, 8, 12, 1, 1, white);
    for (let i = 0; i < 6; i++) {
      r(14 - i * 2, 14 + i, 4, 1, ink); r(15 - i * 2, 14 + i, 1, 1, silver);
    }
  } },
  { id: 'c3po', name: 'C-3PO', role: 'Droide de protocolo', draw(r) {
    suit(r, sand, gold); r(8, 14, 4, 3, brown);
    r(5, 2, 10, 11, gold); r(7, 1, 6, 1, gold); r(7, 13, 6, 1, sand);
    r(6, 3, 3, 1, white); pair(r, 3, 6, 2, 5, sand);
    pair(r, 5, 6, 5, 4, brown); pair(r, 6, 7, 3, 2, '#fffa99');
    pair(r, 7, 7, 1, 2, gold); r(8, 11, 4, 1, ink); r(7, 17, 6, 1, white);
  } },
  { id: 'obiwan', name: 'Obi-Wan Kenobi', role: 'Maestro Jedi', draw(r) {
    suit(r, brown, '#f6dda6'); face(r, silver, white);
    pair(r, 5, 9, 2, 5, silver); r(6, 11, 8, 4, silver); r(8, 15, 4, 1, white);
    r(8, 11, 4, 1, white); r(9, 12, 2, 1, brown);
    pair(r, 3, 3, 2, 12, brown); r(5, 1, 10, 2, brown); r(7, 0, 6, 1, brown);
    blade(r, '#318bff');
  } },
  { id: 'rey', name: 'Rey', role: 'Jedi de Jakku', draw(r) {
    suit(r, '#b09b80', white); face(r, brown, sand);
    r(8, 0, 4, 2, brown); pair(r, 5, 5, 1, 6, brown);
    for (let i = 0; i < 6; i++) r(12 - i, 14 + i, 3, 1, '#e8cca2');
    blade(r, '#ffc72c');
  } },
  { id: 'maul', name: 'Darth Maul', role: 'Guerrero Sith', draw(r) {
    suit(r, ink, steel); face(r, ink, ink); r(5, 4, 10, 9, '#db303d');
    pair(r, 4, 1, 2, 3, white); pair(r, 7, 0, 2, 2, white);
    r(9, 3, 2, 5, ink); pair(r, 5, 5, 2, 2, ink); pair(r, 6, 7, 3, 3, ink);
    pair(r, 7, 8, 2, 1, gold); pair(r, 5, 11, 2, 2, ink);
    r(8, 11, 4, 5, ink); r(9, 12, 2, 1, white); blade(r, '#ff3547');
  } },
  { id: 'bb8', name: 'BB-8', role: 'Droide de la Resistencia', draw(r) {
    const orange = '#ff812b';
    r(12, 0, 1, 5, steel); r(14, 2, 1, 4, silver);
    r(6, 3, 8, 8, white); r(4, 5, 12, 6, white); r(4, 9, 12, 1, orange);
    r(6, 4, 5, 5, steel); r(7, 5, 3, 3, ink); r(7, 5, 1, 1, white);
    r(12, 7, 2, 2, ink); r(5, 11, 10, 1, silver);
    r(4, 12, 12, 8, white); pair(r, 2, 14, 2, 6, orange);
    r(7, 13, 6, 7, orange); r(6, 15, 8, 4, orange); r(8, 15, 4, 4, white);
    r(9, 16, 2, 2, steel);
  } },
];

// Conserva las preferencias guardadas con los identificadores anteriores.
const legacy = new Map(Object.entries({
  brisa: 'leia', musgo: 'yoda', marea: 'luke', chispa: 'chewie',
  cobalto: 'vader', prisma: 'c3po', crater: 'maul', cometa: 'rey',
  zumbo: 'bb8', farol: 'han', orbita: 'obiwan', tuerca: 'r2d2',
}));
export const crewById = (id) => CREW.find((c) => c.id === id) ?? CREW[0];

const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);
/** Clave con la que se guarda la elección: el nombre (vale en todas las reuniones) o, sin él, esta voz de esta reunión. */
export const crewKey = (m, n) => (m.names?.[n] ? `n:${m.names[n].trim().toLowerCase()}` : `m:${m.id}:${n}`);
/** Personaje de cada voz: primero lo elegido, luego quien tiene nombre y al final el resto; no se repiten mientras alcancen. */
export function castCrew(m, speakers, chosen = {}) {
  const out = {}; const used = new Set();
  const take = (n, id) => { out[n] = id; used.add(id); };
  for (const n of speakers) { const saved = chosen[crewKey(m, n)]; const id = legacy.get(saved) ?? saved; if (CREW.some((c) => c.id === id)) take(n, id); }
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
function sprite(id) {
  if (sprites.has(id)) return sprites.get(id);
  const c = document.createElement('canvas'); c.width = c.height = SIZE + 2;
  const ctx = c.getContext('2d');
  const paint = (dx, dy, only) => crewById(id).draw((x, y, w, h, col) => { ctx.fillStyle = only ?? col; ctx.fillRect(x + 1 + dx, y + 1 + dy, w, h); });
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) paint(dx, dy, '#080a12'); // contorno
  paint(0, 0);
  sprites.set(id, c);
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
      ctx.drawImage(sprite(c.id), x, table - 20);
      if (c.talk) { px(x + 8, table - 27, 7, 4, c.color); px(x + 10, table - 23, 2, 1, c.color); for (let d = 0; d < 3; d++) px(x + 9 + d * 2, table - 25, 1, 1, '#0b0f1a'); }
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
