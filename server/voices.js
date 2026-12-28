// Quién habla: agrupa fragmentos de voz por la «huella» (vector) que calcula el modelo de hablantes. Funciones puras, sin dependencias.
// Con el modelo usado, dos frases de la misma persona dan un parecido de ~0,7-0,9 y de personas distintas ~0,1-0,45.

export const SAME_VOICE = 0.5; // parecido mínimo para considerar que es la misma persona
export const MIN_VOICE_SEC = 1.2; // un «sí» o «vale» es demasiado corto para reconocer a nadie: no crea hablantes nuevos
export const MIN_PERSON_SEC = 2; // al terminar, una «persona» con menos voz que esto en toda la reunión suele ser un murmullo de otra

// En una reunión de verdad las huellas de frases cortas salen muy ruidosas y cada una parecía una persona nueva.
// Pasado un rato de conversación se exige más voz para dar a alguien por distinto; en audios cortos no hay de dónde elegir.
export const LONG_TALK_SEC = 60; // voz acumulada a partir de la cual se aplican estas exigencias
export const CLEAR_VOICE_SEC = 3; // frase que basta para definir una voz
const GROUP_VOICE = 0.4; // parecido medio para juntar dos grupos en el repaso final
const speech = (lines) => lines.reduce((t, l) => t + l.end - l.start, 0);

export function normalizeVec(v) {
  let n = 0; for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}
const dot = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += a[i] * b[i]; return d; };

/** Huella media de cada hablante: Map hablante → vector normalizado. Pesa más lo que dura más. */
export function centroids(lines) {
  const sums = new Map();
  for (const l of lines) {
    if (!l.emb || l.speaker == null) continue;
    const s = sums.get(l.speaker) ?? new Float32Array(l.emb.length);
    const w = l.end - l.start;
    for (let i = 0; i < s.length; i++) s[i] += l.emb[i] * w;
    sums.set(l.speaker, s);
  }
  return new Map([...sums].map(([k, v]) => [k, normalizeVec(v)]));
}

const closest = (emb, cents) => {
  let best = null; let score = -Infinity;
  for (const [id, c] of cents) { const d = dot(emb, c); if (d > score) { score = d; best = id; } }
  return { best, score };
};

/** Lo que sonó en la PC y lo que entró por el micrófono son siempre personas distintas (si se sabe el origen de ambas). */
const compatible = (a, b) => !(a && b && a !== b);
/** Origen de cada hablante: Map hablante → 'mic' | 'pc' | '' (el que más tiempo suma). */
export function sources(lines) {
  const t = new Map();
  for (const l of lines) if (l.speaker != null) { const s = t.get(l.speaker) ?? { mic: 0, pc: 0 }; if (l.src) s[l.src] += l.end - l.start; t.set(l.speaker, s); }
  return new Map([...t].map(([k, s]) => [k, s.mic || s.pc ? (s.pc > s.mic ? 'pc' : 'mic') : '']));
}
/** Origen de una frase según las marcas de 100 ms del navegador (0 silencio, 1 micrófono, 2 PC); '' si no hay. */
export function lineSource(marks, start, end) {
  let mic = 0; let pc = 0;
  for (let i = Math.floor(start * 10); i < end * 10; i++) { if (marks?.[i] === 1) mic++; if (marks?.[i] === 2) pc++; }
  return mic || pc ? (pc > mic ? 'pc' : 'mic') : '';
}

const SETTLED_SEC = 8; // con esta voz acumulada ya es una de las personas de la reunión, no un ruido

/** En vivo: hablante conocido más parecido, o el número siguiente si es una voz nueva. `max` = personas que hay, si se sabe. */
export function assignLive(line, lines, max = 0) {
  const from = sources(lines);
  const cents = new Map([...centroids(lines)].filter(([k]) => compatible(line.src, from.get(k))));
  if (max) { // si ya están todas, la frase es de una de ellas (los restos sueltos no cuentan como persona)
    const settled = new Map([...cents].filter(([k]) => speech(lines.filter((l) => l.speaker === k)) >= SETTLED_SEC));
    if (settled.size >= max) return closest(line.emb, settled).best;
  }
  const next = Math.max(0, ...lines.map((l) => l.speaker ?? 0)) + 1;
  if (!cents.size) return next;
  const { best, score } = closest(line.emb, cents);
  const enough = speech(lines) > LONG_TALK_SEC ? CLEAR_VOICE_SEC : MIN_VOICE_SEC;
  return score >= SAME_VOICE || line.end - line.start < enough ? best : next;
}

