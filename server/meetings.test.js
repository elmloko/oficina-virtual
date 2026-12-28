// Reuniones: separación de voces, corte por frases, API con un proceso de voz simulado y descarga de modelos.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-reunion-'));
process.env.HTDOCS_ROOT = tmp; process.env.AGENTS_DIR = tmp;
const { openDb } = await import('./db.js');
const { createApp } = await import('./index.js');
const { assignLive, regroup, lineSource, splitSentences, normalizeVec } = await import('./voices.js');
const { createVoiceModels } = await import('./voice-models.js');
const { makeNotes, chunks, cleanNotes, parseClock } = await import('./meeting-notes.js');
const { buildContext } = await import('./meeting-chat.js');
const { parseRange } = await import('./meeting-audio.js');
after(() => rmSync(tmp, { recursive: true, force: true }));

const voice = (x, y, z = 0) => normalizeVec([x, y, z]);
const line = (start, emb, extra = {}) => ({ start, end: start + 2, emb, speaker: null, ...extra });

test('assignLive: reconoce voces conocidas, numera las nuevas y una frase corta nunca crea a alguien', () => {
  const lines = [];
  const add = (l) => { l.speaker = assignLive(l, lines); lines.push(l); return l.speaker; };
  assert.equal(add(line(0, voice(1, 0))), 1);
  assert.equal(add(line(3, voice(0, 1))), 2);
  assert.equal(add(line(6, voice(1, 0.2))), 1);
  assert.equal(add({ ...line(9, voice(0, 0.3, 1)), end: 9.5 }), 2);
  assert.equal(add(line(12, voice(0, 0, 1))), 3);
});

test('regroup: une voces partidas, respeta la cantidad pedida, los números previos y lo corregido a mano', () => {
  const lines = [line(0, voice(1, 0), { speaker: 1 }), line(3, voice(1, 0.3), { speaker: 3 }), line(6, voice(0, 1), { speaker: 2 }), line(9, voice(0.1, 1), { speaker: 2 }), line(12, voice(1, 0.1), { speaker: 1 })];
  assert.deepEqual(regroup(lines), [1, 1, 2, 2, 1]);
  assert.deepEqual(new Set(regroup(lines, { count: 1 })).size, 1);
  assert.deepEqual(new Set(regroup(lines, { count: 3 })).size, 3);
  lines[4] = { ...lines[4], speaker: 7, pinned: 1 };
  assert.equal(regroup(lines)[4], 7);
  assert.deepEqual(regroup([]), []);
  const murmur = { ...line(20, voice(0, 0.4, 1), { speaker: 9 }), end: 21.5 };
  assert.equal(regroup([...lines.slice(0, 4), murmur])[4], 2, 'un murmullo suelto no es otra persona');
});

test('origen: lo de la PC y lo del micrófono nunca se juntan aunque las voces se parezcan', () => {
  const a = line(0, voice(1, 0), { speaker: 1, src: 'mic' });
  assert.equal(assignLive(line(3, voice(1, 0.1), { src: 'pc' }), [a]), 2);
  assert.equal(assignLive(line(3, voice(1, 0.1), { src: '' }), [a]), 1);
  const lines = [a, line(3, voice(1, 0.1), { speaker: 1, src: 'pc' }), line(6, voice(1, 0), { speaker: 1, src: 'mic' }), { ...line(9, voice(1, 0), { speaker: 1, src: 'pc' }), end: 9.5 }];
  assert.deepEqual(regroup(lines), [1, 2, 1, 2]);
  assert.deepEqual([lineSource([1, 1, 2, 0, 2, 2], 0, 0.6), lineSource([1, 1, 2], 0, 0.3), lineSource([0, 0], 0, 0.2), lineSource(undefined, 0, 1)], ['pc', 'mic', '', '']);
});

