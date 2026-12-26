// Texto de una reunión: agrupar frases por turno, nombres y exportación. Sin DOM, para poder probarlo en Node.

export const speakerName = (m, n) => m.names?.[n] || `Persona ${n}`;

export function clock(sec) {
  const s = Math.max(0, Math.floor(sec)); const p = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
}

/** Une las frases seguidas de la misma persona en un turno. */
export function turns(lines) {
  const out = [];
  for (const l of [...lines].sort((a, b) => a.start - b.start || a.id - b.id)) {
    const last = out.at(-1);
    if (last?.speaker === l.speaker) last.lines.push(l); else out.push({ speaker: l.speaker, start: l.start, lines: [l] });
  }
  return out;
}

/** Frase que se estaba diciendo en ese segundo (o la última antes de él); undefined si aún no había empezado nadie. */
export const lineAt = (lines, t) => lines.reduce((best, l) => (l.start <= t && (!best || l.start >= best.start) ? l : best), undefined);

/** Tramos de voz para la línea de tiempo: [{ speaker, start, end }], uniendo los que van casi pegados. */
export function spans(lines, gap = 1) {
  const out = []; const last = new Map();
  for (const l of [...lines].sort((a, b) => a.start - b.start)) {
    const p = last.get(l.speaker);
    if (p && l.start - p.end <= gap) p.end = Math.max(p.end, l.end); else { const s = { speaker: l.speaker, start: l.start, end: l.end }; out.push(s); last.set(l.speaker, s); }
  }
  return out;
}

/** Tareas sin hacer de todas las reuniones, de la más reciente a la más antigua: [{ meeting, task }]. */
export const pendingTasks = (meetings) => [...meetings].sort((a, b) => b.id - a.id).flatMap((meeting) => meeting.tasks.filter((t) => !t.hecha).map((task) => ({ meeting, task })));

/** Encargo para un agente de la oficina a partir de una tarea. Lleva solo la tarea y el resumen, no la transcripción. */
export function taskMission(m, t) {
  const about = [t.responsable && `Responsable: ${withNames(m, t.responsable)}`, t.fecha && `Para: ${t.fecha}`].filter(Boolean).join(' · ');
  return { title: withNames(m, t.texto).slice(0, 120), description: [withNames(m, t.texto), about, `Sale de la reunión «${m.title}».${m.digest ? ` Resumen: ${withNames(m, m.digest.resumen)}` : ''}`].filter(Boolean).join('\n\n') };
}

/** Cuánto habló cada persona, en segundos, por orden de número. */
export function talkTime(lines) {
  const t = new Map();
  for (const l of lines) t.set(l.speaker, (t.get(l.speaker) ?? 0) + l.end - l.start);
  return [...t].sort((a, b) => a[0] - b[0]);
}

/** Secciones de las notas de la IA, en el orden en que se muestran. */
export const NOTE_SECTIONS = [['importante', 'Importante, no olvidar'], ['decisiones', 'Decisiones'], ['pendientes', 'Queda pendiente'], ['temas', 'Temas tratados']];
/** Apartados con contenido, listos para mostrar: primero los propios del tipo de reunión y luego los de siempre: [[título, puntos]]. */
export const noteSections = (digest) => [...(digest?.extra ?? []).map((x) => [x.titulo, x.puntos]), ...NOTE_SECTIONS.map(([k, title]) => [title, digest?.[k] ?? []])].filter(([, items]) => items.length);
/** Si las notas dicen «Persona 2» y después le pusiste nombre, se muestra el nombre. */
export const withNames = (m, text) => String(text ?? '').replace(/\bPersona (\d+)\b/g, (_, n) => speakerName(m, n));

const taskLine = (m, t) => `- [${t.hecha ? 'x' : ' '}] ${withNames(m, t.texto)}${t.responsable ? ` — **${withNames(m, t.responsable)}**` : ''}${t.fecha ? ` (${t.fecha})` : ''}${t.t != null ? ` · ${clock(t.t)}` : ''}`;
/** Resumen, tareas, secciones y apuntes propios en Markdown (sin la transcripción). */
export function notesToMarkdown(m) {
  const out = [];
  if (m.digest) out.push('## Resumen', '', withNames(m, m.digest.resumen), '');
  if (m.tasks?.length) out.push('## Tareas', '', ...m.tasks.map((t) => taskLine(m, t)), '');
  for (const [title, items] of noteSections(m.digest)) out.push(`## ${title}`, '', ...items.map((x) => `- ${withNames(m, x.texto)}${x.t != null ? ` · ${clock(x.t)}` : ''}`), '');
  if (m.notes?.trim()) out.push('## Mis apuntes', '', m.notes.trim(), '');
  return out.join('\n');
}

/** Separa las citas [#12 03:45] del texto: [{ text } | { id, t }]. Admite varias en un mismo corchete; sin minuto, t es null. */
export function splitCitations(text) {
  const out = []; let last = 0;
  for (const m of text.matchAll(/\[(#\d+[^\]\n]{0,120})\]/g)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    let id = null;
    for (const x of m[1].matchAll(/#(\d+)(?:\s+(\d{1,3}(?::\d{2}){1,2}))?|(\d{1,3}(?::\d{2}){1,2})/g)) { // «#12 03:45, 05:10»: la segunda hora es de la misma reunión
      id = x[1] ? Number(x[1]) : id; const time = x[2] ?? x[3];
      out.push({ id, t: time ? time.split(':').reduce((s, p) => s * 60 + Number(p), 0) : null });
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Idiomas que reconoce la transcripción (Parakeet v3): cualquier otro que proponga el detector es un error. */
const SPOKEN = new Set('bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk'.split(' '));
/** Idioma de una frase según el detector ([{ detectedLanguage, confidence }]); si hay duda (palabras sueltas), el que se venía hablando. */
export function pickLanguage(results, text, before) {
  const best = results.find((r) => SPOKEN.has(r.detectedLanguage));
  const words = text.trim().split(/\s+/).length;
  if (best && best.confidence >= (words < 3 && before ? 0.9 : 0.6)) return best.detectedLanguage;
  return before ?? best?.detectedLanguage ?? 'es';
}
/** Traducción de un turno, o '' si no hacía falta traducir nada. */
export const turnTranslation = (t) => (t.lines.some((l) => l.tr) ? t.lines.map((l) => l.tr || l.text).join(' ') : '');

export const meetingToText = (m) => turns(m.lines).map((t) => `[${clock(t.start)}] ${speakerName(m, t.speaker)}: ${t.lines.map((l) => l.text).join(' ')}${turnTranslation(t) && `\n    → ${turnTranslation(t)}`}`).join('\n');

export function meetingToMarkdown(m) {
  const date = new Date(`${m.created_at.replace(' ', 'T')}Z`);
  return [`# ${m.title}`, '', `- **Fecha:** ${date.toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })}`, `- **Duración:** ${clock(m.duration)}`,
    `- **Participantes:** ${talkTime(m.lines).map(([n, s]) => `${speakerName(m, n)} (${clock(s)})`).join(', ') || '—'}`, '', ...(notesToMarkdown(m) ? [notesToMarkdown(m)] : []), '## Transcripción', '',
    ...turns(m.lines).flatMap((t) => [`**${speakerName(m, t.speaker)}** · ${clock(t.start)}`, '', t.lines.map((l) => l.text).join(' '), '', ...(turnTranslation(t) ? [`> ${turnTranslation(t)}`, ''] : [])]),
  ].join('\n');
}