export const KNOWN_VOICE = 0.6; // para proponer un nombre de otra reunión se exige más parecido que dentro de una misma
const KNOWN_MARGIN = 0.1; // y que gane con claridad al segundo
const KNOWN_SEC = 4; // con menos voz que esto no se propone nada

/** Personas con nombre de una reunión y su huella media: [{ name, emb }]. */
export function namedVoices(names, lines) {
  const secs = new Map();
  for (const l of lines) secs.set(l.speaker, (secs.get(l.speaker) ?? 0) + l.end - l.start);
  return [...centroids(lines)].filter(([n]) => names[n] && secs.get(n) >= KNOWN_SEC).map(([n, emb]) => ({ name: names[n], emb }));
}
/** Quién podría ser cada voz sin nombre, según las personas ya nombradas en otras reuniones: { hablante: nombre }. */
export function recognize(names, lines, known) {
  const used = new Set(Object.values(names)); const out = {};
  if (!known.length) return out;
  for (const { name: n, emb } of namedVoices(Object.fromEntries(lines.filter((l) => !names[l.speaker]).map((l) => [l.speaker, l.speaker])), lines)) {
    const best = new Map(); // nombre → mayor parecido
    for (const k of known) best.set(k.name, Math.max(best.get(k.name) ?? -1, dot(emb, k.emb)));
    const [first, second] = [...best].sort((a, b) => b[1] - a[1]);
    if (first[1] >= KNOWN_VOICE && first[1] - (second?.[1] ?? -1) >= KNOWN_MARGIN && !used.has(first[0])) out[n] = first[0];
  }
  return out;
}

/**
 * Al terminar: vuelve a repartir las voces con toda la reunión a la vista (agrupación jerárquica por parecido medio).
 * `count` fija cuántas personas había. Respeta las líneas corregidas a mano (`pinned`) y conserva los números que ya
 * tenía cada voz, para no perder los nombres puestos durante la reunión. Devuelve el hablante de cada línea, en orden.
 */
