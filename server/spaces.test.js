// Modos de la oficina (sistemas y marketing) y archivos que entregan los agentes.
import './test-agents.js'; // debe ir primero: fija AGENTS_DIR y DELIVERABLES_DIR temporales antes de cargar config.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './index.js';
import { rank } from './dispatcher.js';
import { isPrivate, parseDeliveries, parseRange, viewHeaders } from './deliverables.js';
import { MARKETING_AGENTS, installAgents, missingAgents } from './marketing-agents.js';
import { MARKETING_DEPARTMENTS, MARKETING_ONLY, agentSpaces, agentsIn, spaceOfTask } from '../public/spaces.js';

const agentsDir = process.env.AGENTS_DIR;
const waitFor = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error('timeout esperando condición');
};

// ---------- puro ----------
test('agentSpaces: cada agente en su modo; los compartidos, en los dos', () => {
  assert.deepEqual(agentSpaces('publicidad'), ['marketing']);
  assert.deepEqual(agentSpaces('copywriter'), ['sistemas', 'marketing']);
  assert.deepEqual(agentSpaces('dba'), ['sistemas']);
  assert.deepEqual(agentSpaces('mi-agente', { 'mi-agente': 'marketing' }), ['marketing']);
  assert.deepEqual(agentsIn('marketing', [{ name: 'dba' }]).length, 1, 'nunca deja la oficina vacía');
  assert.equal(spaceOfTask({}), 'sistemas');
  const all = MARKETING_DEPARTMENTS.flatMap((d) => d.agents);
  assert.equal(new Set(all).size, all.length, 'ningún agente en dos salas');
  for (const n of MARKETING_ONLY) assert.ok(all.includes(n), n);
});

test('agentes de marketing: definiciones completas y nunca se pisa uno tuyo', async () => {
  assert.deepEqual(MARKETING_AGENTS.map((a) => a.name), MARKETING_ONLY);
  for (const a of MARKETING_AGENTS) assert.ok(a.description.length > 10 && a.prompt.length > 100, a.name);
  const dir = mkdtempSync(join(tmpdir(), 'oficina-mk-'));
  writeFileSync(join(dir, 'seo.md'), 'mío');
  const made = await installAgents(dir, ['seo', 'contenido']);
  assert.deepEqual(made.map((x) => x.name ?? x), ['contenido']);
  assert.equal(readFileSync(join(dir, 'seo.md'), 'utf8'), 'mío');
  assert.ok(!missingAgents(['seo']).includes('seo'));
  rmSync(dir, { recursive: true, force: true });
});

test('despachador: cada encargo de marketing llega a su especialista', () => {
  const agents = MARKETING_AGENTS;
  for (const [title, name] of [
    ['Campaña de búsqueda en Google con palabras negativas', 'google-ads'], ['Nota de prensa para medios', 'relaciones-publicas'],
    ['Propón un nombre y un eslogan', 'naming'], ['Diseña la etiqueta y el empaque de un café', 'packaging'],
    ['Preguntas para el episodio del podcast con un invitado', 'podcast'], ['Mensajes de difusión por WhatsApp', 'whatsapp-marketing'],
    ['Compara precios de mis competidores', 'competencia'], ['Configura GA4 y Tag Manager', 'medicion-web'],
    ['Sorteo y cupones de navidad', 'promociones'], ['Recuperar el carrito abandonado con retargeting', 'remarketing'],
    ['Haz una infografía del proceso', 'infografias'], ['Fichas de producto para mi tienda', 'fichas-producto'],
    ['Encuesta para definir el buyer persona', 'cliente-ideal'], ['Prompt para Midjourney', 'prompts-imagen'],
  ]) assert.equal(rank({ title }, agents)[0]?.agent, name, title);
});

test('parseDeliveries: separa los archivos de la respuesta y limpia rutas', () => {
  const r = parseDeliveries('Listo:\n<<<ARCHIVO ../../afiche.svg\n<svg/>\nARCHIVO>>>\nY esto:\n<<<ARCHIVO plan.csv\n```csv\na,b\n1,2\n```\nARCHIVO>>>');
  assert.deepEqual(r.files, [{ name: 'afiche.svg', content: '<svg/>' }, { name: 'plan.csv', content: 'a,b\n1,2' }]);
  assert.match(r.text, /📎 \*\*afiche\.svg\*\*/);
  assert.doesNotMatch(r.text, /<svg|ARCHIVO/);
  assert.equal(parseDeliveries('sin archivos').files.length, 0);
  assert.equal(parseDeliveries('<<<ARCHIVO foto.png\nxx\nARCHIVO>>>').files.length, 0, 'un binario no se puede escribir en texto');
});

test('privados, rangos y cabeceras seguras', () => {
  for (const p of ['.env', 'a/.git/config', 'clave.pem', 'C:\\x\\id_rsa']) assert.ok(isPrivate(p), p);
  assert.ok(!isPrivate('docs/plan.md'));
  assert.deepEqual(parseRange('bytes=0-3', 10), { start: 0, end: 3 });
  assert.deepEqual(parseRange('bytes=-4', 10), { start: 6, end: 9 });
  assert.equal(parseRange('bytes=20-', 10), 'bad');
  for (const n of ['a.html', 'a.svg']) { const h = viewHeaders({ name: n }); assert.match(h['Content-Security-Policy'], /default-src 'none'.*sandbox/); assert.equal(h['X-Content-Type-Options'], 'nosniff'); }
  assert.match(viewHeaders({ name: 'a.js' })['Content-Type'], /^text\/plain/);
  assert.match(viewHeaders({ name: 'a.html' }, true)['Content-Disposition'], /^attachment/);
});

