// Orquestación de agentes: tres formas de repartir el trabajo.
//  · individual: cada agente tiene su tarea (lo de siempre; el coordinador de objetivos no cambia).
//  · synced: un líder (el personaje principal del mapa/skin activo) centraliza el objetivo, reparte tareas a todos los agentes y entrega un resultado único.
//  · custom: «super agentes» que mezclan la personalidad de varios agentes; los objetivos se reparten solo entre ellos.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { writeFile, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { NAME_RE, MAX_AGENT_BYTES, normalize, parseAgent } from './agents-io.js';
import { buildPlanPrompt } from './coordinator.js';

export const ORCH_MODES = {
  individual: { label: 'Individual', desc: 'Cada agente recibe una tarea específica. Es el funcionamiento de siempre: eliges el agente en cada misión o el coordinador reparte una misión en equipo en pasos.' },
  synced: { label: 'Sincronizada', desc: 'Un líder (el personaje principal del mapa activo) centraliza la misión en equipo, reparte tareas entre todos los agentes y cierra con un resultado único.' },
  custom: { label: 'Personalizada', desc: 'Creas super agentes juntando las personalidades de varios agentes, según el tema. Las misiones en equipo se reparten solo entre tus super agentes.' },
};
export const isOrchMode = (m) => Object.hasOwn(ORCH_MODES, m);

/** Personaje principal de cada mapa (skin). `voice` guía solo el tono: el contenido técnico siempre debe ser claro y correcto. */
export const LEADERS = {
  clasico: { name: 'General Dodonna', role: 'Estratega de la Base Rebelde', voice: 'metódico y sereno: planifica el ataque paso a paso y no deja cabos sueltos' },
  imperio: { name: 'Darth Vader', role: 'Comandante supremo de la Estrella de la Muerte', voice: 'severo e implacable: exige disciplina y resultados, sin rodeos' },
  rebelion: { name: 'Princesa Leia', role: 'Líder de la Rebelión', voice: 'decidida, directa y motivadora: reparte con claridad y confía en su equipo' },
  tatooine: { name: 'Jabba el Hutt', role: 'Señor del crimen de Tatooine', voice: 'dominante y socarrón: reparte encargos y espera cuentas claras' },
  jedi: { name: 'Maestro Yoda', role: 'Gran Maestro del Consejo Jedi', voice: 'sabio y sereno: sintetiza lo esencial y ve la imagen completa' },
  hoth: { name: 'General Rieekan', role: 'Comandante de la Base Eco', voice: 'sobrio y organizado: coordina la defensa y la evacuación sin perder el control' },
  mandaloriano: { name: 'Din Djarin', role: 'Cazarrecompensas mandaloriano', voice: 'parco y eficaz: pocas palabras, tareas concretas y cumplidas' },
  sith: { name: 'Darth Sidious', role: 'Emperador, señor del Lado Oscuro', voice: 'calculador y sutil: mueve todas las piezas hacia un único fin' },
  rogue: { name: 'Jyn Erso', role: 'Líder del equipo de Rogue One', voice: 'valiente y pragmática: una misión, un equipo, cada quien con su parte' },
};
export const DEFAULT_LEADER = 'clasico';
export const leaderFor = (skinId) => ({ id: Object.hasOwn(LEADERS, skinId) ? skinId : DEFAULT_LEADER, ...LEADERS[Object.hasOwn(LEADERS, skinId) ? skinId : DEFAULT_LEADER] });
export const leaderList = () => Object.entries(LEADERS).map(([id, l]) => ({ id, ...l }));

/** Lo que se guarda en la misión-objetivo (columna orch): «synced:imperio», «custom» o null (individual). */
export function orchTag(mode, skinId) {
  if (mode === 'synced') return `synced:${leaderFor(skinId).id}`;
  if (mode === 'custom') return 'custom';
  return null;
}
export function parseOrchTag(tag) {
  if (typeof tag !== 'string') return { mode: 'individual', leader: null };
  if (tag.startsWith('synced:')) return { mode: 'synced', leader: leaderFor(tag.slice(7)) };
  if (tag === 'custom') return { mode: 'custom', leader: null };
  return { mode: 'individual', leader: null };
}

