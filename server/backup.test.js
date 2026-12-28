import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from './db.js';
import { openZip } from './zip.js';
import { applyRestore, createBackups, listBackups, makeBackup } from './backup.js';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-bk-'));
const open = [];
after(() => { for (const d of open) try { d.raw.close(); } catch { /* ya cerrada */ } rmSync(tmp, { recursive: true, force: true }); });
const quiet = { info() {}, warn() {}, error() {} };

function office(name) {
  const root = join(tmp, name); const data = join(root, 'data');
  const paths = { dbFile: join(data, 'oficina.db'), dirs: { entregas: join(data, 'entregas'), adjuntos: join(data, 'adjuntos'), agentes: join(root, 'agentes') } };
  mkdirSync(join(paths.dirs.entregas, '1'), { recursive: true }); mkdirSync(paths.dirs.agentes);
  writeFileSync(join(paths.dirs.entregas, '1', '1.txt'), 'uno'); writeFileSync(join(paths.dirs.agentes, 'a.md'), 'agente original');
  const db = openDb(paths.dbFile); open.push(db);
  return { root, paths, db, dir: join(root, 'copias') };
}
const mission = (db, title) => db.createTask({ title, agent: 'x' });
const inZip = async (dir, id, name) => { const z = await openZip(join(dir, `${id}.zip`)); try { return (await z.read(name)).toString(); } finally { await z.close(); } };
const at = (day, h = 10) => new Date(2026, 0, day, h, 0, 0);

test('copia con la base abierta en un .zip y conserva solo 7 automáticas', async () => {
  const o = office('uno');
  mission(o.db, 'M1');
  for (let d = 1; d <= 9; d++) await makeBackup({ dir: o.dir, paths: o.paths, kind: 'auto', now: at(d) });
  await makeBackup({ dir: o.dir, paths: o.paths, kind: 'manual', now: at(1, 5) });
  mkdirSync(join(o.dir, 'mis-fotos')); mkdirSync(join(o.dir, 'oficina-2020-01-01_000000')); // ajenas: jamás se tocan
  await makeBackup({ dir: o.dir, paths: o.paths, kind: 'auto', now: at(10) });
  const list = await listBackups(o.dir);
  assert.equal(list.filter((b) => b.kind === 'auto').length, 7);
  assert.equal(list.filter((b) => b.kind === 'manual').length, 1);
  assert.equal(list[0].id, 'oficina-2026-01-10_100000');
  assert.equal(list[0].tasks, 1);
  assert.ok(existsSync(join(o.dir, 'mis-fotos')) && existsSync(join(o.dir, 'oficina-2020-01-01_000000')));
  assert.equal(await inZip(o.dir, list[0].id, 'entregas/1/1.txt'), 'uno');
  assert.equal(list[0].size, statSync(join(o.dir, `${list[0].id}.zip`)).size);
  assert.ok(list[0].size < list[0].bytes / 2, 'ocupa menos que el original');
  assert.equal(readdirSync(o.dir).filter((n) => n.startsWith('.')).length, 0, 'no quedan temporales');
  writeFileSync(join(o.paths.dirs.entregas, '1', '1.txt'), 'cambiado');
  assert.equal(await inZip(o.dir, list[0].id, 'entregas/1/1.txt'), 'uno', 'cambiar el original no altera la copia');
});

test('si falla a mitad no deja una copia a medias', async () => {
  const o = office('dos'); const bad = { ...o.paths, dbFile: join(o.root, 'no-existe.db') };
  await assert.rejects(makeBackup({ dir: o.dir, paths: bad }));
  assert.deepEqual(readdirSync(o.dir), []);
});

test('restaurar: vuelve lo de antes, guarda lo actual y no revive celulares desvinculados ni pisa agentes', async () => {
  const o = office('tres');
  mission(o.db, 'vieja'); o.db.setTelegramChats([{ id: '7', name: 'robado', at: 'x' }]);
  const svc = createBackups({ db: o.db, paths: o.paths, defaultDir: o.dir, logger: quiet, now: () => at(1) });
  const b = await svc.run('manual');
  o.db.setTelegramChats([]); mission(o.db, 'nueva'); // después de la copia
  rmSync(join(o.paths.dirs.entregas, '1', '1.txt')); writeFileSync(join(o.paths.dirs.agentes, 'a.md'), 'agente mejorado');
  await assert.rejects(svc.order('oficina-2020-01-01_000000'), /ya no existe/);
  assert.equal(await applyRestore(o.paths), null, 'sin encargo no hace nada');
  await svc.order(b.id);
  o.db.raw.close();
  const r = await applyRestore(o.paths);
  assert.equal(r.ok, true, r.error);
  const db = openDb(o.paths.dbFile); open.push(db);
  assert.deepEqual(db.listTasks().map((t) => t.title), ['vieja']);
  assert.deepEqual(db.telegramChats(), []);
  assert.equal(readFileSync(join(o.paths.dirs.entregas, '1', '1.txt'), 'utf8'), 'uno');
  assert.equal(readFileSync(join(o.paths.dirs.agentes, 'a.md'), 'utf8'), 'agente mejorado');
  assert.equal((await listBackups(o.dir)).find((x) => x.id === r.previous).tasks, 2, 'lo de antes de restaurar queda a salvo');
  assert.equal(await applyRestore(o.paths), null, 'no se repite en el siguiente arranque');
});

