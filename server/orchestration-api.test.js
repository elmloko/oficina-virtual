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
const argsOf = [];
let planAgents = ['backend', 'security', 'docs'];
let planMode = 'edit';
let failAgent = null;
let planProjects = null; // proyecto de cada paso (por defecto «proj»)
const inside = []; // cuántas misiones estaban dentro del servidor al empezar cada ejecución
const spawnFn = (cmd, args = []) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  let input = '';
  child.stdin.on('data', (d) => { input += d; });
  child.kill = () => { child.stdout.end(); child.emit('close', 143); };
  child.stdin.on('end', () => setTimeout(() => {
    prompts.push(input); argsOf.push(args);
    inside.push(app.db.listTasks().filter((t) => t.status === 'running' && t.project === 'srv:web').length);
    if (!input.includes('OBJETIVO:')) { // un paso del plan, no la planificación
      const agent = args[args.indexOf('--agent') + 1];
      const bad = agent === failAgent;
      child.stdout.write(JSON.stringify({ type: 'result', is_error: bad, result: bad ? 'se rompió' : input.includes('Eres quien consolida') ? 'informe final' : 'hecho', total_cost_usd: 0.01 }) + '\n');
      child.stdout.end(); child.emit('close', bad ? 1 : 0); return;
    }
    const steps = planAgents.map((agent, i) => ({ title: `Paso ${i}`, agent, project: planProjects ? planProjects[i] : 'proj', mode: planMode, depends_on: [] }));
    child.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ title: 'Título del plan', steps }), total_cost_usd: 0.01 }) + '\n');
    child.stdout.end(); child.emit('close', 0);
  }, 0));
  return child;
};