/** Prompt del líder: el mismo contrato JSON del coordinador, pero con la persona del mapa y un reparto que involucra a todos los que aporten. */
export function buildSyncedPrompt(objective, agents, projects, leader, server = null) {
  const base = buildPlanPrompt(objective, agents, projects, server);
  return `Eres ${leader.name}, ${leader.role}. Tu estilo: ${leader.voice}. Conduces la oficina como líder: el tono de tu voz solo se nota en los títulos y descripciones de los pasos; el contenido técnico debe ser claro, preciso y accionable.

MODO ORQUESTACIÓN SINCRONIZADA: tú centralizas todo. Reparte el objetivo entre TODOS los agentes que aporten algo (no te limites a uno o dos si hay más especialidades útiles), de modo que sus resultados se complementen. El ÚLTIMO paso es la consolidación: lo hace el agente más adecuado (por ejemplo reporter, docs o claude), depende de TODOS los pasos anteriores y entrega un único resultado final integrado, con conclusiones, decisiones pendientes y siguientes pasos.

${base}`;
}

/** Garantiza que el último paso consolida: depende de todos los anteriores y es de solo lectura (no edita nada por sí solo). */
export function ensureConsolidation(steps) {
  if (steps.length < 2) return steps;
  const last = steps.length - 1;
  return steps.map((s, i) => (i === last ? { ...s, mode: 'read', depends_on: [...Array(last).keys()] } : s));
}

/** Prompt del modo personalizado: el coordinador solo conoce a los super agentes. */
export function buildCustomPrompt(objective, supers, projects, server = null) {
  return `Trabajas solo con los SUPER AGENTES de esta oficina: cada uno mezcla la personalidad de varios agentes para un tema concreto. Asigna cada paso al super agente cuyo tema encaje mejor.\n\n${buildPlanPrompt(objective, supers, projects, server)}`;
}

/** Marca (columna orch) del paso que consolida: corre aunque otros fallen y su resultado pasa al objetivo. */
export const FINAL_STEP = 'final';
/** Marca del paso que revisa el trabajo de todo el equipo (revisión automática). */
export const REVIEW_STEP = 'review';

/** Contexto que recibe cada paso: el objetivo completo, quién coordina, el reparto y cuál es su parte. */
export function stepContext(objective, step, siblings) {
  const { mode, leader } = parseOrchTag(objective.orch);
  const boss = mode === 'synced' ? `${leader.name} (líder)` : 'el coordinador';
  const goal = [objective.title, objective.description].filter(Boolean).join('\n').slice(0, 3000);
  const plan = siblings.map((s) => `- #${s.id} ${s.agent}: ${s.title}${s.id === step.id ? '  ← TU PARTE' : ''}`).join('\n');
  const rule = step.orch === FINAL_STEP
    ? 'Eres quien consolida: integra los resultados de los demás en UN solo informe final (resumen, lo hecho, contradicciones resueltas, pendientes y siguientes pasos). Si algún paso falló, dilo y no inventes su contenido.'
    : step.orch === REVIEW_STEP ? 'Eres quien revisa: juzga el trabajo conjunto del equipo, sin rehacerlo.'
    : 'Haz solo tu parte, sin repetir la de los demás, y entrega un resultado que se pueda integrar en el informe final.';
  const turns = step.orch === FINAL_STEP || step.orch === REVIEW_STEP ? '' : String(step.project ?? '').startsWith('srv:')
    ? '\nVarios agentes trabajan en este servidor POR TURNOS y ahora es el tuyo: nadie más del equipo lo está tocando. Antes de actuar, lee lo que hicieron los pasos previos y comprueba el estado actual. Si un paso previo quedó a medias, falló o el usuario rechazó algo que necesitas, no sigas encima: explícalo y termina. Al acabar deja escrito para el siguiente: qué cambiaste (rutas y servicios exactos), qué comprobaste, qué quedó pendiente y cómo deshacerlo.'
    : '\nEl equipo trabaja POR TURNOS y ahora es el tuyo. Antes de empezar lee lo que hicieron los pasos previos y continúa sobre ello: no lo repitas, no lo deshagas ni lo contradigas sin explicarlo; los archivos que veas ya incluyen sus cambios. Si algo de lo que dejaron te impide hacer bien tu parte, dilo claramente. Al acabar deja escrito para el siguiente: qué hiciste o decidiste, qué archivos tocaste, qué comprobaste y qué quedó pendiente.';
  return `--- Coordinación ---\nObjetivo general (contexto, no lo resuelvas entero):\n${goal}\nCoordina: ${boss}.\nReparto:\n${plan}\n${rule}${turns}`;
}