test('splitSentences: corta entre frases, no dentro de un número ni si queda un trozo minúsculo', () => {
  const r = { tokens: [' ¿Ver', 'dad', '?', ' Sí', ',', ' el', ' 2', '.', '5', '.'], timestamps: [0, 0.5, 1, 2, 2.2, 2.4, 2.8, 3, 3.2, 3.5], durations: Array(10).fill(0.1) };
  assert.deepEqual(splitSentences(r, 4).map((p) => p.text), ['¿Verdad?', 'Sí, el 2.5.']);
  assert.equal(splitSentences(r, 4, 3).length, 1);
  assert.deepEqual(splitSentences({ text: '' }, 1), []);
});

/** Proceso de voz falso: cada envío de audio es una frase, y el primer valor decide la voz. */
function fakeWorker(log) {
  const w = new EventEmitter();
  w.kill = () => w.emit('exit', 0);
  w.send = (m) => { log.push(m); setImmediate(() => {
    if (m.type === 'audio') w.emit('message', { type: 'lines', id: m.id, lines: [{ start: m.offset / 16000, end: (m.offset + m.pcm.length) / 16000, text: `voz ${m.pcm[0]}`, emb: m.pcm[0] === 1 ? voice(1, 0) : voice(0, 1) }] });
    if (m.type === 'audio' && m.file) w.emit('message', { type: 'fed', id: m.id });
    if (m.type === 'flush') w.emit('message', { type: 'flushed', id: m.id });
  }); };
  return w;
}
const pcm = (v, sec = 2) => Buffer.from(new Int16Array(16000 * sec).fill(v).buffer);

async function withApp(ready, fn, opts = {}) {
  const log = []; const workers = [];
  const { server, meetings } = createApp({ meetingsDir: mkdtempSync(join(tmp, 'audio-')), ...opts, db: openDb(':memory:'), voiceModels: { status: () => ({ ready }), download() {} }, voiceWorkerFn: () => { const w = fakeWorker(log); workers.push(w); return w; } });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/meetings${path}`, { method, body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  call.url = `http://127.0.0.1:${server.address().port}/api/meetings`;
  try { await fn(call, log, workers); } finally { meetings.close(); server.closeAllConnections(); server.close(); }
}

test('API: graba, separa voces, ignora audio repetido, corrige, pone nombres, termina y borra', () => withApp(true, async (call, log) => {
  const { status, body: m } = await call('POST', '', {});
  assert.equal(status, 201); assert.match(m.title, /^Reunión del /);
  await call('POST', `/${m.id}/audio?offset=0`, pcm(1));
  await call('POST', `/${m.id}/audio?offset=0`, pcm(1)); // reenvío
  assert.equal((await call('POST', `/${m.id}/audio?offset=32000`, pcm(2))).body.next, 64000);
  assert.equal(log.filter((x) => x.type === 'audio').length, 2);
  await call('POST', `/${m.id}/audio?offset=96000`, pcm(1)); // hueco: conserva la hora
  assert.equal(log.filter((x) => x.type === 'cut').length, 1);
  const { body: done } = await call('POST', `/${m.id}/stop`, {});
  assert.deepEqual([done.status, done.duration, done.lines.map((l) => [l.start, l.speaker])], ['done', 8, [[0, 1], [2, 2], [6, 1]]]);
  assert.ok(!('emb' in done.lines[0]), 'la huella de voz no sale del servidor');

  assert.deepEqual((await call('PATCH', `/${m.id}`, { names: { 1: ' Ana ' }, title: 'Ventas' })).body.names, { 1: 'Ana' });
  const l = done.lines[1];
  const fixed = (await call('PATCH', `/${m.id}/lines/${l.id}`, { text: 'hola', speaker: 1 })).body.lines[1];
  assert.deepEqual([fixed.text, fixed.speaker], ['hola', 1]);
  assert.equal((await call('POST', `/${m.id}/recount`, { speakers: 2 })).body.lines[1].speaker, 1, 'lo corregido a mano se respeta');
  assert.equal((await call('GET', '')).body.meetings[0].line_count, 3);
  assert.equal((await call('DELETE', `/${m.id}`)).status, 200);
  assert.equal((await call('GET', `/${m.id}`)).status, 404);
}));

