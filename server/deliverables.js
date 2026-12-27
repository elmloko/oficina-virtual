// Archivos que entregan los agentes. La oficina guarda una copia de cada uno (<dir>/<misión>/<id>.<ext>) para mostrarlo
// en el chat y en la vista «Archivos», aunque después se mueva la carpeta original o se retire la copia de git.
// Llegan por tres caminos: escritos en la respuesta (cualquier motor), guardados en la carpeta de la misión,
// o creados en el proyecto por un agente que edita.
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, isAbsolute, relative } from 'node:path';
import { cleanName, extOf, fileFor, readStored } from './attachments.js';

export const MAX_DELIVERABLE_BYTES = 50 * 1024 * 1024;
export const MAX_PER_RUN = 40;
const PROMPT_FILE_CHARS = 12_000;
const PROMPT_TOTAL_CHARS = 40_000;

const TYPES = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' },
  video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' },
  audio: { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' },
  web: { html: 'text/html', htm: 'text/html' },
  doc: { pdf: 'application/pdf', md: 'text/markdown', txt: 'text/plain', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', srt: 'text/plain', vtt: 'text/vtt' },
  data: { csv: 'text/csv', json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xml: 'text/xml' },
};
const BY_EXT = new Map(Object.entries(TYPES).flatMap(([kind, m]) => Object.entries(m).map(([ext, mime]) => [ext, { kind, mime }])));
const TEXT_EXT = new Set(['svg', 'html', 'htm', 'md', 'txt', 'srt', 'vtt', 'csv', 'json', 'xml', 'css', 'js', 'ts', 'php', 'py', 'sql', 'yml', 'yaml', 'sh', 'ps1', 'bat', 'ini', 'log', 'jsx', 'tsx', 'vue', 'java', 'cs']);

/** Tipo de un archivo por su extensión: { kind: image|video|audio|web|doc|data|other, mime }. */
export const typeOf = (name) => BY_EXT.get(extOf(name)) ?? { kind: 'other', mime: TEXT_EXT.has(extOf(name)) ? 'text/plain' : 'application/octet-stream' };
export const isText = (name) => TEXT_EXT.has(extOf(name));
/** Pieza para ver o abrir (no código fuente): lo que interesa aunque el archivo ya existiera y solo se haya modificado. */
export const isDocument = (name) => typeOf(name).kind !== 'other';

/** Archivos que nunca se copian: ocultos (.env, .git…), claves y certificados. */
export const isPrivate = (path) => /(^|[\\/])\.[^\\/.]/.test(path) || /\.(env|pem|key|ppk|pfx|p12|kdbx)$/i.test(path) || /(^|[\\/])id_(rsa|ed25519|ecdsa)/i.test(path);

// ---------- entrega dentro de la respuesta ----------
const BLOCK_RE = /^[ \t]*<<<[ \t]*ARCHIVO:?[ \t]+([^\r\n]+)\r?\n([\s\S]*?)\r?\n?[ \t]*ARCHIVO>>>[ \t]*$/gm;
/** Algunos modelos envuelven el contenido en un bloque de código: se quita (salvo en Markdown, donde puede ser contenido). */
const unfence = (name, text) => (/^mdx?$/.test(extOf(name)) ? text : /^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text)?.[1] ?? text);

