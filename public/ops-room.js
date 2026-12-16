// Sala de Operaciones en orquestación sincronizada o personalizada: la oficina del líder del mapa, o el taller de los
// super agentes, con el contador «×N» de las tareas que tienen en marcha. En modo individual no se usa.
import { getSuperSprite } from './super-look.js';
import { getLeaderSprite } from './leader-sprites.js';
import { orchLoad } from './office-layout.js';

const FONT = '"Cascadia Mono", Consolas, monospace';
const px = (ctx, x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); };
const disc = (ctx, x, y, rx, ry, c, from = 0, to = Math.PI * 2) => { ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, from, to); ctx.fill(); };
const clip = (ctx, s, maxW) => { let r = s; while (r.length > 1 && ctx.measureText(r).width > maxW) r = r.slice(0, -2) + '…'; return r; };

/** Nombre del lugar de trabajo de cada líder y su decorado (se dibuja detrás del personaje). */
export const OFFICES = {
  clasico: ['SALA DE ESTRATEGIA', (ctx, x, y, t, skin) => { // mapas tácticos
    for (const dx of [30, 250]) { px(ctx, x + dx, y + 70, 100, 60, '#06121c'); ctx.strokeStyle = skin.holo; ctx.strokeRect(x + dx + 0.5, y + 70.5, 99, 59); for (let i = 0; i < 6; i++) px(ctx, x + dx + 10 + ((i * 37) % 80), y + 80 + ((i * 23) % 42), 4, 4, i % 2 ? '#ff6a5a' : skin.holo); px(ctx, x + dx + 2, y + 72 + ((t * 24) % 56), 96, 1, skin.holo + '66'); }
  }],
  imperio: ['CÁMARA DE VADER', (ctx, x, y, t) => { // cápsula de meditación y pilares rojos
    for (const dx of [20, 340]) { px(ctx, x + dx, y + 64, 20, 170, '#14151a'); px(ctx, x + dx + 8, y + 72, 4, 154, `rgba(255,60,50,${0.55 + Math.sin(t * 2) * 0.3})`); }
    disc(ctx, x + 190, y + 150, 100, 78, '#0b0b0e', Math.PI, Math.PI * 2); disc(ctx, x + 190, y + 150, 84, 64, '#2a2d38', Math.PI, Math.PI * 2); disc(ctx, x + 190, y + 150, 70, 52, '#0b0b0e', Math.PI, Math.PI * 2);
    for (let i = -3; i <= 3; i++) px(ctx, x + 188 + i * 22, y + 76 + Math.abs(i) * 6, 4, 6, '#d8dce8');
  }],
  rebelion: ['CENTRO DE MANDO DE LEIA', (ctx, x, y, t, skin) => { // holograma de la estación enemiga
    for (const dx of [24, 296]) { px(ctx, x + dx, y + 68, 60, 90, '#101a12'); for (let i = 0; i < 9; i++) px(ctx, x + dx + 6, y + 74 + i * 9, 18 + ((i * 13 + Math.floor(t * 2)) % 30), 3, i % 3 ? '#4a7a3a' : skin.holo); }
    ctx.strokeStyle = skin.holo + 'aa'; ctx.lineWidth = 1;
    for (let r = 1; r <= 3; r++) { ctx.beginPath(); ctx.ellipse(x + 190, y + 108, 48, Math.abs(Math.sin(t + r)) * 44 + 2, 0, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(x + 190, y + 108, 48, 0, Math.PI * 2); ctx.stroke(); px(ctx, x + 204, y + 90, 10, 10, skin.ui.gold + 'aa');
  }],
  tatooine: ['TRONO DE JABBA', (ctx, x, y, t) => { // cortinas, tarima de piedra y lámparas
    for (const dx of [16, 316]) for (let i = 0; i < 4; i++) px(ctx, x + dx + i * 12, y + 64, 9, 130 - (i % 2) * 14, i % 2 ? '#7a2a1a' : '#9a3a22');
    px(ctx, x + 70, y + 190, 240, 22, '#6a4a2a'); px(ctx, x + 90, y + 172, 200, 20, '#8a6a3a'); for (let i = 0; i < 5; i++) disc(ctx, x + 112 + i * 40, y + 172, 18, 8, i % 2 ? '#a8481a' : '#5a3a6a');
    for (const dx of [84, 290]) { px(ctx, x + dx, y + 78, 2, 30, '#3a2410'); disc(ctx, x + dx + 1, y + 112, 8, 10, `rgba(255,184,74,${0.7 + Math.sin(t * 5 + dx) * 0.25})`); }
  }],
  jedi: ['CÁMARA DE MEDITACIÓN DE YODA', (ctx, x, y, t) => { // columnas, cojín redondo y plantas
    for (const dx of [20, 76, 288, 344]) { px(ctx, x + dx, y + 64, 16, 140, '#c8c0a8'); px(ctx, x + dx + 3, y + 64, 3, 140, '#e8e0c8'); px(ctx, x + dx - 3, y + 64, 22, 8, '#8a8068'); }
    disc(ctx, x + 190, y + 192, 92, 24, '#8a6a45'); disc(ctx, x + 190, y + 188, 74, 17, '#c9b48a');
    for (const dx of [120, 260]) { px(ctx, x + dx - 8, y + 178, 16, 14, '#6a4a2a'); for (let i = -2; i <= 2; i++) disc(ctx, x + dx + i * 6 + Math.sin(t + i) , y + 170 - (2 - Math.abs(i)) * 7, 5, 8, '#6aa04a'); }
  }],
  hoth: ['PUESTO DE MANDO DE HOTH', (ctx, x, y, t) => { // paredes de hielo y radar
    for (let i = 0; i < 12; i++) { const bx = x + 8 + i * 31; ctx.fillStyle = i % 2 ? '#b8d8f055' : '#e8f4ff44'; ctx.beginPath(); ctx.moveTo(bx, y + 62); ctx.lineTo(bx + 30, y + 62); ctx.lineTo(bx + 14, y + 84 + (i % 3) * 12); ctx.fill(); }
    disc(ctx, x + 66, y + 150, 42, 42, '#06202a'); ctx.strokeStyle = '#6ad8ff'; ctx.lineWidth = 1; for (const r of [14, 28, 40]) { ctx.beginPath(); ctx.arc(x + 66, y + 150, r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(x + 66, y + 150); ctx.lineTo(x + 66 + Math.cos(t * 2) * 40, y + 150 + Math.sin(t * 2) * 40); ctx.stroke();
    for (const dy of [116, 156]) { px(ctx, x + 288, y + dy, 68, 30, '#0a1a2a'); px(ctx, x + 294, y + dy + 8, 40, 3, '#6ad8ff'); px(ctx, x + 294, y + dy + 18, 54, 3, '#e8f4ff88'); }
  }],
  mandaloriano: ['FORJA DEL MANDALORIANO', (ctx, x, y, t) => { // horno con llamas y armaduras
    px(ctx, x + 26, y + 96, 80, 104, '#3a2c22'); px(ctx, x + 38, y + 130, 56, 46, '#12080a');
    for (let i = 0; i < 9; i++) { const h = 12 + Math.abs(Math.sin(t * 6 + i)) * 24; px(ctx, x + 40 + i * 6, y + 176 - h, 5, Math.round(h), i % 2 ? '#ff8a2a' : '#ffd04a'); }
    for (const dy of [92, 138]) { px(ctx, x + 292, y + dy, 34, 34, '#b0b8c4'); px(ctx, x + 297, y + dy + 12, 24, 5, '#0a0c12'); px(ctx, x + 307, y + dy + 16, 4, 14, '#0a0c12'); }
  }],
  sith: ['SALA DEL TRONO SITH', (ctx, x, y, t) => { // ventanal circular rojo, trono alto y relámpagos
    disc(ctx, x + 190, y + 126, 66, 62, '#3a080a'); ctx.strokeStyle = '#ff3a3a'; ctx.lineWidth = 2; for (let i = 0; i < 8; i++) { ctx.beginPath(); ctx.moveTo(x + 190, y + 126); ctx.lineTo(x + 190 + Math.cos(i * Math.PI / 4) * 66, y + 126 + Math.sin(i * Math.PI / 4) * 62); ctx.stroke(); }
    px(ctx, x + 154, y + 108, 72, 104, '#14141a'); px(ctx, x + 162, y + 116, 56, 96, '#2a2a34');
    if (Math.floor(t * 6) % 5 === 0) for (const dx of [44, 318]) { ctx.strokeStyle = '#b8a0ff'; ctx.beginPath(); ctx.moveTo(x + dx, y + 66); for (let i = 1; i < 6; i++) ctx.lineTo(x + dx + (i % 2 ? 14 : -10), y + 66 + i * 24); ctx.stroke(); }
  }],
  rogue: ['CENTRAL DE DATOS DE ROGUE ONE', (ctx, x, y, t, skin) => { // torre de cintas de datos
    for (const dx of [22, 66, 290, 334]) { px(ctx, x + dx, y + 66, 26, 150, '#1a2028'); for (let i = 0; i < 14; i++) px(ctx, x + dx + 4, y + 72 + i * 10, 18, 5, (i + Math.floor(t * 3) + dx) % 5 ? '#2c3a48' : skin.holo); }
    px(ctx, x + 160, y + 64, 60, 130, '#0c1820'); px(ctx, x + 188, y + 68 + ((t * 40) % 118), 4, 8, '#8afff0');
  }],
};

/** Caja «×N» (o «libre») sobre quien trabaja. */
function badge(ctx, cx, cy, n, busy, t, skin, size = 20) {
  const text = n ? `×${n}` : 'libre';
  ctx.font = `bold ${n ? size : 12}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 14; const h = (n ? size : 12) + 10; const y = cy - (busy ? Math.abs(Math.sin(t * 4)) * 4 : 0);
  px(ctx, cx - w / 2, y - h / 2, w, h, n ? skin.ui.gold : '#000c');
  ctx.fillStyle = n ? '#10121a' : '#c4d4e6'; ctx.fillText(text, cx, y + 1);
  ctx.textBaseline = 'alphabetic';
}

function plate(ctx, cx, y, text, color, maxW, size = 12) {
  ctx.font = `bold ${size}px ${FONT}`; ctx.textAlign = 'center';
  const s = clip(ctx, text, maxW); const w = ctx.measureText(s).width + 10;
  px(ctx, cx - w / 2, y, w, size + 5, '#000d'); ctx.fillStyle = color; ctx.fillText(s, cx, y + size + 1);
}

function desk(ctx, cx, y, w, t, busy, skin) {
  const d = skin.desk; const sw = Math.round(w * 0.2);
  for (const dx of [-w / 2 + 6, w / 2 - sw - 6]) { px(ctx, cx + dx, y - 13, sw, 13, '#04101a'); if (busy) for (let i = 0; i < 3; i++) px(ctx, cx + dx + 2, y - 11 + i * 4, 4 + ((i * 7 + Math.floor(t * 8)) % Math.max(1, sw - 8)), 2, skin.holo); }
  px(ctx, cx - w / 2, y, w, 5, d.topHi); px(ctx, cx - w / 2, y + 5, w, 11, d.body); px(ctx, cx - w / 2, y + 16, w, 2, d.bodyDark);
}

// La escena ocupa la franja entre el ventanal y el panel «Estado de la flota» (y+54 … y+162).
function drawLeaderOffice(ctx, room, hq, tasks, t, skin, spots) {
  const { x, y, w } = room;
  const [, decor] = OFFICES[hq.leader.id] ?? OFFICES.clasico;
  const load = orchLoad(tasks, 'synced');
  const busy = load.running > 0;
  ctx.save(); ctx.beginPath(); ctx.rect(x + 2, y + 54, w - 4, 108); ctx.clip(); ctx.translate(0, -30); decor(ctx, x, y, t, skin); ctx.restore();
  const cx = x + w / 2; const bob = busy ? Math.round(Math.abs(Math.sin(t * 7)) * 3) : Math.round(Math.sin(t * 1.6));
  ctx.drawImage(getLeaderSprite(hq.leader.id), cx - 32, y + 60 + bob, 64, 88);
  desk(ctx, cx, y + 138, 140, t, busy, skin);
  badge(ctx, cx + 58, y + 76, load.objectives, busy, t, skin, 20);
  plate(ctx, x + 76, y + 62, `★ ${hq.leader.name}`, skin.ui.gold, 130);
  const status = load.steps ? `${load.steps} agente(s) activos` : load.objectives ? 'planificando…' : load.waiting ? `${load.waiting} esperan tu OK` : 'clic: dar tarea';
  plate(ctx, x + 76, y + 82, status, '#e8eeff', 130, 11);
  spots.push({ x: cx - 70, y: y + 58, w: 140, h: 100, leader: true });
}

function drawWorkshop(ctx, room, hq, tasks, t, skin, spots) {
  const { x, y, w } = room;
  const load = orchLoad(tasks, 'custom', hq.supers.map((s) => s.name));
  const list = [...hq.supers].sort((a, b) => load.byAgent[b.name].active - load.byAgent[a.name].active || a.name.localeCompare(b.name));
  const shown = list.slice(0, 4);
  const cw = (w - 8) / Math.max(1, shown.length);
  shown.forEach((s, i) => {
    const cx = x + 4 + cw * i + cw / 2;
    const { active, running } = load.byAgent[s.name];
    const pose = { leg: 0, arm: running ? (Math.floor(t * 7) % 2 ? 'typeA' : 'typeB') : 'down', bob: Math.floor(t * 1.4 + i) % 2, blink: (t + i) % 3.6 < 0.14, slump: false, dome: 0, saber: false };
    ctx.drawImage(getSuperSprite(s, pose, skin), cx - 24, y + 76, 48, 66);
    desk(ctx, cx, y + 128, Math.min(130, cw - 8), t, running > 0, skin);
    badge(ctx, Math.min(cx + 34, x + w - 26), y + 72, active, running > 0, t, skin, 16);
    plate(ctx, cx, y + 147, s.name, skin.ui.gold, cw - 12, 11);
    spots.push({ x: cx - cw / 2, y: y + 60, w: cw, h: 102, agent: s.name });
  });
  const note = list.length > 4 ? `+${list.length - 4} más` : load.objectives ? `repartiendo ${load.objectives}…` : '';
  if (note) plate(ctx, x + 54, y + 56, note, '#e8eeff', 100, 11);
}

// ---------- vista grande: con el panel «Estado de la flota» contraído ----------
function bigPlate(ctx, cx, y, text, color, maxW) {
  ctx.font = `bold 13px ${FONT}`; ctx.textAlign = 'center';
  const s = clip(ctx, text, maxW); const w = ctx.measureText(s).width + 14;
  px(ctx, cx - w / 2, y, w, 18, '#000d'); ctx.fillStyle = color; ctx.fillText(s, cx, y + 14);
}

function bigDesk(ctx, cx, y, w, t, busy, skin) {
  const d = skin.desk;
  for (const dx of [-w / 2 + 14, w / 2 - 44]) { px(ctx, cx + dx, y - 20, 30, 20, '#04101a'); if (busy) for (let i = 0; i < 4; i++) px(ctx, cx + dx + 3, y - 17 + i * 4, 6 + ((i * 7 + Math.floor(t * 8)) % 18), 2, skin.holo); }
  px(ctx, cx - w / 2, y, w, 8, d.topHi); px(ctx, cx - w / 2, y + 8, w, 20, d.body); px(ctx, cx - w / 2, y + 28, w, 3, d.bodyDark);
}

function bigLeaderOffice(ctx, room, hq, tasks, t, skin, spots) {
  const { x, y, w } = room;
  const [, decor] = OFFICES[hq.leader.id] ?? OFFICES.clasico;
  const load = orchLoad(tasks, 'synced');
  const busy = load.running > 0;
  decor(ctx, x, y, t, skin);
  const cx = x + w / 2; const bob = busy ? Math.round(Math.abs(Math.sin(t * 7)) * 3) : Math.round(Math.sin(t * 1.6));
  ctx.drawImage(getLeaderSprite(hq.leader.id), cx - 40, y + 104 + bob, 80, 110);
  bigDesk(ctx, cx, y + 196, 170, t, busy, skin);
  badge(ctx, cx + 74, y + 112, load.objectives, busy, t, skin, 24);
  bigPlate(ctx, cx, y + 234, `★ ${hq.leader.name}`, skin.ui.gold, w - 24);
  const status = load.objectives ? `${load.objectives} tarea(s) · ${load.steps ? `${load.steps} agente(s) en marcha` : 'planificando…'}` : load.waiting ? `${load.waiting} plan(es) esperan tu OK` : 'Haz clic para darle una tarea';
  bigPlate(ctx, cx, y + 258, status, '#e8eeff', w - 24);
  spots.push({ x: cx - 60, y: y + 100, w: 120, h: 130, leader: true });
}

function bigWorkshop(ctx, room, hq, tasks, t, skin, spots) {
  const { x, y, w } = room;
  const load = orchLoad(tasks, 'custom', hq.supers.map((s) => s.name));
  const list = [...hq.supers].sort((a, b) => load.byAgent[b.name].active - load.byAgent[a.name].active || a.name.localeCompare(b.name));
  const shown = list.slice(0, 4);
  shown.forEach((s, i) => {
    const single = shown.length <= 2;
    const cw = w / 2; const cx = shown.length === 1 ? x + w / 2 : x + cw * (i % 2) + cw / 2;
    const top = single ? y + 112 : y + 60 + Math.floor(i / 2) * 106;
    const { active, running } = load.byAgent[s.name];
    const pose = { leg: 0, arm: running ? (Math.floor(t * 7) % 2 ? 'typeA' : 'typeB') : 'down', bob: Math.floor(t * 1.4 + i) % 2, blink: (t + i) % 3.6 < 0.14, slump: false, dome: 0, saber: false };
    ctx.drawImage(getSuperSprite(s, pose, skin), cx - 24, top + 8, 48, 66);
    bigDesk(ctx, cx, top + 56, 130, t, running > 0, skin);
    badge(ctx, cx + 46, top + 18, active, running > 0, t, skin, 18);
    bigPlate(ctx, cx, top + 88, s.name, skin.ui.gold, cw - 16);
    spots.push({ x: cx - 65, y: top, w: 130, h: 106, agent: s.name });
  });
  if (list.length > 4) bigPlate(ctx, x + w - 44, y + 58, `+${list.length - 4} más`, '#e8eeff', 80);
  if (shown.length <= 2 && load.objectives) bigPlate(ctx, x + w / 2, y + 250, `Repartiendo ${load.objectives} objetivo(s)`, '#e8eeff', w - 24);
}

export const hqTitle = (hq) => (hq.mode === 'synced' ? (OFFICES[hq.leader.id] ?? OFFICES.clasico)[0] : 'TALLER DE SUPER AGENTES');

/** Dibuja el interior de la sala y devuelve las zonas donde se puede hacer clic. */
export function drawHq(ctx, room, hq, tasks, t, skin, compact = true) {
  const spots = [];
  const scene = hq.mode === 'synced' ? (compact ? drawLeaderOffice : bigLeaderOffice) : (compact ? drawWorkshop : bigWorkshop);
  scene(ctx, room, hq, tasks, t, skin, spots);
  ctx.textAlign = 'left';
  return spots;
}