test('API: rechaza datos inválidos y avisa si faltan los modelos', async () => {
  await withApp(true, async (call) => {
    const { body: m } = await call('POST', '', { title: 'x' });
    assert.equal((await call('POST', `/${m.id}/audio`, pcm(1))).status, 400);
    assert.equal((await call('POST', `/${m.id}/audio?offset=0`, Buffer.from([1]))).status, 400);
    assert.equal((await call('POST', `/${m.id}/recount`, { speakers: 99 })).status, 400);
    assert.equal((await call('PATCH', `/${m.id}`, { title: ' ' })).status, 400);
    assert.equal((await call('POST', '/999/stop', {})).status, 404);
  });
  await withApp(false, async (call) => {
    assert.equal((await call('POST', '', {})).status, 409);
    assert.equal((await call('GET', '')).body.meetings.length, 0);
  });
});

test('si el proceso de voz se cae, «terminar» no se queda colgado y el siguiente audio abre otro', () => withApp(true, async (call, _log, workers) => {
  const { body: m } = await call('POST', '', {});
  await call('POST', `/${m.id}/audio?offset=0`, pcm(1));
  workers[0].emit('exit', 1);
  await call('POST', `/${m.id}/audio?offset=32000`, pcm(1));
  assert.equal(workers.length, 2);
  workers[1].send = () => {}; // no responde
  const stop = call('POST', `/${m.id}/stop`, {});
  await new Promise((r) => setTimeout(r, 50));
  workers[1].emit('exit', 1);
  assert.equal((await stop).body.status, 'done');
}));

test('audio: se guarda, se sirve como WAV con saltos y se puede borrar aparte', () => withApp(true, async (call) => {
  const { body: m } = await call('POST', '', {});
  await call('POST', `/${m.id}/audio?offset=0`, pcm(1));
  await call('POST', `/${m.id}/audio?offset=16000`, pcm(2)); // el primer segundo ya se tenía
  assert.equal((await call('DELETE', `/${m.id}/audio`)).status, 409, 'no mientras se graba');
  await call('POST', `/${m.id}/stop`, {});
  assert.equal((await call('GET', `/${m.id}`)).body.audio_bytes, 96000);
  const all = Buffer.from(await (await fetch(`${call.url}/${m.id}/audio`)).arrayBuffer());
  assert.deepEqual([all.length, all.toString('latin1', 0, 4), all.readUInt32LE(40), all.readInt16LE(44 + 63998), all.readInt16LE(44 + 64000)], [96044, 'RIFF', 96000, 1, 2]);
  const part = await fetch(`${call.url}/${m.id}/audio`, { headers: { Range: 'bytes=40-47' } });
  assert.deepEqual([part.status, part.headers.get('content-range')], [206, 'bytes 40-47/96044']);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), all.subarray(40, 48));
  assert.equal((await fetch(`${call.url}/${m.id}/audio`, { headers: { Range: 'bytes=999999-' } })).status, 416);
  assert.equal((await call('DELETE', `/${m.id}/audio`)).body.lines.length, 2, 'el texto se queda');
  assert.equal((await call('GET', `/${m.id}/audio`)).status, 404);
  assert.deepEqual([parseRange('bytes=-10', 100), parseRange(undefined, 100), parseRange('bytes=90-500', 100)], [[90, 99], null, [90, 99]]);
}));