test('las claves van en la copia y al restaurar solo vuelven las que faltan', async () => {
  const o = office('claves'); const envFile = join(o.root, '.env'); const paths = { ...o.paths, envFile };
  assert.equal((await makeBackup({ dir: o.dir, paths, kind: 'manual', now: at(1) })).keys, false, 'sin .env también se copia');
  writeFileSync(envFile, '# mías\nPORT=4000\nGROQ_API_KEY=vieja\nSERVER_PASS_WEB=b64:abc\nTELEGRAM_ALLOWED_CHATS=7\n');
  const b = await makeBackup({ dir: o.dir, paths, kind: 'manual', now: at(2) });
  assert.equal(await inZip(o.dir, b.id, '.env'), readFileSync(envFile, 'utf8'));
  assert.deepEqual((await listBackups(o.dir)).map((x) => x.keys), [true, false]);
  o.db.raw.close();
  const restore = () => { writeFileSync(join(o.root, 'data', 'restaurar.json'), JSON.stringify({ dir: o.dir, id: b.id })); return applyRestore(paths, env); };
  const env = {}; writeFileSync(envFile, 'GROQ_API_KEY=nueva');
  let r = await restore(); assert.equal(r.ok, true, r.error); assert.equal(r.keys, 1);
  assert.equal(readFileSync(envFile, 'utf8'), 'GROQ_API_KEY=nueva\nSERVER_PASS_WEB=b64:abc\n');
  assert.deepEqual(env, { SERVER_PASS_WEB: 'b64:abc' });
  rmSync(envFile); await new Promise((ok) => setTimeout(ok, 1100)); // la copia previa lleva la hora en el nombre
  r = await restore(); assert.equal(r.ok, true, r.error); assert.equal(r.keys, 2);
  assert.equal(readFileSync(envFile, 'utf8'), 'GROQ_API_KEY=vieja\nSERVER_PASS_WEB=b64:abc\n');
});

test('una copia dañada no toca nada', async () => {
  const o = office('cuatro'); mission(o.db, 'actual');
  const b = await makeBackup({ dir: o.dir, paths: o.paths, kind: 'manual' });
  const file = join(o.dir, `${b.id}.zip`); const bytes = readFileSync(file);
  bytes.fill(0, 2000, 2200); writeFileSync(file, bytes); // el índice sigue bien: se detecta al descomprimir
  const svc = createBackups({ db: o.db, paths: o.paths, defaultDir: o.dir, logger: quiet });
  await assert.rejects(svc.order(b.id));
  writeFileSync(join(o.root, 'data', 'restaurar.json'), JSON.stringify({ dir: o.dir, id: b.id }));
  o.db.raw.close();
  assert.equal((await applyRestore(o.paths)).ok, false);
  assert.deepEqual(readdirSync(join(o.root, 'data')).filter((n) => /copia|revisar|restaurar/.test(n)), [], 'no quedan temporales');
  const db = openDb(o.paths.dbFile); open.push(db);
  assert.deepEqual(db.listTasks().map((t) => t.title), ['actual']);
});

test('las copias en carpeta de versiones anteriores se listan, se restauran y se renuevan', async () => {
  const o = office('antigua'); mission(o.db, 'vieja');
  const b = await makeBackup({ dir: o.dir, paths: o.paths, kind: 'manual', now: at(1) });
  const zip = await openZip(join(o.dir, `${b.id}.zip`)); await zip.extractAll(join(o.dir, b.id)); await zip.close();
  rmSync(join(o.dir, `${b.id}.zip`));
  mission(o.db, 'nueva');
  const svc = createBackups({ db: o.db, paths: o.paths, defaultDir: o.dir, logger: quiet });
  assert.deepEqual((await svc.status()).list.map((x) => [x.id, x.zipped]), [[b.id, false]]);
  await svc.order(b.id); o.db.raw.close();
  const r = await applyRestore(o.paths); assert.equal(r.ok, true, r.error);
  const db = openDb(o.paths.dbFile); open.push(db);
  assert.deepEqual(db.listTasks().map((t) => t.title), ['vieja']);
  for (let d = 2; d <= 6; d++) await makeBackup({ dir: o.dir, paths: o.paths, kind: 'manual', now: at(d) });
  assert.equal(existsSync(join(o.dir, b.id)), false, 'cuenta para el límite de 5');
});

test('automática: apagada de fábrica; encendida, una al día y valida la carpeta', async () => {
  const o = office('cinco'); let t = at(1); const errors = [];
  const svc = createBackups({ db: o.db, paths: o.paths, defaultDir: o.dir, logger: { ...quiet, error: (m) => errors.push(m) }, now: () => t });
  assert.equal(await svc.tick(), null, 'sin encenderla no copia sola'); assert.equal((await svc.status()).auto, false);
  await svc.setSettings({ auto: true }); assert.ok(await svc.tick()); t = at(1, 20);
  assert.equal(await svc.tick(), null);
  t = at(2); await svc.setSettings({ auto: false }); assert.equal(await svc.tick(), null);
  await svc.setSettings({ auto: true }); assert.ok(await svc.tick());
  await assert.rejects(svc.setSettings({ dir: 'relativa' }), /ruta completa/);
  await assert.rejects(svc.setSettings({ dir: join(o.paths.dirs.entregas, 'x') }), /parte de lo que se copia/);
  await assert.rejects(svc.setSettings({ dir: o.root }), /parte de lo que se copia/);
  await svc.setSettings({ dir: join(o.root, 'otra') });
  assert.equal((await svc.status()).list.length, 0);
  rmSync(join(o.root, 'otra'), { recursive: true }); writeFileSync(join(o.root, 'otra'), 'ahora es un archivo');
  await assert.rejects(svc.run('manual')); assert.ok((await svc.status()).last_error); assert.equal(errors.length, 1);
});