// ---------- super agentes ----------
const MARK = /^<!-- oficina:super-agente (.*?) -->$/m;
const MAX_SOURCES = 8;
const MAX_PART_CHARS = 6000; // por personalidad: así, aun con 8, el archivo cabe en MAX_AGENT_BYTES
const clean = (s, n) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/-->/g, '').trim().slice(0, n);

/** Cuerpo de un agente (lo que sigue al encabezado) sin la marca de super agente. */
const bodyOf = (content) => normalize(content).replace(/^---\n[\s\S]*?\n---(\n|$)/, '').replace(MARK, '').trim();

const toolsOf = (list) => {
  if (list.some((t) => !t || t.trim() === '*' || /^all/i.test(t))) return '*';
  return [...new Set(list.flatMap((t) => t.split(',').map((x) => x.trim()).filter(Boolean)))].join(', ');
};

/**
 * Arma el archivo .md de un super agente a partir de agentes existentes.
 * input: { name, theme, description?, focus?, sources: [{ name, content }] } → { name, content } o { error }.
 */
export function buildSuperAgent({ name, theme, description, focus, sources, costume, color, tone, readonly }) {
  name = String(name ?? '').trim().toLowerCase();
  if (!NAME_RE.test(name)) return { error: 'Nombre inválido: usa minúsculas, números, guion o guion bajo (2 a 64 caracteres)' };
  theme = clean(theme, 120);
  if (!theme) return { error: 'Falta el tema del super agente' };
  if (!Array.isArray(sources) || sources.length < 2) return { error: 'Elige al menos 2 agentes cuyas personalidades quieras juntar' };
  if (sources.length > MAX_SOURCES) return { error: `Como máximo ${MAX_SOURCES} agentes por super agente` };
  const parsed = sources.map((s) => ({ ...parseAgent(s.content, `${s.name}.md`), body: bodyOf(s.content) }));
  const bad = parsed.find((p) => p.error);
  if (bad) return { error: bad.error };
  const names = parsed.map((p) => p.name);
  if (new Set(names).size !== names.length) return { error: 'Hay agentes repetidos en la selección' };
  if (names.includes(name)) return { error: 'El super agente no puede llamarse igual que uno de sus componentes' };
  const desc = clean(description, 280) || `Super agente de ${theme}: combina ${names.join(', ')}.`;
  const tools = readonly === true ? READ_TOOLS : toolsOf(parsed.map((p) => p.tools));
  const look = [
    COSTUMES.has(costume) ? ` traje=${costume}` : '',
    /^#[0-9a-f]{6}$/i.test(color ?? '') ? ` color=${color}` : '',
    Object.hasOwn(TONE_RULES, tone) ? ` tono=${tone}` : '',
    readonly === true ? ' lectura=1' : '',
  ].join('');
  const parts = parsed.map((p) => `### Personalidad: ${p.name}\n${p.body.slice(0, MAX_PART_CHARS).trim()}`);
  const focusText = String(focus ?? '').trim().slice(0, 2000);
  const content = normalize([
    '---', `name: ${name}`, `description: ${JSON.stringify(desc)}`, ...(tools === '*' ? [] : [`tools: ${tools}`]), '---',
    `<!-- oficina:super-agente fuentes=${names.join(',')} tema=${theme}${look} -->`,
    `Eres «${name}», un super agente para el tema: ${theme}.`,
    `Reúnes la experiencia de ${names.length} especialistas (${names.join(', ')}). Para cada tarea, combina sus criterios: aplica el de cada uno cuando corresponda, resuelve contradicciones entre ellos explicándolas en una línea y entrega un único resultado coherente. Responde en español, conciso y directo.`,
    ...(Object.hasOwn(TONE_RULES, tone) ? [TONE_RULES[tone]] : []),
    ...(focusText ? [`## Enfoque del tema\n${focusText}`] : []),
    '## Personalidades combinadas', ...parts,
  ].join('\n\n'));
  if (Buffer.byteLength(content) > MAX_AGENT_BYTES) return { error: 'El super agente resultante es demasiado grande: elige menos agentes' };
  return { name, content, description: desc, tools: tools === '*' ? '' : tools };
}