const NOTES = { resumen: 'Se revisó todo.', tareas: [{ texto: 'Llamar', responsable: 'Persona 1', t: '00:02' }, { texto: '' }], importante: ['Vence el lunes'], decisiones: [{ texto: 'Seguir', t: '99:99' }] };
test('notas: se crean con la transcripción, guardan tareas y al repetir respetan las hechas y las propias', async () => {
  const asked = [];
  await withApp(true, async (call) => {
    const { body: m } = await call('POST', '', {});
    assert.equal((await call('POST', `/${m.id}/notes`, { engine: 'claude' })).status, 409, 'sin texto no hay notas');
    await call('POST', `/${m.id}/audio?offset=0`, pcm(1));
    await call('POST', `/${m.id}/stop`, {});
    await call('PATCH', `/${m.id}`, { notes: 'ojo con el contrato' });
    assert.equal((await call('POST', `/${m.id}/notes`, { engine: 'inventado' })).status, 400);
    const run = async () => {
      assert.equal((await call('POST', `/${m.id}/notes`, { engine: 'claude' })).body.noting, true);
      for (;;) { const { body } = await call('GET', `/${m.id}`); if (!body.noting) return body; await new Promise((r) => setTimeout(r, 10)); }
    };
    let r = await run();
    assert.match(asked[0], /\[00:00\] Persona 1: voz 1/); assert.match(asked[0], /ojo con el contrato/);
    assert.deepEqual([r.digest.resumen, r.digest.importante, r.digest.decisiones[0].t], ['Se revisó todo.', [{ texto: 'Vence el lunes', t: null }], null]);
    assert.deepEqual(r.tasks.map((t) => [t.texto, t.t, t.hecha]), [['Llamar', 2, false]]);
    await call('PATCH', `/${m.id}`, { tareas: [{ ...r.tasks[0], hecha: true }, { texto: 'Mía', propia: true }, { texto: 'De la IA' }] });
    r = await run();
    assert.deepEqual(r.tasks.map((t) => t.texto), ['Llamar', 'Mía', 'Llamar']);
    assert.match(asked[1], /no las repitas\):\n- Llamar\n- Mía/);
  }, { askNotes: () => async (_s, p) => { asked.push(p); return `Claro:\n${JSON.stringify(NOTES)}`; } });
  await withApp(true, async (call) => {
    const { body: m } = await call('POST', '', {});
    await call('POST', `/${m.id}/audio?offset=0`, pcm(1)); await call('POST', `/${m.id}/stop`, {});
    await call('POST', `/${m.id}/notes`, { engine: 'claude' });
    let b; do { await new Promise((r) => setTimeout(r, 10)); ({ body: b } = await call('GET', `/${m.id}`)); } while (b.noting);
    assert.match(b.notes_error, /no devolvió unas notas válidas/); assert.equal(b.digest, null);
  }, { askNotes: () => async () => 'no sé' });
});