let app, base;
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timeout'); };
before(async () => {
  app = createApp({ db: openDb(':memory:'), runnerOpts: { spawnFn }, attachmentsDir: join(tmp, 'adjuntos') });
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

test('misión en equipo: el proyecto y los adjuntos llegan al coordinador y a cada paso; un servidor no vale', async () => {
  assert.equal((await call('POST', '/api/objectives', { description: 'Algo', project: 'srv:web' })).status, 400);
  assert.equal((await call('POST', '/api/objectives', { description: 'Algo', project: 'no-existe' })).status, 400);
  const o = (await call('POST', '/api/objectives', { description: 'Revisa el informe adjunto', project: 'proj', autorun: true })).body;
  assert.equal(o.project, 'proj');
  const up = await fetch(`${base}/api/tasks/${o.id}/attachments?name=informe.txt`, { method: 'POST', body: Buffer.from('datos') });
  assert.equal(up.status, 201);
  const from = prompts.length;
  planMode = 'read';
  await call('POST', `/api/tasks/${o.id}/run`, {});
  await waitFor(() => { const k = app.db.children(o.id); return k.length === 3 && k.every((x) => x.status === 'review'); });
  planMode = 'edit';
  const mine = prompts.slice(from);
  assert.equal(mine.length, 4); // el plan y sus tres pasos
  for (const p of mine) assert.match(p, /«informe\.txt»/);
  assert.match(mine[0], /eligió el proyecto «proj»/);
  for (const a of argsOf.slice(from)) assert.ok(a.includes(join(tmp, 'adjuntos', String(o.id))));
  prompts.length = argsOf.length = from; // que las demás pruebas no vean estos textos
});

test('misión en equipo: motor, modelo y revisores de las opciones avanzadas', async () => {
  for (const bad of [{ engine: 'inventado' }, { model: 'mal modelo' }, { review: ['nadie'] }]) assert.equal((await call('POST', '/api/objectives', { description: 'Algo', ...bad })).status, 400);
  const o = (await call('POST', '/api/objectives', { description: 'Mejora las guías', engine: 'claude', model: 'opus', review: ['security'], autorun: true })).body;
  const from = prompts.length;
  planMode = 'read';
  await call('POST', `/api/tasks/${o.id}/run`, {});
  await waitFor(() => { const k = app.db.children(o.id); return k.length === 4 && k.every((x) => x.status === 'review'); });
  planMode = 'edit';
  const kids = app.db.children(o.id);
  const steps = kids.slice(0, 3); const rev = kids[3];
  assert.ok(steps.every((s) => s.engine === 'claude' && s.model === 'opus' && !s.chain.length));
  assert.deepEqual([rev.agent, rev.mode, rev.orch, rev.model], ['security', 'read', 'review', null]);
  assert.deepEqual(rev.depends_on, steps.map((s) => s.id));
  assert.ok(!argsOf[from].includes('opus')); // el plan no usa el modelo de los pasos
  assert.equal(argsOf.slice(from).filter((a) => a.includes('opus')).length, 3);
  const last = prompts.slice(from).find((p) => p.includes('Eres quien revisa'));
  for (const s of steps) assert.ok(last.includes(`Resultado del paso previo #${s.id}`));
  assert.equal(app.db.listTasks().filter((t) => t.review_of).length, 0); // una sola revisión, no una por paso
  prompts.length = argsOf.length = from;
});

test('equipo en un servidor: por turnos, con lo que hizo el anterior, sin lanzarse solo y sin dar acceso a quien no toca', async () => {
  assert.equal((await call('PUT', '/api/servers', { servers: [{ name: 'web', host: '10.0.0.5', user: 'deploy', env: 'prod' }] })).status, 200);
  await call('PUT', '/api/orchestration', { mode: 'individual' });
  planMode = 'read'; planProjects = ['srv:web', 'srv:web', null];
  const from = prompts.length;
  const o = (await call('POST', '/api/objectives', { description: 'Arregla la web', project: 'srv:web', review: ['security'], autorun: true })).body;
  assert.equal((await call('POST', `/api/tasks/${o.id}/run`, {})).status, 202); // planificar no pide permiso: no entra al servidor
  await waitFor(() => app.db.getTask(o.id).status === 'review');
  assert.notEqual(app.db.getTask(o.id).mode, 'infra');
  assert.ok(!argsOf[from].includes('--allowedTools')); // el coordinador no recibe la herramienta del servidor
  assert.match(prompts[from], /servidor «web» \(prod\)/);
  const [a, b, c, rev] = app.db.children(o.id);
  assert.deepEqual([a, b, c, rev].map((s) => s.status), ['backlog', 'backlog', 'backlog', 'backlog']); // aunque pediste lanzarlo solo
  assert.deepEqual([a, b, c, rev].map((s) => [s.project, s.mode]), [['srv:web', 'infra'], ['srv:web', 'infra'], [null, 'read'], [null, 'read']]);
  assert.deepEqual(b.depends_on, [a.id]); // el plan no lo decía: lo pone la oficina
  assert.equal((await call('POST', `/api/tasks/${o.id}/launch`, {})).body.needsConfirm, true);

  // otra misión tuya está dentro del servidor: el equipo espera su turno
  const solo = app.db.createTask({ title: 'Otra', agent: 'docs', project: 'srv:web', mode: 'infra' });
  app.db.updateTask(solo.id, { status: 'running' });
  await call('POST', `/api/tasks/${o.id}/launch`, { confirm: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual([a, b, c].map((s) => app.db.getTask(s.id).status), ['queued', 'queued', 'queued']);
  assert.match(app.runner.snapshot().waiting.find((w) => w.id === c.id).reason, /en el equipo: va después de/);
  assert.match(app.runner.snapshot().waiting.find((w) => w.id === a.id).reason, /espera su turno/);
  app.db.updateTask(solo.id, { status: 'done' });
  inside.length = 0;
  app.runner.kick();
  await waitFor(() => app.db.getTask(rev.id).status === 'review');
  assert.equal(Math.max(...inside), 1); // nunca dos a la vez
  const second = prompts.slice(from).find((p) => p.includes('POR TURNOS') && p.includes(`Resultado del paso previo #${a.id}`));
  assert.match(second, /hecho/);

  // si uno falla, el siguiente no entra
  failAgent = 'backend';
  const o2 = (await call('POST', '/api/objectives', { description: 'Otra vez', project: 'srv:web' })).body;
  await call('POST', `/api/tasks/${o2.id}/run`, {});
  await waitFor(() => app.db.getTask(o2.id).status === 'review');
  await call('POST', `/api/tasks/${o2.id}/launch`, { confirm: true });
  await waitFor(() => app.db.children(o2.id)[1].status === 'failed');
  assert.match(app.db.children(o2.id)[1].error, /falló/);
  assert.equal(app.db.children(o2.id)[1].started_at, null);
  failAgent = null; planProjects = null; planMode = 'edit';
  prompts.length = argsOf.length = from;
});

test('equipo: por turnos en todo; un fallo no frena a quien no lo necesita, y se entera', async () => {
  planMode = 'read'; failAgent = 'backend';
  const from = prompts.length; let most = 0;
  const watch = setInterval(() => { most = Math.max(most, app.db.listTasks().filter((t) => t.parent_id && t.status === 'running').length); }, 1);
  const o = (await call('POST', '/api/objectives', { description: 'Tres miradas', autorun: true })).body;
  await call('POST', `/api/tasks/${o.id}/run`, {});
  await waitFor(() => app.db.children(o.id).length === 3 && app.db.children(o.id)[2].status === 'review');
  clearInterval(watch);
  const [a, b, c] = app.db.children(o.id);
  assert.ok(most <= 1);
  assert.deepEqual([a.status, b.status, c.status], ['failed', 'review', 'review']);
  assert.deepEqual(c.depends_on, []); // el plan no lo pedía: solo espera su turno
  assert.ok(a.finished_at <= b.started_at && b.finished_at <= c.started_at);
  const last = prompts.at(-1);
  assert.ok(last.includes(`El paso #${a.id} (Paso 0) FALLÓ`) && last.includes(`Resultado del paso previo #${b.id}`) && last.includes('POR TURNOS'));
  failAgent = null; planMode = 'edit';
  prompts.length = argsOf.length = from;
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

test('super agentes por modo: el creado en marketing trabaja en marketing y los equipos no mezclan modos', async () => {
  const mk = (b) => call('POST', '/api/objectives', { description: 'Lanzar la app', ...b });
  await call('PUT', '/api/orchestration', { mode: 'custom' });
  app.db.setSpaces({ active: 'marketing' }); // sin pasar por la API: no instala agentes
  try {
    assert.equal((await mk({ orch: 'custom' })).status, 409); // «api-segura» es de sistemas
    assert.equal((await mk({})).body.orch, null); // lo recordado no sirve aquí: coordinador
    assert.equal(app.db.orchestration(), 'custom'); // y no se olvida lo que elegiste
    writeFileSync(join(agentsDir, 'seo.md'), '---\nname: seo\ndescription: "SEO"\n---\ncuerpo');
    const other = (await call('POST', '/api/orchestration/supers', { name: 'solo-sis', theme: 'Sistemas', sources: ['backend', 'docs'] })).body;
    assert.deepEqual(other.agents.find((a) => a.name === 'solo-sis').spaces, ['sistemas']); // todas sus personalidades son del otro modo
    const made = (await call('POST', '/api/orchestration/supers', { name: 'lanzamiento', theme: 'Lanzar', sources: ['backend', 'seo'] })).body;
    assert.deepEqual(made.agents.find((a) => a.name === 'lanzamiento').spaces, ['marketing']);
    const run = async (agent) => {
      planAgents = [agent];
      const o = (await mk({ orch: 'custom' })).body;
      await call('POST', `/api/tasks/${o.id}/run`, {});
      await waitFor(() => app.db.children(o.id).length || app.db.getTask(o.id).status === 'failed');
      return app.db.children(o.id).map((c) => [c.agent, c.space]);
    };
    assert.deepEqual(await run('api-segura'), []); // el plan lo rechaza
    assert.deepEqual(await run('lanzamiento'), [['lanzamiento', 'marketing']]);
  } finally {
    for (const n of ['lanzamiento', 'solo-sis']) await call('DELETE', `/api/orchestration/supers/${n}`);
    rmSync(join(agentsDir, 'seo.md'), { force: true });
    app.db.setSpaces({ active: 'sistemas' });
  }
});

test('la forma de organizar el equipo se elige en la misión y se recuerda', async () => {
  const mk = async (body) => (await call('POST', '/api/objectives', { description: 'Algo', skin: 'jedi', ...body }));
  assert.equal((await mk({ orch: 'inventada' })).status, 400);
  assert.equal((await mk({ orch: 'synced' })).body.orch, 'synced:jedi');
  assert.equal((await call('GET', '/api/orchestration')).body.mode, 'synced');
  assert.equal((await mk({})).body.orch, 'synced:jedi');
  assert.equal((await mk({ orch: 'individual' })).body.orch, null);
  assert.equal((await mk({ orch: 'custom' })).body.orch, 'custom'); // hay un super agente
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
