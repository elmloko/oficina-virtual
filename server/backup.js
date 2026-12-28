// Copias de seguridad de la oficina: base de datos, adjuntos, archivos entregados, reuniones, agentes y claves (.env).
// Cada copia es un .zip completo (oficina-AAAA-MM-DD_HHMMSS.zip). Las de versiones anteriores son carpetas y también se restauran.
// No incluye los modelos de voz (se descargan solos).
// El .env va tal cual, sin cifrar: quien pueda leer la carpeta de copias puede leer las claves.
// Restaurar exige la base cerrada: se deja un encargo en data/ y se aplica al arrancar, tras guardar una copia del estado actual.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, statSync } from 'node:fs';
import { cp, copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createZip, openZip } from './zip.js';

const APP = 'oficina-virtual';
const NAME_RE = /^oficina-\d{4}-\d{2}-\d{2}_\d{6}$/;
const KEEP = { auto: 7, manual: 5, previa: 3 }; // cuántas se conservan de cada tipo
/** Ajustes que se conservan al restaurar: una copia vieja no debe volver a autorizar un celular que ya desvinculaste. */
const KEEP_SETTINGS = ['telegram_chats', 'telegram_edit', 'backup'];

/** Variables que son claves: solo estas vuelven al restaurar. Rutas, puertos y celulares autorizados se quedan como están. */
const KEY_VAR = /^(VAULT_|SERVER_PASS_|CUSTOM_LLM$)|KEY|TOKEN|SECRET|PASS|CLAVE/;

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const inside = (child, parent) => { const r = relative(resolve(parent), resolve(child)); return !r || (!r.startsWith('..') && !isAbsolute(r)); };

/** ¿La base está sana? Devuelve el número de misiones, o lanza un error. */
export function checkDb(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const r = db.prepare('PRAGMA quick_check').get();
    if (Object.values(r)[0] !== 'ok') throw new Error('la base de datos de la copia está dañada');
    return db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
  } finally { db.close(); }
}