test('audio de la PC, carpetas, búsqueda y preguntas', async () => {
  const asked = []; let reply = async () => 'Queda [#1 00:02].';
  await withApp(true, async (call) => {
    const { body: m } = await call('POST', '', { title: 'Proveedores' });
    await call('POST', `/${m.id}/audio?offset=0&src=${'1'.repeat(20)}`, pcm(1));
    await call('POST', `/${m.id}/audio?offset=32000&src=${'2'.repeat(20)}`, pcm(1)); // misma huella, pero por la PC
    assert.equal((await call('POST', `/${m.id}/audio?offset=64000&src=9`, pcm(1))).status, 400);
    const { body: done } = await call('POST', `/${m.id}/stop`, {});
    assert.deepEqual([done.lines.map((l) => [l.speaker, l.src]), done.names], [[[1, 'mic'], [2, 'pc']], { 1: 'Yo' }]);

    assert.equal((await call('PATCH', `/${m.id}`, { folder: ' Compras ', names: { 2: 'Íñigo' } })).body.folder, 'Compras');
    const search = async (q) => (await call('GET', `/search?q=${encodeURIComponent(q)}`)).body;
    assert.deepEqual((await search('inigo VOZ')).map((x) => [x.id, x.total, x.hits[0].t]), [[m.id, 1, 2]]);
    assert.deepEqual([(await search('proveedor')).length, (await search('nada de esto')).length, (await search(' ')).length], [1, 0, 0]);

    const chat = async (scope, method = 'GET', body) => call(method, `/chat?scope=${encodeURIComponent(scope)}`, body);
    const wait = async (scope) => { for (;;) { const { body } = await chat(scope); if (!body.asking) return body; await new Promise((r) => setTimeout(r, 10)); } };
    assert.equal((await chat('f:Otra', 'POST', { question: 'x', engine: 'claude' })).status, 404);
    assert.equal((await chat('all', 'POST', { question: ' ', engine: 'claude' })).status, 400);
    const sent = await chat('f:Compras', 'POST', { question: '¿Qué queda?', engine: 'claude' });
    assert.deepEqual([sent.status, sent.body.asking], [202, '¿Qué queda?']);
    assert.deepEqual((await wait('f:Compras')).messages.map((x) => [x.role, x.text]), [['user', '¿Qué queda?'], ['answer', 'Queda [#1 00:02].']]);
    assert.match(asked[0], /REUNIÓN #1 «Proveedores».*carpeta Compras/); assert.match(asked[0], /\[00:02\] Íñigo: voz 1/);
    await chat('f:Compras', 'POST', { question: '¿Y quién?', engine: 'claude' }); await wait('f:Compras');
    assert.match(asked[1], /USUARIO: ¿Qué queda\?\nTÚ: Queda/);
    reply = async () => { throw new Error('sin conexión'); };
    await chat(`m:${m.id}`, 'POST', { question: 'hola', engine: 'claude' });
    const bad = await wait(`m:${m.id}`);
    assert.deepEqual([bad.messages, bad.error, bad.failed], [[], 'sin conexión', 'hola']);
    assert.equal((await chat('f:Compras', 'DELETE')).body.messages.length, 0);
  }, { askNotes: () => async (_s, p) => { asked.push(p); return reply(); } });
});

test('importar: cada trozo responde cuando ya está transcrito, y avisa si el proceso de voz se cae', () => withApp(true, async (call, log, workers) => {
  const { body: m } = await call('POST', '', { title: 'Archivo' });
  assert.deepEqual((await call('POST', `/${m.id}/audio?file=1&offset=0`, pcm(1))).body, { next: 32000 });
  assert.equal((await call('GET', `/${m.id}`)).body.lines.length, 1, 'la respuesta llega con el texto ya guardado');
  assert.equal((await call('POST', `/${m.id}/audio?file=1&offset=0`, pcm(1))).body.next, 32000, 'un reenvío no se queda esperando');
  assert.equal(log.filter((x) => x.type === 'audio').length, 1);
  workers[0].send = () => {}; // no responde
  const sent = call('POST', `/${m.id}/audio?file=1&offset=32000`, pcm(1));
  await new Promise((r) => setTimeout(r, 300)); // margen para que la petición llegue al servidor aunque la PC vaya cargada
  workers[0].emit('exit', 1);
  assert.equal((await sent).status, 503);
}));

test('voces conocidas: propone el nombre de otra reunión, sin ponerlo solo ni repetirlo', () => withApp(true, async (call) => {
  const meet = async (...vs) => {
    const { body: m } = await call('POST', '', {});
    for (const [i, v] of vs.entries()) await call('POST', `/${m.id}/audio?offset=${i * 80000}`, pcm(v, 5));
    return (await call('POST', `/${m.id}/stop`, {})).body;
  };
  const a = await meet(1);
  assert.deepEqual((await meet(1)).suggest, {}, 'nadie tiene nombre todavía');
  await call('PATCH', `/${a.id}`, { names: { 1: 'Ana' } });
  const b = await meet(2, 1);
  assert.deepEqual([b.names, b.suggest], [{}, { 2: { name: 'Ana', by: 'voz' } }]);
  assert.deepEqual((await call('PATCH', `/${b.id}`, { names: { 1: 'Ana' } })).body.suggest, {}, 'ese nombre ya se usó en esta reunión');
  await call('PATCH', `/${b.id}`, { names: { 1: '' } });
  await call('PATCH', `/${a.id}`, { names: { 1: 'Eva' } });
  assert.equal((await call('GET', `/${b.id}`)).body.suggest[2].name, 'Eva', 'sigue los cambios de nombre');
  await call('DELETE', `/${a.id}`);
  assert.deepEqual((await call('GET', `/${b.id}`)).body.suggest, {}, 'al borrar la reunión se olvida la voz');
}));

test('notas: tipo de reunión, enfoque, título y nombres propuestos', async () => {
  const asked = [];
  const reply = { ...NOTES, titulo: 'Compra de equipos', extra: { Bloqueos: [{ texto: 'Falta firma', t: '00:01' }], Inventado: [{ texto: 'x' }] }, voces: [{ persona: 'Persona 1', nombre: 'Luis' }, { persona: 'Persona 9', nombre: 'Nadie' }, { persona: 'raro', nombre: 'x' }] };
  await withApp(true, async (call) => {
    const make = async (title, body) => {
      const { body: m } = await call('POST', '', { title });
      await call('POST', `/${m.id}/audio?offset=0`, pcm(1)); await call('POST', `/${m.id}/stop`, {});
      const r = await call('POST', `/${m.id}/notes`, { engine: 'claude', ...body });
      if (r.status !== 202) return r;
      for (;;) { const { body: x } = await call('GET', `/${m.id}`); if (!x.noting) return x; await new Promise((ok) => setTimeout(ok, 10)); }
    };
    const r = await make(undefined, { type: 'seguimiento', focus: ' los plazos ' });
    assert.deepEqual([r.title, r.digest.type, r.digest.focus, r.digest.extra, r.suggest], ['Compra de equipos', 'seguimiento', 'los plazos', [{ titulo: 'Bloqueos', puntos: [{ texto: 'Falta firma', t: 1 }] }], { 1: { name: 'Luis', by: 'texto' } }]);
    assert.match(asked[0], /TIPO DE REUNIÓN: Seguimiento/); assert.match(asked[0], /los plazos/); assert.match(asked[0], /"Bloqueos":/);
    assert.equal((await call('GET', '/search?q=firma')).body[0].hits[0].who, 'Bloqueos');
    const mine = await make('Mi título', {});
    assert.deepEqual([mine.title, mine.digest.extra], ['Mi título', []], 'un título puesto a mano no se cambia');
    assert.equal((await make('x', { type: 'nada' })).status, 400);
    assert.ok((await call('GET', '')).body.kinds.length > 3);
  }, { askNotes: () => async (_s, p) => { asked.push(p); return JSON.stringify(reply); } });
});

test('traducción: se guarda por frase, se busca en español y se descarta al corregir el texto', () => withApp(true, async (call) => {
  const { body: m } = await call('POST', '', {});
  await call('POST', `/${m.id}/audio?offset=0`, pcm(1));
  const [l] = (await call('POST', `/${m.id}/stop`, {})).body.lines;
  assert.equal((await call('POST', `/${m.id}/translations`, { items: [{ id: l.id, text: 'otro texto', lang: 'en', tr: 'x' }] })).body.saved, 0, 'el texto cambió mientras tanto');
  assert.equal((await call('POST', `/${m.id}/translations`, { items: [{ id: l.id, text: l.text, lang: '<b>', tr: 'x' }] })).status, 400);
  assert.equal((await call('POST', `/${m.id}/translations`, { items: [{ id: l.id, text: l.text, lang: 'en', tr: 'Presupuesto aprobado' }] })).body.saved, 1);
  assert.equal((await call('GET', '/search?q=presupuesto')).body[0].hits[0].text, 'Presupuesto aprobado');
  const fixed = (await call('PATCH', `/${m.id}/lines/${l.id}`, { text: 'Budget denied' })).body.lines[0];
  assert.deepEqual([fixed.text, fixed.lang, fixed.tr], ['Budget denied', '', '']);
}));

test('preguntas: si no cabe todo, elige las notas y los fragmentos que tienen que ver', () => {
  const make = (id, words) => ({ id, title: `R${id}`, folder: '', created_at: '2026-12-26 15:00:00', duration: 3600, names: {}, notes: '', digest: { resumen: `resumen ${id}` }, tasks: [],
    lines: Array.from({ length: 80 }, (_, i) => ({ id: i, speaker: 1 + (i % 2), start: i * 40, end: i * 40 + 5, text: i === 40 ? words : 'relleno '.repeat(30).trim() })) });
  const all = [make(2, 'nada especial'), make(1, 'La garantía del compresor vence en marzo')];
  const part = buildContext(all, '¿cuándo vencen las garantías?', 7000);
  assert.ok(part.partial && part.text.length <= 7000, String(part.text.length));
  assert.match(part.text, /compresor vence en marzo/); assert.match(part.text, /resumen 2/);
  assert.equal(buildContext(all, 'x', 1e6).partial, false);
});

test('notas: una reunión larga se lee por partes y se une', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => ({ id: i, speaker: 1 + (i % 2), start: i * 60, end: i * 60 + 5, text: 'palabra '.repeat(50).trim() }));
  const m = { title: 'x', created_at: '2026-12-26 15:00:00', duration: 3600, names: {}, notes: '', lines };
  const parts = chunks(m, 7000);
  assert.ok(parts.length > 2 && parts.every((p) => p.length <= 7000));
  assert.equal(parts.join('').split('\n').filter(Boolean).length, 60, 'no se pierde ningún turno');
  const one = chunks({ ...m, lines: lines.map((l) => ({ ...l, speaker: 1 })) }, 7000);
  assert.equal(one.join('').match(/palabra/g).length, 3000, 'ni al partir un turno enorme');
  let n = 0;
  const out = await makeNotes(m, { kind: 'local', ask: async (_s, p) => { n++; return JSON.stringify(p.startsWith('Estos son') ? { resumen: 'Todo junto.' } : NOTES); } });
  assert.deepEqual([out.resumen, out.tareas.length, n], ['Todo junto.', parts.length, parts.length + 1]);
  assert.deepEqual([parseClock('[1:02:03]'), parseClock('ayer'), parseClock('05:00', 60), cleanNotes({ tareas: [] })], [3723, null, null, null]);
});

