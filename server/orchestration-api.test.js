// Orquestación por API: modos, super agentes y objetivos conducidos por el líder del mapa o por super agentes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-orchapi-'));
const htdocs = join(tmp, 'htdocs');
const agentsDir = join(tmp, 'agents');
mkdirSync(join(htdocs, 'proj'), { recursive: true });
writeFileSync(join(htdocs, 'proj', 'composer.json'), '{}');
mkdirSync(agentsDir);
for (const a of ['backend', 'security', 'docs']) writeFileSync(join(agentsDir, `${a}.md`), `---\nname: ${a}\ndescription: "Agente ${a}"\n---\ncuerpo de ${a}\n`);
process.env.HTDOCS_ROOT = htdocs;
process.env.AGENTS_DIR = agentsDir;

const { openDb } = await import('./db.js');
const { createApp } = await import('./index.js');

const prompts = [];
let planAgents = ['backend', 'security', 'docs'];
let planMode = 'edit';
let failAgent = null;
const spawnFn = (cmd, args = []) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  let input = '';
  child.stdin.on('data', (d) => { input += d; });
  child.kill = () => { child.stdout.end(); child.emit('close', 143); };
  child.stdin.on('end', () => setTimeout(() => {
    prompts.push(input);
    if (!input.includes('OBJETIVO:')) { // un paso del plan, no la planificación
      const agent = args[args.indexOf('--agent') + 1];
      const bad = agent === failAgent;
      child.stdout.write(JSON.stringify({ type: 'result', is_error: bad, result: bad ? 'se rompió' : input.includes('Eres quien consolida') ? 'informe final' : 'hecho', total_cost_usd: 0.01 }) + '\n');
      child.stdout.end(); child.emit('close', bad ? 1 : 0); return;
    }
    const steps = planAgents.map((agent, i) => ({ title: `Paso ${i}`, agent, project: 'proj', mode: planMode, depends_on: [] }));
    child.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ title: 'Título del plan', steps }), total_cost_usd: 0.01 }) + '\n');
    child.stdout.end(); child.emit('close', 0);
  }, 0));
  return child;
};