/** Añade al .env actual las claves de la copia que falten; las que ya tienes no se tocan. Devuelve cuántas volvieron. */
function restoreKeys(from, to, env) {
  if (!to || !existsSync(from)) return 0;
  const parse = (text) => text.split(/\r?\n/).map((l) => [l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/), l]).filter(([m]) => m);
  const current = existsSync(to) ? readFileSync(to, 'utf8') : '';
  const have = new Set(parse(current).map(([m]) => m[1]));
  const back = parse(readFileSync(from, 'utf8')).filter(([m]) => m[2] && KEY_VAR.test(m[1]) && !have.has(m[1]));
  if (!back.length) return 0;
  const tmp = `${to}.tmp`;
  writeFileSync(tmp, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${back.map(([, l]) => l).join('\n')}\n`, { mode: 0o600 });
  renameSync(tmp, to);
  for (const [m] of back) env[m[1]] ??= m[2]; // el .env ya se leyó al arrancar
  return back.length;
}

/** Mete una carpeta en el .zip, archivo por archivo. Devuelve { files, bytes }. */
async function addTree(zip, from, name) {
  const out = { files: 0, bytes: 0 };
  let entries;
  try { entries = await readdir(from, { withFileTypes: true }); } catch { return out; } // la carpeta aún no existe
  for (const e of entries) {
    const [src, dst] = [join(from, e.name), `${name}/${e.name}`];
    if (e.isDirectory()) { const r = await addTree(zip, src, dst); out.files += r.files; out.bytes += r.bytes; continue; }
    if (!e.isFile()) continue;
    const bytes = await zip.addFile(dst, src);
    if (bytes === null) continue; // se borró mientras tanto
    out.files++; out.bytes += bytes;
  }
  return out;
}

async function withZip(file, fn) { const zip = await openZip(file); try { return await fn(zip); } finally { await zip.close(); } }

/** Copias que hay en una carpeta, la más reciente primero. Solo cuenta las que hizo la oficina y terminaron bien. */
export async function listBackups(dir) {
  let names;
  try { names = await readdir(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const zipped = name.endsWith('.zip');
    const id = zipped ? name.slice(0, -4) : name;
    if (!NAME_RE.test(id)) continue;
    const file = join(dir, name);
    try {
      const i = JSON.parse(zipped ? await withZip(file, (z) => z.read('info.json')) : readFileSync(join(file, 'info.json'), 'utf8'));
      // size: lo que ocupa en el disco; bytes: lo que ocupa sin comprimir
      if (i.app === APP) out.push({ id, file, zipped, at: i.at, kind: i.kind, tasks: i.tasks, files: i.files, bytes: i.bytes, size: zipped ? (await stat(file)).size : i.bytes, keys: i.keys === true });
    } catch { /* incompleta o ajena: no se toca */ }
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/** `paths`: { dbFile, envFile, dirs: { nombre: ruta } }. */
export async function makeBackup({ dir, paths, kind = 'auto', now = new Date() }) {
  await mkdir(dir, { recursive: true });
  const id = `oficina-${stamp(now)}`;
  const final = join(dir, `${id}.zip`);
  if (existsSync(final) || existsSync(join(dir, id))) throw new Error('Ya se hizo una copia en este mismo segundo');
  const tmp = join(dir, `.${id}.parcial`); // hasta que no está completa no cuenta como copia
  let zip;
  try {
    await mkdir(tmp);
    const src = new DatabaseSync(paths.dbFile, { readOnly: true });
    try { src.prepare('VACUUM INTO ?').run(join(tmp, 'oficina.db')); } finally { src.close(); } // foto coherente aunque la oficina esté trabajando
    const info = { app: APP, at: now.toISOString(), kind, tasks: checkDb(join(tmp, 'oficina.db')), files: 0, bytes: statSync(join(tmp, 'oficina.db')).size };
    zip = await createZip(join(tmp, 'copia.zip'));
    await zip.addFile('oficina.db', join(tmp, 'oficina.db'));
    for (const [name, from] of Object.entries(paths.dirs)) {
      const r = await addTree(zip, from, name);
      info.files += r.files; info.bytes += r.bytes;
    }
    info.keys = !!paths.envFile && existsSync(paths.envFile);
    if (info.keys) await zip.addFile('.env', paths.envFile);
    await zip.addBuffer('info.json', Buffer.from(JSON.stringify(info, null, 2)), now);
    await zip.finish(); await zip.close(); zip = null;
    await rename(join(tmp, 'copia.zip'), final);
    await rm(tmp, { recursive: true, force: true }).catch(() => {}); // la copia ya está completa
    for (const old of (await listBackups(dir)).filter((b) => b.kind === kind).slice(KEEP[kind] ?? 5)) await rm(old.file, { recursive: true, force: true });
    return { id, ...info };
  } catch (e) { await zip?.close().catch(() => {}); await rm(tmp, { recursive: true, force: true }).catch(() => {}); throw e; }
}

const orderFile = (paths) => join(dirname(paths.dbFile), 'restaurar.json');

/** Se llama al arrancar, antes de abrir la base. Devuelve null, { ok, id, previous, keys } o { ok: false, error } (nada cambió). */
export async function applyRestore(paths, env = process.env) {
  const order = orderFile(paths);
  if (!existsSync(order)) return null;
  const unpacked = `${paths.dbFile}.copia`; // aquí se descomprime la copia mientras se restaura
  let job;
  try {
    job = JSON.parse(readFileSync(order, 'utf8'));
    rmSync(order, { force: true }); // un solo intento: si falla, la oficina arranca con lo que tenía
    if (!NAME_RE.test(job.id)) throw new Error('encargo inválido');
    let from = join(job.dir, job.id);
    if (existsSync(`${from}.zip`)) { // se descomprime y comprueba entera antes de tocar nada
      await rm(unpacked, { recursive: true, force: true });
      await withZip(`${from}.zip`, (z) => z.extractAll(unpacked));
      from = unpacked;
    }
    const next = `${paths.dbFile}.restaurar`;
    await copyFile(join(from, 'oficina.db'), next);
    checkDb(next);
    const previous = existsSync(paths.dbFile) ? await makeBackup({ dir: job.dir, paths, kind: 'previa' }) : null;
    if (previous) { // conserva los ajustes de seguridad actuales
      const [cur, fresh] = [new DatabaseSync(paths.dbFile, { readOnly: true }), new DatabaseSync(next)];
      try {
        for (const k of KEEP_SETTINGS) {
          const row = cur.prepare('SELECT value FROM settings WHERE key = ?').get(k);
          if (row) fresh.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, row.value);
          else fresh.prepare('DELETE FROM settings WHERE key = ?').run(k);
        }
      } finally { cur.close(); fresh.close(); }
    }
    for (const [name, to] of Object.entries(paths.dirs)) {
      // tus agentes actuales no se pisan: solo vuelven los que falten
      if (existsSync(join(from, name))) await cp(join(from, name), to, { recursive: true, force: name !== 'agentes', preserveTimestamps: true });
    }
    const keys = restoreKeys(join(from, '.env'), paths.envFile, env);
    for (const s of ['-wal', '-shm']) rmSync(`${paths.dbFile}${s}`, { force: true });
    renameSync(next, paths.dbFile);
    return { ok: true, id: job.id, previous: previous?.id ?? null, keys };
  } catch (e) {
    rmSync(order, { force: true }); rmSync(`${paths.dbFile}.restaurar`, { force: true });
    return { ok: false, id: job?.id ?? null, error: e.message };
  } finally { await rm(unpacked, { recursive: true, force: true }).catch(() => {}); }
}

/** Servicio: las copias que pidas y, solo si lo enciendes, una al día mientras la oficina esté abierta. */
export function createBackups({ db, paths, defaultDir, logger, onChange = () => {}, now = () => new Date() }) {
  let running = null;
  let lastError = null;
  const settings = () => { const s = db.backupSettings(); return { dir: s.dir || defaultDir, auto: s.auto === true }; };

  function run(kind) {
    return running ??= (async () => {
      try {
        const b = await makeBackup({ dir: settings().dir, paths, kind, now: now() });
        lastError = null;
        db.audit('backup.create', null, `${b.id} (${kind})`);
        logger.info(`Copia de seguridad hecha: ${b.id} (${b.tasks} misiones, ${b.files} archivos)`);
        return b;
      } catch (e) { lastError = e.message; logger.error(`No se pudo hacer la copia de seguridad: ${e.message}`); throw e; } finally { running = null; onChange(); }
    })();
  }
  /** Hace la copia automática si hoy todavía no hay ninguna. */
  async function tick() {
    const s = settings();
    if (!s.auto || running) return null;
    const day = stamp(now()).slice(0, 10);
    if ((await listBackups(s.dir)).some((b) => b.kind === 'auto' && b.id.startsWith(`oficina-${day}`))) return null;
    return run('auto').catch(() => null);
  }
  async function setSettings({ dir, auto }) {
    const next = { ...db.backupSettings() };
    if (auto !== undefined) { if (typeof auto !== 'boolean') throw new Error('auto debe ser true o false'); next.auto = auto; }
    if (dir !== undefined) {
      if (typeof dir !== 'string' || !isAbsolute(dir.trim())) throw new Error('Escribe la ruta completa de una carpeta, por ejemplo D:\\Respaldos\\oficina');
      const to = resolve(dir.trim());
      if (Object.values(paths.dirs).some((d) => inside(to, d) || inside(d, to))) throw new Error('Esa carpeta es parte de lo que se copia: elige otra');
      try { await mkdir(to, { recursive: true }); const probe = join(to, `.prueba-${process.pid}`); await writeFile(probe, ''); await rm(probe); } catch (e) { throw new Error(`No se puede escribir en esa carpeta (${e.code ?? e.message})`); }
      next.dir = to;
    }
    db.setBackupSettings(next);
    db.audit('backup.settings', null, `${next.auto ? 'diarias' : 'solo a pedido'} · ${next.dir || defaultDir}`);
    onChange();
  }
  /** Deja encargada la restauración; se aplica en el siguiente arranque. */
  async function order(id) {
    const { dir } = settings();
    const b = (await listBackups(dir)).find((x) => x.id === id);
    if (!b) throw new Error('Esa copia ya no existe');
    if (b.zipped) {
      const probe = `${paths.dbFile}.revisar`;
      try { await withZip(b.file, (z) => z.extract('oficina.db', probe)); checkDb(probe); } finally { await rm(probe, { force: true }); }
    } else checkDb(join(b.file, 'oficina.db'));
    mkdirSync(dirname(orderFile(paths)), { recursive: true });
    writeFileSync(orderFile(paths), JSON.stringify({ dir, id }));
    db.audit('backup.restore', null, id);
  }
  const status = async () => { const s = settings(); return { ...s, default_dir: defaultDir, running: !!running, last_error: lastError, list: await listBackups(s.dir) }; };
  return { run, tick, setSettings, order, status };
}
