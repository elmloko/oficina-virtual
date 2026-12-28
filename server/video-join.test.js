// Unir videos: órdenes de ffmpeg, validación de la API y, si hay ffmpeg en este equipo, una unión de verdad.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-unir-'));
mkdirSync(join(tmp, 'agents')); mkdirSync(join(tmp, 'htdocs'));
writeFileSync(join(tmp, 'agents', 'docs.md'), '---\nname: docs\ndescription: "docs"\n---\nx\n');
process.env.HTDOCS_ROOT = join(tmp, 'htdocs'); process.env.AGENTS_DIR = join(tmp, 'agents');
const { openDb } = await import('./db.js');
const { createApp } = await import('./index.js');
const { config } = await import('./config.js');
const { codexConfigModel, createProbe } = await import('./system.js');
const { joinVideos, joinArgs, parseInfo } = await import('./video-join.js');
const { clipsOf } = await import('../public/files-ui.js');
after(() => rmSync(tmp, { recursive: true, force: true }));

test('parseInfo y joinArgs: tamaño del primero, silencio para los mudos y formato fijo', () => {
  const info = parseInfo('  Duration: 00:01:04.50, start: 0\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 721x1280, 24 fps\n  Stream #0:1: Audio: aac');
  assert.deepEqual(info, { w: 721, h: 1280, seconds: 64.5, audio: true });
  assert.equal(parseInfo('Invalid data'), null);
  const a = joinArgs([{ name: 'a.mp4', path: 'A', ...info }, { name: 'b.webm', path: 'B', w: 10, h: 10, seconds: 2, audio: false }], 'S');
  const g = a[a.indexOf('-filter_complex') + 1];
  assert.match(g, /scale=720:1280/); assert.match(g, /atrim=duration=2/); assert.match(g, /concat=n=2:v=1:a=1/);
  assert.deepEqual(a.filter((_, i) => a[i - 1] === '-f'), ['mov', 'matroska', 'mp4']);
  assert.match(joinArgs([{ name: 'a.mp4', path: 'A', ...info, audio: false }], 'S').join(' '), /a=0\[v\] -map \[v\] -c:v/);
});
test('clipsOf: orden natural, sin pedidos pendientes ni el video ya unido', () => {
  assert.deepEqual(clipsOf([{ name: 'toma 10.mp4' }, { name: 'toma 2.mp4' }, { name: 'video-unido.mp4' }, { name: 'x.png' }, { name: 'toma 1.mp4', media: true }]).map((f) => f.name), ['toma 2.mp4', 'toma 10.mp4']);
});

test('API: solo videos de esa misión, en el orden pedido, y el resultado es un archivo más', async (t) => {
  const seen = []; let fail = null;
  const db = openDb(':memory:');
  const app = createApp({ db, attachmentsDir: join(tmp, 'a'), deliverablesDir: join(tmp, 'e'), joinFn: async (clips) => { if (fail) throw new Error(fail); seen.push(clips.map((c) => c.name)); return Buffer.from(`unido ${seen.length}`); } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.close(); app.server.closeAllConnections?.(); });
  const join2 = async (id, files) => { const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api/tasks/${id}/join-videos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) }); return { status: r.status, body: await r.json() }; };
  const [one, two] = ['uno', 'dos'].map((title) => db.createTask({ title, agent: 'docs' }));
  const save = (task, name) => app.runner.saveDeliverable(task.id, name, Buffer.from(name), 0);
  const [a, b, png, other] = [await save(one, 'a.mp4'), await save(one, 'b.mp4'), await save(one, 'c.png'), await save(two, 'z.mp4')];
  for (const bad of [undefined, [a.id], [a.id, a.id], [a.id, png.id], [a.id, other.id], [a.id, 999], [a.id, '1']]) assert.equal((await join2(one.id, bad)).status, 400, JSON.stringify(bad));
  const ok = await join2(one.id, [b.id, a.id]);
  assert.deepEqual([ok.status, ok.body.name, ok.body.task_id, seen], [201, 'video-unido.mp4', one.id, [['b.mp4', 'a.mp4']]]);
  assert.equal((await join2(one.id, [a.id, b.id])).body.version, 2);
  fail = 'sin ffmpeg';
  assert.deepEqual(((r) => [r.status, r.body.error])(await join2(one.id, [a.id, b.id])), [409, 'sin ffmpeg']);
  fail = null;
  assert.equal((await join2(one.id, [a.id, b.id])).status, 201, 'tras un fallo se puede reintentar');
});

test('sin ffmpeg: dice cómo instalarlo', async () => { await assert.rejects(joinVideos([], { bin: null }), /winget install Gyan\.FFmpeg/); });

const bin = config.ffmpegBin;
test('ffmpeg real: une clips de distinto tamaño, uno sin sonido', { skip: !bin && 'no hay ffmpeg en este equipo' }, async () => {
  const make = (name, size, extra) => { const path = join(tmp, name); execFileSync(bin, ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=${size}:d=1:r=24`, ...extra, '-pix_fmt', 'yuv420p', path], { windowsHide: true }); return { name, path }; };
  const clips = [make('uno.mp4', '180x320', []), make('dos.mp4', '320x180', ['-f', 'lavfi', '-i', 'sine=d=1', '-shortest'])];
  const out = join(tmp, 'salida.mp4');
  writeFileSync(out, await joinVideos(clips, { bin }));
  let err = ''; try { execFileSync(bin, ['-hide_banner', '-i', out], { stdio: 'pipe', windowsHide: true }); } catch (e) { err = String(e.stderr); }
  const i = parseInfo(err);
  assert.deepEqual([i.w, i.h, i.audio], [180, 320, true]); assert.ok(Math.abs(i.seconds - 2) < 0.2, `dura ${i.seconds}`);
  writeFileSync(join(tmp, 'falso.mp4'), '#EXTM3U\n'); 
  await assert.rejects(joinVideos([{ name: 'falso.mp4', path: join(tmp, 'falso.mp4') }, clips[0]], { bin }), /no se puede leer como video/);
});

test('Codex: detecta un modelo que la cuenta ya no ofrece, y no opina si no puede saberlo', async () => {
  assert.equal(codexConfigModel('model = "viejo"\n[projects.x]\nmodel = "otro"'), 'viejo');
  assert.equal(codexConfigModel('[tui]\nmodel = "x"'), null);
  assert.equal(codexConfigModel('model = "x"\nmodel_provider = "mio"'), null);
  const probe = (models) => createProbe({ config, exec: (c, a, o, cb) => cb(null, JSON.stringify({ models })) });
  const p = probe([{ slug: 'nuevo', visibility: 'list' }, { slug: 'oculto', visibility: 'hide' }]);
  assert.deepEqual(await Promise.all(['nuevo', 'oculto', 'viejo'].map(p.codexBadModel)), [null, null, 'viejo']);
  assert.deepEqual((await p.codexModels()).map((m) => m.value), ['nuevo']);
  assert.equal(await probe([]).codexBadModel('viejo'), null);
});