let app, base;
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timeout'); };
before(async () => {
  app = createApp({ db: openDb(':memory:'), runnerOpts: { spawnFn } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app.server.close(); app.server.closeAllConnections?.(); rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

test('por defecto es individual y el objetivo no lleva líder', async () => {
  const s = (await call('GET', '/api/orchestration?skin=imperio')).body;
  assert.equal(s.mode, 'individual');
  assert.equal(s.leader.name, 'Darth Vader');
  assert.equal((await call('PUT', '/api/orchestration', { mode: 'inventado' })).status, 400);
  const o = (await call('POST', '/api/objectives', { title: 'Obj', skin: 'imperio' })).body;
  assert.equal(o.orch, null);
});

test('sincronizada: el objetivo lo conduce el líder del mapa y el último paso consolida', async () => {
  assert.equal((await call('PUT', '/api/orchestration', { mode: 'synced' })).body.mode, 'synced');
  const o = (await call('POST', '/api/objectives', { title: 'Auditar todo', skin: 'jedi' })).body;
  assert.equal(o.orch, 'synced:jedi');
  assert.equal((await call('POST', `/api/tasks/${o.id}/run`, {})).status, 202);
  await waitFor(() => app.db.children(o.id).length === 3);
  assert.match(prompts.at(-1), /Maestro Yoda/);
  const steps = app.db.children(o.id);
  assert.deepEqual(steps[2].depends_on, [steps[0].id, steps[1].id]);
  assert.equal(steps[2].mode, 'read');
});

test('objetivo con un solo texto: título automático, el coordinador recibe todo y lo mejora; el tuyo no se toca', async () => {
  const text = 'Quiero auditar las guías. No toques los reportes.';
  const o = (await call('POST', '/api/objectives', { description: text })).body;
  assert.deepEqual([o.title, o.description], ['Auditar las guías', text]);
  const own = (await call('POST', '/api/objectives', { title: 'El mío', description: text })).body;
  for (const x of [o, own]) { await call('POST', `/api/tasks/${x.id}/run`, {}); await waitFor(() => app.db.children(x.id).length); }
  assert.ok(prompts.some((p) => p.includes('OBJETIVO:') && p.includes(text)));
  assert.equal(app.db.getTask(o.id).title, 'Título del plan');
  assert.equal(app.db.getTask(own.id).title, 'El mío');
});

test('personalizada: exige super agentes y el plan solo admite los suyos', async () => {
  assert.equal((await call('PUT', '/api/orchestration', { mode: 'custom' })).status, 409); // aún no hay super agentes
  const bad = await call('POST', '/api/orchestration/supers', { name: 'backend', theme: 't', sources: ['security', 'docs'] });
  assert.equal(bad.status, 409); // no pisa un agente normal
  const made = await call('POST', '/api/orchestration/supers', { name: 'api-segura', theme: 'APIs seguras', sources: ['backend', 'security'] });
  assert.equal(made.status, 201);
  assert.equal(made.body.supers[0].name, 'api-segura');
  assert.ok(made.body.agents.some((a) => a.name === 'api-segura')); // es un agente más, reutilizable
  assert.equal((await call('PUT', '/api/orchestration', { mode: 'custom' })).body.mode, 'custom');

  planAgents = ['backend']; // agente normal: el plan se rechaza en modo personalizado
  const o1 = (await call('POST', '/api/objectives', { title: 'Obj custom' })).body;
  assert.equal(o1.orch, 'custom');
  await call('POST', `/api/tasks/${o1.id}/run`, {});
  await waitFor(() => ['review', 'failed'].includes(app.db.getTask(o1.id).status));
  assert.equal(app.db.getTask(o1.id).status, 'failed');
  assert.equal(app.db.children(o1.id).length, 0);
  assert.match(prompts.at(-1), /SUPER AGENTES/);

  planAgents = ['api-segura'];
  const o2 = (await call('POST', '/api/objectives', { title: 'Obj custom 2' })).body;
  await call('POST', `/api/tasks/${o2.id}/run`, {});
  await waitFor(() => app.db.children(o2.id).length === 1);
  assert.equal(app.db.children(o2.id)[0].agent, 'api-segura');
});

test('borrar el último super agente devuelve el modo a individual', async () => {
  assert.equal((await call('DELETE', '/api/orchestration/supers/backend')).status, 409);
  const r = await call('DELETE', '/api/orchestration/supers/api-segura');
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'individual');
  assert.equal((await call('POST', '/api/objectives', { title: 'Vuelta' })).body.orch, null);
});

test('coordinación: lanza solo, cada paso recibe el contexto, consolida aunque uno falle y el resultado vuelve al objetivo', async () => {
  await call('PUT', '/api/orchestration', { mode: 'synced' });
  planAgents = ['backend', 'security', 'docs'];
  planMode = 'read';
  failAgent = 'security';
  const o = (await call('POST', '/api/objectives', { title: 'Revisar el módulo', skin: 'imperio', autorun: true })).body;
  await call('POST', `/api/tasks/${o.id}/run`, {});
  await waitFor(() => app.db.getTask(o.id).result === 'informe final', 8000);
  const [a, b, c] = app.db.children(o.id);
  assert.equal(a.status, 'review');
  assert.equal(b.status, 'failed');
  assert.equal(c.status, 'review');
  assert.equal(c.orch, 'final');
  const finalPrompt = prompts.find((p) => p.includes('Eres quien consolida'));
  assert.match(finalPrompt, /Darth Vader/);
  assert.match(finalPrompt, /FALLÓ/);
  assert.match(finalPrompt, /Revisar el módulo/);
});

test('coordinación: si algún paso edita, no se lanza sin confirmación', async () => {
  planMode = 'edit';
  failAgent = null;
  const o = (await call('POST', '/api/objectives', { title: 'Cambiar código', skin: 'imperio', autorun: true })).body;
  await call('POST', `/api/tasks/${o.id}/run`, {});
  await waitFor(() => app.db.children(o.id).length === 3 && app.db.getTask(o.id).status === 'review');
  assert.deepEqual(app.db.children(o.id).map((s) => s.status), ['backlog', 'backlog', 'backlog']);
});