export function regroup(lines, { count = null } = {}) {
  const total = speech(lines);
  const withAtLeast = (sec) => lines.map((l, i) => i).filter((i) => lines[i].end - lines[i].start >= sec);
  let base = withAtLeast(total > LONG_TALK_SEC ? CLEAR_VOICE_SEC : MIN_VOICE_SEC);
  if (base.length < Math.max(2, count ?? 1)) base = withAtLeast(MIN_VOICE_SEC);
  if (base.length < (count ?? 1)) base = lines.map((l, i) => i);
  if (!base.length) return [];

  const n = base.length;
  const groups = base.map((i) => [i]);
  const sim = base.map((i) => Float32Array.from(base, (j) => (compatible(lines[i].src, lines[j].src) ? dot(lines[i].emb, lines[j].emb) : -1)));
  const alive = new Set(base.keys());
  const near = new Array(n);
  const findNear = (a) => { let b = -1; let s = -Infinity; for (const j of alive) if (j !== a && sim[a][j] > s) { s = sim[a][j]; b = j; } near[a] = { b, s }; };
  for (const a of alive) findNear(a);
  const secs = (g) => groups[g].reduce((t, i) => t + lines[i].end - lines[i].start, 0);
  const least = Math.max(MIN_PERSON_SEC, Math.min(8, total * 0.015)); // en reuniones largas, unos pocos segundos sueltos no son otra persona
  let pruned = false;
  while (alive.size > (count ?? 1)) {
    let a = -1; let s = -Infinity;
    for (const i of alive) if (near[i].s > s) { s = near[i].s; a = i; }
    if (count != null && !pruned && s < GROUP_VOICE) {
      // Con el número de personas dado: antes de forzar uniones se apartan los restos sueltos, que si no ocupan el puesto de alguien.
      pruned = true;
      const big = [...alive].filter((g) => secs(g) >= least);
      if (big.length >= count) { for (const g of [...alive]) if (!big.includes(g)) alive.delete(g); for (const g of alive) findNear(g); }
      continue;
    }
    if (a < 0 || (count == null && s < GROUP_VOICE)) break; // el parecido medio entre grupos es algo menor que contra la huella media
    const { b } = near[a];
    const [na, nb] = [groups[a].length, groups[b].length];
    for (const j of alive) if (j !== a && j !== b) sim[a][j] = sim[j][a] = (sim[a][j] * na + sim[b][j] * nb) / (na + nb);
    groups[a].push(...groups[b]);
    alive.delete(b);
    for (const j of alive) if (j === a || near[j].b === a || near[j].b === b) findNear(j); else if (sim[j][a] > near[j].s) near[j] = { b: a, s: sim[j][a] };
  }

  // Los grupos minúsculos se reparten entre las demás voces (salvo que se haya pedido un número exacto de personas).
  const srcOf = (g) => groups[g].map((i) => lines[i].src).find(Boolean) ?? '';
  if (count == null) {
    const big = [...alive].filter((g) => secs(g) >= least);
    for (const g of alive) if (!big.includes(g) && big.some((b) => compatible(srcOf(g), srcOf(b)))) alive.delete(g);
  }

  const group = new Array(lines.length).fill(null);
  [...alive].forEach((g, k) => { for (const i of groups[g]) group[i] = k; });
  // Las frases cortas van con la voz más parecida.
  const grouped = lines.map((l, i) => ({ ...l, speaker: group[i] }));
  const cents = centroids(grouped); const from = sources(grouped);
  lines.forEach((l, i) => {
    if (group[i] != null) return;
    const near = new Map([...cents].filter(([k]) => compatible(l.src, from.get(k))));
    group[i] = closest(l.emb, near.size ? near : cents).best;
  });

  // Cada grupo hereda el número con el que más tiempo coincide (lo corregido a mano manda).
  const votes = new Map();
  lines.forEach((l, i) => { if (l.speaker != null) { const k = `${group[i]}:${l.speaker}`; votes.set(k, (votes.get(k) ?? 0) + (l.end - l.start) * (l.pinned ? 100 : 1)); } });
  const idOf = new Map(); const used = new Set();
  for (const [k] of [...votes].sort((x, y) => y[1] - x[1])) {
    const [g, id] = k.split(':').map(Number);
    if (!idOf.has(g) && !used.has(id)) { idOf.set(g, id); used.add(id); }
  }
  let next = 1;
  const taken = new Set([...used, ...lines.filter((l) => l.pinned).map((l) => l.speaker)]);
  for (const g of group) if (!idOf.has(g)) { while (taken.has(next)) next++; idOf.set(g, next); taken.add(next); }
  return lines.map((l, i) => (l.pinned ? l.speaker : idOf.get(group[i])));
}

/**
 * Corta un fragmento en frases usando el momento de cada palabra: si dos personas se turnan sin pausa («¿…verdad? Sí, …»),
 * cada frase puede ser de alguien distinto. Devuelve [{ start, end, text }] en segundos dentro del fragmento.
 */
export function splitSentences({ tokens = [], timestamps = [], durations = [], text = '' }, total, minSec = 0.8) {
  const out = []; let start = 0; let buf = '';
  tokens.forEach((t, i) => {
    buf += t;
    if (i === tokens.length - 1 || !/[.?!…]$/.test(t) || !/^[\s▁]/.test(tokens[i + 1])) return;
    const cut = (timestamps[i] + (durations[i] ?? 0) + timestamps[i + 1]) / 2;
    if (cut - start < minSec || total - cut < minSec) return;
    out.push({ start, end: cut, text: buf }); start = cut; buf = '';
  });
  out.push({ start, end: total, text: tokens.length ? buf : text });
  return out.map((p) => ({ ...p, text: p.text.replace(/▁/g, ' ').trim() })).filter((p) => p.text);
}