/** Separa los archivos escritos en la respuesta. Devuelve { text: respuesta con «📎 nombre» en su lugar, files: [{ name, content }] }. */
export function parseDeliveries(raw) {
  const files = [];
  const text = String(raw ?? '').replace(BLOCK_RE, (whole, rawName, content) => {
    const name = cleanName(rawName.replace(/[`*"«»>]+/g, ''));
    if (!name || !isText(name) || !content.trim()) return whole; // sin nombre útil o vacío: se deja tal cual para que se vea
    files.push({ name, content: unfence(name, content) });
    return `📎 **${name}**`;
  });
  if (!files.length) return { text: String(raw ?? ''), files };
  return { text: text.replace(/^```[^\n]*\n((?:📎 [^\n]*\n)+)```[ \t]*$/gm, '$1').replace(/\n{3,}/g, '\n\n').trim(), files };
}

/** Instrucciones para el agente. `writes`: puede guardar archivos en disco (la oficina los recoge sola). */
export const deliveryPrompt = (writes) => [
  '--- Entrega de archivos ---',
  ...(writes ? ['Los archivos nuevos que guardes en tu carpeta de trabajo se le muestran solos al usuario en el chat y en «Archivos»; en tu respuesta di su nombre y para qué sirven.'] : []),
  `${writes ? 'Si no puedes guardar un archivo' : 'Si te piden un archivo, o el resultado es una pieza que se usa como archivo (HTML, SVG, CSV, guion, calendario, subtítulos…)'}, escríbelo COMPLETO en tu respuesta con este formato exacto, sin meterlo en un bloque de código:`,
  '<<<ARCHIVO nombre-claro.ext', '(contenido íntegro del archivo)', 'ARCHIVO>>>',
  'La oficina lo guarda y lo muestra; fuera del bloque solo menciónalo y no repitas su contenido. Así solo se entregan archivos de texto (md, txt, csv, json, html, svg, srt, css, js…), no PNG, JPG, MP4, PDF ni Office: nunca digas que creaste uno de esos si el archivo no existe. Si solo te piden una respuesta, no crees archivos.',
].join('\n');

// ---------- archivos en disco ----------
/** Rutas que el agente menciona en su respuesta: entre comillas invertidas, en enlaces o absolutas. */
export function mentionedPaths(text, cwd) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/`([^`\r\n]{3,300})`|\]\(([^)\r\n]{3,300})\)|((?:[A-Za-z]:[\\/]|\/)[^\s`"'<>|*?()]{3,300})/g)) {
    const raw = (m[1] ?? m[2] ?? m[3]).trim().replace(/^file:\/\/\/?/i, '').replace(/[.,;:]+$/, '');
    if (!extOf(raw) || /^https?:/i.test(raw)) continue;
    out.add(isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw));
  }
  return [...out];
}

/** Lee un archivo del disco para guardarlo. Devuelve { buf } o { skip: motivo } (null si no hay que decir nada). */
export function readForDelivery(path) {
  let st;
  try { st = statSync(path); } catch { return { skip: null }; }
  if (!st.isFile() || !st.size) return { skip: null };
  if (st.size > MAX_DELIVERABLE_BYTES) return { skip: `pesa más de ${MAX_DELIVERABLE_BYTES / 1024 / 1024} MB` };
  try { return { buf: readFileSync(path) }; } catch (e) { return { skip: `no se pudo leer (${e.code ?? e.message})` }; }
}
/** ¿Es un archivo escrito desde `since`? (lo que el agente solo menciona puede ser antiguo y no suyo). */
export const changedSince = (path, since) => { try { const st = statSync(path); return st.isFile() && st.mtimeMs >= since; } catch { return false; } };
export const sha = (buf) => createHash('sha256').update(buf).digest('hex');
/** Nombre para mostrar: relativo a la carpeta de trabajo si está dentro. */
export const showName = (path, cwd) => { const r = cwd ? relative(cwd, path) : ''; return (r && !r.startsWith('..') && !isAbsolute(r) ? r : path.split(/[\\/]/).pop()).replaceAll('\\', '/'); };

/** Deja solo la última versión de cada archivo (por nombre dentro de su misión). */
export const latest = (rows) => { const m = new Map(); for (const r of rows) { const k = `${r.task_id}/${r.name}`; if (!m.has(k) || r.id > m.get(k).id) m.set(k, r); } return [...m.values()]; };

/** Archivos ya entregados, para que el agente (u otro que sigue su trabajo) pueda corregirlos: la respuesta anterior no lleva su contenido. */
export async function deliveredSection(root, rows, title) {
  if (!rows.length) return '';
  const lines = [`--- ${title} ---`];
  let budget = PROMPT_TOTAL_CHARS;
  for (const f of latest(rows)) {
    if (!isText(f.name) || budget <= 0) { lines.push(`- «${f.name}» (${f.mime}, ${f.size} bytes): copia en ${fileFor(root, f)}`); continue; }
    let text;
    try { text = (await readStored(root, f)).toString('utf8'); } catch { continue; }
    const cut = text.slice(0, Math.min(PROMPT_FILE_CHARS, budget));
    budget -= cut.length;
    lines.push(`<<<ARCHIVO ${f.name}`, cut, `ARCHIVO>>>${cut.length < text.length ? ` (recortado: completo en ${fileFor(root, f)})` : ''}`);
  }
  return lines.join('\n');
}

// ---------- servirlos al navegador ----------
/** Cabeceras para ver un archivo sin que pueda ejecutar nada en la web de la oficina: nada de scripts, y las páginas quedan aisladas. */
export function viewHeaders(f, download = false) {
  const { kind, mime } = typeOf(f.name);
  const plain = kind !== 'web' && kind !== 'image' && isText(f.name);
  const inline = !download && (plain || ['image', 'video', 'audio', 'web'].includes(kind) || mime === 'application/pdf');
  const base = f.name.split('/').pop();
  return {
    'Content-Type': !inline ? 'application/octet-stream' : plain ? 'text/plain; charset=utf-8' : mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(base)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes',
    'Content-Security-Policy': mime === 'application/pdf' ? "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'" // el visor de PDF del navegador no abre dentro de un sandbox
      : `default-src 'none'; style-src 'unsafe-inline'${kind === 'web' ? ' https:' : ''}; img-src data:${kind === 'web' ? ' https:' : ''}; font-src data:${kind === 'web' ? ' https:' : ''}; frame-ancestors 'self'; sandbox`,
  };
}

/** Cabecera Range (`bytes=a-b`) → { start, end }, null si no hay, o 'bad' si no es válida. Sin esto no se puede adelantar un video. */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return 'bad';
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'bad' : { start, end };
}