test('modelos: descarga con comprobación; una descarga dañada no se guarda', async () => {
  const data = Buffer.from('modelo'); const dir = join(tmp, 'modelos');
  const file = { name: 'a.onnx', url: 'http://x/a', size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  const make = (body) => createVoiceModels(dir, { files: [file], fetchFn: async () => new Response(body) });
  const bad = make('dañado'); await bad.download();
  assert.equal(bad.status().ready, false); assert.match(bad.status().error, /dañada/);
  assert.ok(!existsSync(join(dir, 'a.onnx')) && !existsSync(join(dir, 'a.onnx.part')));
  const good = make(data); await good.download();
  assert.deepEqual([good.status().ready, good.status().error], [true, null]);
});

test('personas fijadas: en vivo no aparece una de más y los restos sueltos no cuentan', () => {
  const settled = [line(0, voice(1, 0), { speaker: 1, end: 10 }), line(10, voice(0, 1), { speaker: 2, end: 20 })];
  assert.equal(assignLive(line(20, voice(0, 0.2, 1)), settled), 3, 'sin el dato es una voz nueva');
  assert.equal(assignLive(line(20, voice(0, 0.2, 1)), settled, 2), 2);
  assert.equal(assignLive(line(20, voice(0, 0.2, 1)), settled, 3), 3);
  const noisy = [...settled, line(20, voice(1, 0.1), { speaker: 1 }), line(22, voice(0, 0, 1), { speaker: 3, end: 23.5 })];
  assert.equal(new Set(regroup(noisy, { count: 2 })).size, 2);
  assert.equal(regroup(noisy, { count: 2 })[1], 2, 'el ruido no ocupa el puesto de la segunda persona');
});