// ---------- API ----------
let app; let base; let reply = 'ok'; const inputs = [];
const spawnFn = () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => { child.stdout.end(); child.emit('close', 143); };
  let input = ''; child.stdin.on('data', (d) => { input += d; });
  child.stdin.on('end', () => setImmediate(() => { inputs.push(input); child.stdout.write(`${JSON.stringify({ type: 'result', result: reply, total_cost_usd: 0 })}\n`); child.stdout.end(); child.emit('close', 0); }));
  return child;
};
const call = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };

before(async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'oficina-sp-'));
  app = createApp({ db: openDb(':memory:'), runnerOpts: { spawnFn }, attachmentsDir: join(tmp, 'att') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app.server.close(); app.server.closeAllConnections?.(); });

test('modos: encender, apagar, cambiar y no quedarse sin ninguno', async () => {
  const s0 = (await call('GET', '/api/state')).body;
  assert.deepEqual([s0.spaces.active, s0.spaces.enabled], ['sistemas', ['sistemas', 'marketing']]);
  assert.ok(!existsSync(join(agentsDir, 'publicidad.md')), 'no crea agentes hasta que se usa el modo');
  const old = (await call('POST', '/api/tasks', { title: 'De sistemas', agent: 'backend' })).body;
  assert.equal(old.space, 'sistemas');

  const on = (await call('PUT', '/api/spaces', { active: 'marketing' })).body;
  assert.equal(on.active, 'marketing');
  assert.equal(on.created.length, MARKETING_ONLY.length);
  assert.ok(existsSync(join(agentsDir, 'publicidad.md')));
  assert.equal((await call('POST', '/api/tasks', { title: 'Campaña', agent: 'publicidad' })).body.space, 'marketing');

  const off = (await call('PUT', '/api/spaces', { enabled: { marketing: false } })).body;
  assert.deepEqual([off.active, off.enabled], ['sistemas', ['sistemas']]);
  assert.equal((await call('PUT', '/api/spaces', { enabled: { sistemas: false } })).status, 400);
  assert.equal((await call('PUT', '/api/spaces', { active: 'otro' })).status, 400);

  // un agente que borraste no reaparece solo al volver; el botón «Crear los que faltan» sí lo crea
  rmSync(join(agentsDir, 'seo.md'));
  const again = (await call('PUT', '/api/spaces', { enabled: { marketing: true }, active: 'marketing' })).body;
  assert.deepEqual([again.created, again.missing], [[], ['seo']]);
  assert.deepEqual(await app.syncMarketing(), [], 'al iniciar tampoco reaparece el que borraste');
  assert.deepEqual((await call('POST', '/api/spaces/agents')).body.missing, []);
});

test('un agente entrega un archivo: llega al chat, a la biblioteca, se corrige con versión nueva y se borra', async () => {
  reply = 'Aquí tienes el afiche.\n<<<ARCHIVO afiche.svg\n<svg xmlns="http://www.w3.org/2000/svg"/>\nARCHIVO>>>';
  const t = (await call('POST', '/api/tasks', { title: 'Afiche', agent: 'creador-imagenes', engine: 'claude' })).body;
  await call('POST', `/api/tasks/${t.id}/run`);
  const done = await waitFor(async () => { const x = (await call('GET', '/api/state')).body.tasks.find((k) => k.id === t.id); return ['review', 'done', 'failed'].includes(x.status) && x; });
  assert.notEqual(done.status, 'failed', done.error);
  assert.doesNotMatch(done.result, /<svg/);
  assert.match(inputs.at(-1), /Entrega de archivos/);
  const files = (await call('GET', `/api/tasks/${t.id}/files`)).body;
  assert.deepEqual(files.map((f) => [f.name, f.turn, f.version]), [['afiche.svg', 0, 1]]);
  const lib = (await call('GET', '/api/files')).body;
  assert.deepEqual([lib[0].title, lib[0].agent, lib[0].space], ['Afiche', 'creador-imagenes', 'marketing']);

  const r = await fetch(`${base}/api/files/${files[0].id}`, { headers: { Range: 'bytes=0-3' } });
  assert.deepEqual([r.status, await r.text(), r.headers.get('content-type')], [206, '<svg', 'image/svg+xml']);

  reply = 'Corregido.\n<<<ARCHIVO afiche.svg\n<svg xmlns="http://www.w3.org/2000/svg" width="9"/>\nARCHIVO>>>';
  const rep = await call('POST', `/api/tasks/${t.id}/reply`, { message: 'Hazlo más ancho', text: 'Hazlo más ancho', run: true });
  assert.ok(rep.status < 300, JSON.stringify(rep.body));
  const v2 = await waitFor(async () => { const f = (await call('GET', `/api/tasks/${t.id}/files`)).body; return f.length === 2 && f; });
  assert.deepEqual([v2[1].turn, v2[1].version], [1, 2]);
  assert.match(inputs.at(-1), /<<<ARCHIVO afiche\.svg/, 'el agente recibe lo que ya entregó');

  assert.equal((await call('DELETE', `/api/files/${v2[0].id}`)).status, 200);
  assert.equal((await fetch(`${base}/api/files/${v2[0].id}`)).status, 404);
});