const COSTUMES = new Set(['officer', 'pilot', 'trooper', 'astromech', 'protocol', 'sage', 'scout', 'hooded', 'sith', 'mandalorian', 'tallDroid']);
const TONE_RULES = {
  directo: 'Tono directo: ve al grano, frases cortas, sin preámbulos.',
  didactico: 'Tono didáctico: explica el porqué de cada decisión con un ejemplo breve.',
  estricto: 'Tono estricto: señala cada riesgo o mala práctica y no des por bueno nada sin verificarlo.',
  creativo: 'Tono creativo: propone alternativas distintas antes de elegir y justifica la elegida.',
};
const READ_TOOLS = 'Read, Grep, Glob, WebFetch, WebSearch';

const MARK_KEYS = ['fuentes', 'tema', 'traje', 'color', 'tono', 'lectura']; // en el orden en que se escriben

/** Lee la marca de un super agente: { sources, theme } o null si es un agente normal. */
export function superInfo(content) {
  const text = normalize(content);
  const m = MARK.exec(text);
  if (!m) return null;
  const get = (k) => ((new RegExp(`(?:^| )${k}=(.*?)(?= (?:${MARK_KEYS.slice(MARK_KEYS.indexOf(k) + 1).join('|')})=|$)`).exec(m[1]) || [])[1] ?? '').trim();
  const focus = (/\n## Enfoque del tema\n([\s\S]*?)\n\n## Personalidades combinadas\n/.exec(text) || [])[1] ?? '';
  return { sources: get('fuentes').split(',').filter(Boolean), theme: get('tema'), costume: get('traje'), color: get('color'), tone: get('tono'), readonly: get('lectura') === '1', focus };
}

/** Super agentes que hay en la carpeta de agentes. */
export function listSuperAgents(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.toLowerCase().endsWith('.md')).sort()) {
    try {
      const text = readFileSync(join(dir, f), 'utf8');
      const info = superInfo(text);
      const a = info && parseAgent(text, f);
      if (a && !a.error) out.push({ name: a.name, description: a.description, tools: a.tools === '*' && !/^tools:/m.test(normalize(text)) ? '' : a.tools, ...info });
    } catch { /* archivo ilegible: se ignora */ }
  }
  return out;
}

const fileOf = (dir, name) => join(dir, `${name}.md`);
const readText = (dir, name) => { try { return readFileSync(fileOf(dir, name), 'utf8'); } catch { return null; } };
/** Contenido de los agentes elegidos; null si alguno no existe. */
export function readSources(dir, names) {
  if (!Array.isArray(names)) return null;
  const out = [];
  for (const n of names) {
    if (typeof n !== 'string' || !NAME_RE.test(n)) return null;
    const content = readText(dir, n);
    if (content == null) return null;
    out.push({ name: n, content });
  }
  return out;
}

/**
 * Crea o actualiza un super agente. Nunca pisa un agente que no sea un super agente.
 * Devuelve { ok, name, created } o { error, status }.
 */
export async function saveSuperAgent(dir, input, { update = false } = {}) {
  const sources = readSources(dir, input.sources);
  if (!sources) return { error: 'Alguno de los agentes elegidos no existe', status: 400 };
  const built = buildSuperAgent({ ...input, sources });
  if (built.error) return { error: built.error, status: 400 };
  const existing = readText(dir, built.name);
  if (existing != null && !superInfo(existing)) return { error: `Ya existe un agente llamado «${built.name}» que no es un super agente: elige otro nombre`, status: 409 };
  if (existing != null && !update) return { error: `Ya existe el super agente «${built.name}»: edítalo en vez de crearlo`, status: 409 };
  if (existing == null && update) return { error: 'No existe ese super agente', status: 404 };
  await mkdir(dir, { recursive: true });
  try { await writeFile(fileOf(dir, built.name), built.content, { flag: update ? 'w' : 'wx' }); } catch (e) {
    return e.code === 'EEXIST' ? { error: 'Apareció un archivo con ese nombre mientras guardabas', status: 409 } : { error: `No se pudo guardar: ${e.code || e.message}`, status: 500 };
  }
  return { ok: true, name: built.name, created: !update };
}

/** Borra un super agente (solo si lo es). */
export async function deleteSuperAgent(dir, name) {
  if (!NAME_RE.test(String(name))) return { error: 'Nombre inválido', status: 400 };
  const text = readText(dir, name);
  if (text == null) return { error: 'No existe ese agente', status: 404 };
  if (!superInfo(text)) return { error: 'Solo se pueden borrar super agentes desde aquí', status: 409 };
  await unlink(fileOf(dir, name));
  return { ok: true };
}
