import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, sep, isAbsolute, basename, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { config } from './config.js';
import { parseAgent } from './agents-io.js';

/** Destino «servidor» (modo infraestructura): `srv:nombre`. No es una carpeta: el agente no se conecta, solo planifica. */
export const isServerRef = (name) => typeof name === 'string' && name.startsWith('srv:');
/** Una misión puede operar varios servidores: `srv:uno+otro` («+» no está permitido en un nombre). */
export const serverNames = (ref) => (isServerRef(ref) ? ref.slice(4).split('+') : []);
/** Los servidores registrados de ese destino; null si no es un servidor, falta alguno o está repetido. */
export function findServers(ref, servers) {
  const names = serverNames(ref);
  const found = names.map((n) => servers.find((s) => s.name === n));
  return names.length && new Set(names).size === names.length && found.every(Boolean) ? found : null;
}
export const isExtraRoot = (name) => typeof name === 'string' && name.startsWith('@');
export const DOCS_PROJECT = '+Documentos';

// Carpetas que añades tú desde «¿Dónde?» (~Nombre): se puede trabajar en ellas como en un proyecto de htdocs.
let userFolders = () => [];
export const setUserFolders = (fn) => { userFolders = fn; };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const within = (parent, child) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/** Revisa una ruta escrita por ti. No vale una unidad entera, tu carpeta de usuario completa ni carpetas del sistema u ocultas. */
export function checkFolder(input, home = homedir()) {
  const raw = String(input ?? '').trim().replace(/^"(.*)"$/, '$1'); // «Copiar como ruta» de Windows la trae entre comillas
  if (!raw || !isAbsolute(raw) || /^[\\/]{2}/.test(raw)) return { error: 'Escribe la ruta completa de una carpeta de este equipo, p. ej. C:\\proyectos\\mi-app' };
  const path = resolve(raw);
  if (!isDir(path)) return { error: 'Esa carpeta no existe' };
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, join(home, 'AppData')].filter(Boolean);
  if (dirname(path) === path || within(path, home) || system.some((s) => within(s, path)) || path.split(sep).some((s) => s.startsWith('.'))) {
    return { error: 'Esa carpeta es demasiado amplia o del sistema: elige una carpeta de trabajo concreta' };
  }
  return { path, base: basename(path) };
}
export const isDocsRoot = (name) => name === DOCS_PROJECT;

/** Proyectos = subcarpetas de htdocs que parecen código (git, artisan o composer.json) + carpetas extra (@Nombre, solo lectura). */
export function listProjects(root = config.htdocs, extras = config.extraRoots, docs = config.docsRoot) {
  const out = [];
  if (docs && existsSync(docs)) out.push({ name: DOCS_PROJECT, path: docs, git: false, stack: 'carpeta nueva por tema', docs: true });
  for (const [name, path] of Object.entries(extras)) {
    if (existsSync(path)) out.push({ name, path, git: false, stack: 'solo lectura', extra: true });
  }
  for (const f of userFolders()) if (isDir(f.path)) out.push({ name: f.name, path: f.path, git: existsSync(join(f.path, '.git')), stack: 'carpeta tuya', mine: true });
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch { continue; }
    const git = existsSync(join(dir, '.git'));
    const laravel = existsSync(join(dir, 'artisan'));
    if (git || laravel || existsSync(join(dir, 'composer.json'))) {
      out.push({ name, path: dir, git, stack: laravel ? 'laravel' : 'php/otro' });
    }
  }
  const rank = (p) => (p.docs ? 1 : p.extra ? 2 : 0);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Resuelve un proyecto por nombre; rechaza cualquier cosa fuera de htdocs (path traversal). */
export function resolveProject(name, root = config.htdocs, extras = config.extraRoots, docs = config.docsRoot) {
  if (!name) return null;
  if (isDocsRoot(name)) return docs && existsSync(docs) && statSync(docs).isDirectory() ? resolve(docs) : null;
  if (isExtraRoot(name)) { // solo nombres exactos configurados; nunca subrutas
    const path = Object.hasOwn(extras, name) ? extras[name] : null;
    return path && existsSync(path) && statSync(path).isDirectory() ? resolve(path) : null;
  }
  if (name.startsWith('~')) { // solo las carpetas que añadiste, por su nombre exacto
    const f = userFolders().find((x) => x.name === name);
    return f && isDir(f.path) ? resolve(f.path) : null;
  }
  const dir = resolve(root, name);
  const base = resolve(root) + sep;
  if (!dir.startsWith(base)) return null;
  return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
}

/** Instrucciones de un agente (su archivo sin el encabezado ni comentarios); '' si no existe. */
export function agentInstructions(name, dir = config.agentsDir) {
  if (!existsSync(dir)) return '';
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const text = readFileSync(join(dir, f), 'utf8');
    const a = parseAgent(text, f);
    if ((a.error ? f.slice(0, -3) : a.name) === name) return text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  }
  return '';
}

export function listAgents(dir = config.agentsDir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const text = readFileSync(join(dir, f), 'utf8');
    const a = parseAgent(text, f); // entiende también descripciones YAML de varias líneas (description: |)
    if (!a.error) return { name: a.name, description: a.description, tools: a.tools === '*' && !/^tools:/m.test(text) ? '' : a.tools };
    const get = (k) => (text.match(new RegExp(`^${k}:\\s*"?(.*?)"?\\s*$`, 'm')) || [])[1] || '';
    return { name: get('name') || f.slice(0, -3), description: get('description'), tools: get('tools') };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
