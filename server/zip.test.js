import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZip, openZip } from './zip.js';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-zip-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const big = randomBytes(700_000); const text = Buffer.from('hola mundo '.repeat(50_000));
const src = (name, data) => { const f = join(tmp, name); writeFileSync(f, data); return f; };

for (const zip64 of [false, true]) test(`ida y vuelta${zip64 ? ' en formato ZIP64' : ''}: tildes, vacíos, binarios y fechas`, async () => {
  const file = join(tmp, `a${zip64}.zip`);
  const t = src('t.txt', text); const when = new Date(2025, 4, 6, 7, 8, 10); utimesSync(t, when, when);
  const z = await createZip(file, { zip64 });
  assert.equal(await z.addFile('año/señal ñ.txt', t), text.length);
  await z.addFile('año/foto.png', src('f', big)); await z.addFile('datos.bin', src('b', big)); await z.addFile('vacío.txt', src('v', ''));
  assert.equal(await z.addFile('nada', join(tmp, 'no-existe')), null);
  await z.addBuffer('info.json', Buffer.from('{}')); await z.finish(); await z.close();
  assert.ok(statSync(file).size < big.length * 2 + text.length / 10, 'el texto se comprime');
  const r = await openZip(file); const out = join(tmp, `out${zip64}`);
  assert.deepEqual(r.names, ['año/señal ñ.txt', 'año/foto.png', 'datos.bin', 'vacío.txt', 'info.json']);
  await r.extractAll(out); await r.close();
  assert.ok(readFileSync(join(out, 'año', 'señal ñ.txt')).equals(text));
  for (const f of ['año/foto.png', 'datos.bin']) assert.ok(readFileSync(join(out, f)).equals(big));
  assert.equal(statSync(join(out, 'vacío.txt')).size, 0);
  assert.equal(statSync(join(out, 'año', 'señal ñ.txt')).mtimeMs, when.getTime());
});

test('rechaza rutas que se salen, archivos cortados y contenido alterado', async () => {
  const file = join(tmp, 'mala.zip');
  const z = await createZip(file); await z.addBuffer('../fuera.txt', Buffer.from('x')); await z.finish(); await z.close();
  let r = await openZip(file); await assert.rejects(r.extractAll(join(tmp, 'dentro')), /no permitida/); await r.close();
  assert.equal(existsSync(join(tmp, 'fuera.txt')), false);
  const g = join(tmp, 'g.zip'); const y = await createZip(g); await y.addBuffer('a.png', big); await y.finish(); await y.close();
  const bytes = readFileSync(g);
  writeFileSync(g, bytes.subarray(0, -30)); await assert.rejects(openZip(g), /dañado|incompleto/);
  bytes[5000] ^= 1; writeFileSync(g, bytes);
  r = await openZip(g); await assert.rejects(r.read('a.png'), /dañado/); await r.close();
});
