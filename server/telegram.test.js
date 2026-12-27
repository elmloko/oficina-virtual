// Bot de Telegram con Telegram simulado (no se puede probar contra el servicio real sin un token) y la API real en memoria.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-tg-'));
mkdirSync(join(tmp, 'agents')); mkdirSync(join(tmp, 'htdocs', 'proj'), { recursive: true });
writeFileSync(join(tmp, 'htdocs', 'proj', 'composer.json'), '{}');
for (const a of ['reviewer', 'backend']) writeFileSync(join(tmp, 'agents', `${a}.md`), `---\nname: ${a}\ndescription: "${a}"\n---\ncuerpo\n`);
process.env.HTDOCS_ROOT = join(tmp, 'htdocs');
process.env.AGENTS_DIR = join(tmp, 'agents');
process.env.WORKTREES_DIR = join(tmp, 'wt');
process.env.DOCS_ROOT = join(tmp, 'docs');

const { openDb } = await import('./db.js');
const { createApp } = await import('./index.js');
const { createTelegramBot, createTelegram, parseAllowed, HELP } = await import('./telegram.js');

after(() => rmSync(tmp, { recursive: true, force: true }));
const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('timeout esperando condición');
};

const TOKEN = '123456:SECRET-TOKEN';

/** Telegram falso: guarda los mensajes enviados y entrega las actualizaciones que se le encolen. */
function fakeTelegram() {
  const sent = []; const queue = []; const calls = []; const docs = [];
  const fetchFn = async (url, init) => {
    const method = url.split('/').pop();
    if (method === 'getMe') return url.includes('MALO') ? Response.json({ ok: false, description: 'Unauthorized' }, { status: 401 }) : Response.json({ ok: true, result: { username: 'mi_oficina_bot' } });
    if (method === 'sendDocument') { const doc = init.body.get('document'); docs.push({ chat: init.body.get('chat_id'), caption: init.body.get('caption'), name: doc.name, text: await doc.text() }); return Response.json({ ok: true, result: {} }); }
    const body = JSON.parse(init.body);
    calls.push({ url, method, body });
    if (method === 'sendMessage') { sent.push(body); return Response.json({ ok: true, result: {} }); }
    if (method === 'getUpdates') { await new Promise((r) => setTimeout(r, 5)); return Response.json({ ok: true, result: queue.splice(0) }); }
    return Response.json({ ok: false, description: 'método desconocido' }, { status: 404 });
  };
  const msg = (text, chatId = 42, type = 'private') => ({ update_id: calls.length + 1, message: { text, chat: { id: chatId, type } } });
  const tap = (data, chatId = 42, type = 'private') => ({ update_id: calls.length + 1, callback_query: { id: 'cq', data, message: { chat: { id: chatId, type } } } });
  const answerTo = (quoted, text) => { const u = msg(text); u.message.reply_to_message = { from: { is_bot: true }, text: quoted }; return u; };
  const buttons = () => (sent.at(-1).reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data);
  return { fetchFn, sent, docs, queue, calls, msg, tap, answerTo, buttons };
}

// ---------- configuración ----------
test('parseAllowed: solo ids numéricos', () => {
  assert.deepEqual([...parseAllowed('123, 456;-789 abc 1x')], ['123', '456', '-789']);
  assert.equal(parseAllowed(undefined).size, 0);
});

// ---------- seguridad ----------
test('ignora a desconocidos, grupos y mensajes sin texto; solo el log del servidor ve el id', async () => {
  const tg = fakeTelegram();
  const warns = [];
  let apiCalls = 0;
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api: async () => { apiCalls++; return { status: 200, body: {} }; }, fetchFn: tg.fetchFn, logger: { warn: (m) => warns.push(m), info() {}, error() {} } });
  assert.equal(await bot.handleUpdate(tg.msg('/estado', 999)), null);
  assert.equal(await bot.handleUpdate(tg.msg('/estado', 42, 'group')), null); // aunque el id coincida, solo chats privados
  assert.equal(await bot.handleUpdate({ update_id: 1, message: { chat: { id: 42, type: 'private' } } }), null);
  assert.equal(await bot.handleUpdate({ update_id: 2, edited_message: { text: '/estado', chat: { id: 42, type: 'private' } } }), null);
  assert.equal(tg.sent.length, 0, 'a un desconocido no se le responde nada');
  assert.equal(apiCalls, 0);
  assert.match(warns[0], /id 999/);
});

// ---------- comandos con una API simulada ----------
function fakeApi(handlers) {
  const log = [];
  const api = async (method, path, body) => { log.push({ method, path, body }); const h = handlers[`${method} ${path}`] ?? handlers.default; return h ? h(body) : { status: 404, body: { error: 'No existe' } }; };
  return { api, log };
}
const state = (tasks, extra = {}) => ({ status: 200, body: { tasks, stats: { active: { claude: 1, ollama: 0 }, limit: { claude: 2, ollama: 1 }, waiting: 3, paused: false }, costs: { today: 1.234, daily_budget_usd: 5 }, ...extra } });
const T = (id, o = {}) => ({ id, title: `t${id}`, agent: 'reviewer', status: 'review', kind: 'task', result: 'ok', error: null, cost_usd: 0, finished_at: 'x', ...o });

test('/ayuda, comando desconocido, /estado y /pendientes', async () => {
  const tg = fakeTelegram();
  const { api } = fakeApi({ 'GET /api/state': () => state([T(1), T(2, { result: '¿Cuál tenant uso?' }), T(3, { status: 'failed' }), T(4, { status: 'done' })]) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  assert.equal(await bot.handleUpdate(tg.msg('/ayuda')), HELP);
  assert.match(await bot.handleUpdate(tg.msg('/hola')), /No conozco ese comando/);
  assert.match(await bot.handleUpdate(tg.msg('/ayuda@MiBot')), /Comandos/); // formato de los grupos/menú
  const estado = await bot.handleUpdate(tg.msg('/estado'));
  assert.match(estado, /Claude 1\/2 · Ollama 0\/1 · 3 en espera/);
  assert.match(estado, /Hoy: \$1\.23 de \$5/);
  assert.match(estado, /3 misión\(es\) esperan/);
  const pend = await bot.handleUpdate(tg.msg('/pendientes'));
  assert.ok(pend.indexOf('#2') < pend.indexOf('#3') && pend.indexOf('#3') < pend.indexOf('#1'), 'pregunta, luego fallida, luego por revisar');
  assert.doesNotMatch(pend, /#4/);
  assert.equal(tg.sent.at(-1).chat_id, 42);
  assert.equal(tg.sent.at(-1).parse_mode, undefined, 'texto plano: el contenido de las misiones nunca se interpreta');
});

test('/nueva crea una misión de SOLO LECTURA y la lanza; valida el formato y limita el ritmo', async () => {
  const tg = fakeTelegram();
  let id = 10; let t0 = 1_000_000;
  const { api, log } = fakeApi({
    'POST /api/tasks': () => ({ status: 201, body: { id: ++id } }),
    default: () => ({ status: 202, body: {} }),
  });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn, now: () => t0 });
  assert.match(await bot.handleUpdate(tg.msg('/nueva')), /Uso:/);
  const r = await bot.handleUpdate(tg.msg('/nueva reviewer @proj: revisar guías'));
  assert.match(r, /Misión #11 lanzada/);
  assert.deepEqual(log[0], { method: 'POST', path: '/api/tasks', body: { title: 'revisar guías', description: '', agent: 'reviewer', project: 'proj', mode: 'read', engine: 'auto' } });
  assert.deepEqual(log[1], { method: 'POST', path: '/api/tasks/11/run', body: {} }); // sin confirm:true, jamás
  await bot.handleUpdate(tg.msg('/nueva backend: sin proyecto'));
  assert.equal(log.at(-2).body.project, '');
  for (let i = 0; i < 3; i++) await bot.handleUpdate(tg.msg(`/nueva reviewer: n${i}`));
  assert.match(await bot.handleUpdate(tg.msg('/nueva reviewer: demasiadas')), /Límite alcanzado/);
  t0 += 11 * 60_000; // pasada la ventana vuelve a funcionar
  assert.match(await bot.handleUpdate(tg.msg('/nueva reviewer: ahora sí')), /lanzada/);
});

test('/nueva muestra los errores de la API (agente desconocido, proyecto inválido)', async () => {
  const tg = fakeTelegram();
  const { api } = fakeApi({ 'POST /api/tasks': () => ({ status: 400, body: { error: 'Agente desconocido' } }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  assert.equal(await bot.handleUpdate(tg.msg('/nueva fantasma: x')), '✖ Agente desconocido');
});

test('/ver, /responder, /aprobar y /cancelar; responder a una misión que edita pide confirmar en la oficina', async () => {
  const tg = fakeTelegram();
  const long = 'x'.repeat(6000);
  const { api, log } = fakeApi({
    'GET /api/state': () => state([T(5, { result: long, cost_usd: 0.5 }), T(6, { status: 'failed', error: 'boom', result: null })]),
    'POST /api/tasks/5/reply': () => ({ status: 202, body: {} }),
    'POST /api/tasks/6/reply': () => ({ status: 409, body: { needsConfirm: true, error: 'x' } }),
    'PATCH /api/tasks/5': () => ({ status: 200, body: {} }),
    'POST /api/tasks/5/cancel': () => ({ status: 200, body: {} }),
    'PATCH /api/tasks/9': () => ({ status: 400, body: { error: 'Cambio de estado no permitido' } }),
  });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  await bot.handleUpdate(tg.msg('/ver #5'));
  assert.ok(tg.sent.at(-1).text.length < 4096, 'cabe en un mensaje de Telegram');
  assert.match(tg.sent.at(-1).text, /recortado/);
  assert.match(await bot.handleUpdate(tg.msg('/ver 6')), /Error: boom[\s\S]*sin resultado/);
  assert.match(await bot.handleUpdate(tg.msg('/ver 99')), /No existe/);
  assert.match(await bot.handleUpdate(tg.msg('/ver')), /Uso/);
  assert.match(await bot.handleUpdate(tg.msg('/responder 5 sí, el tenant 7')), /Respuesta enviada/);
  assert.deepEqual(log.find((l) => l.path === '/api/tasks/5/reply').body, { text: 'sí, el tenant 7' }); // nunca confirm:true
  assert.match(await bot.handleUpdate(tg.msg('/responder 6 hola')), /confirmarlo en la oficina/);
  assert.match(await bot.handleUpdate(tg.msg('/responder 5')), /Uso/);
  assert.match(await bot.handleUpdate(tg.msg('/aprobar 5')), /completada/);
  assert.equal(await bot.handleUpdate(tg.msg('/aprobar 9')), '✖ Cambio de estado no permitido');
  assert.match(await bot.handleUpdate(tg.msg('/cancelar 5')), /cancelada/);
  assert.equal(log.some((l) => /apply|discard/.test(l.path)), false, 'desde Telegram no se aplican ni descartan cambios');
});

// ---------- texto suelto, botones y archivos ----------
test('texto suelto: propone la misión y solo la crea al pulsar Lanzar, una vez', async () => {
  const tg = fakeTelegram();
  const { api, log } = fakeApi({
    'POST /api/dispatch/preview': () => ({ status: 200, body: { agent: 'reels', sure: true } }),
    'POST /api/tasks': () => ({ status: 201, body: { id: 9, agent: 'reels' } }), 'POST /api/tasks/9/run': () => ({ status: 202, body: {} }),
  });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42', '43']), api, fetchFn: tg.fetchFn });
  assert.match(await bot.handleUpdate(tg.msg('5 ideas de reels')), /Lo haría: reels/);
  assert.deepEqual(tg.buttons(), ['go:1', 'drop:1']);
  assert.equal(log.some((l) => l.path === '/api/tasks'), false, 'todavía no crea nada');
  assert.match(await bot.handleUpdate(tg.tap('go:1', 43)), /ya no está/, 'otro chat no lanza lo tuyo');
  assert.match(await bot.handleUpdate(tg.tap('go:1')), /Misión #9 lanzada \(reels/);
  assert.match(await bot.handleUpdate(tg.tap('go:1')), /ya no está/, 'un doble toque no la duplica');
  const made = log.filter((l) => l.path === '/api/tasks');
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].body.title, made[0].body.agent, made[0].body.mode], ['5 ideas de reels', 'auto', 'read']);
});

test('/nueva sin agente usa el automático aunque el texto lleve dos puntos', async () => {
  const tg = fakeTelegram();
  const { api, log } = fakeApi({ 'POST /api/tasks': () => ({ status: 201, body: { id: 1 } }), default: () => ({ status: 202, body: {} }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  for (const [text, agent, project, title] of [['ideas para reels: cafetería', 'auto', '', 'ideas para reels: cafetería'], ['auto @proj: revisar', 'auto', 'proj', 'revisar'], ['@proj: revisar', 'auto', 'proj', 'revisar'], ['revisa https://x.com/a', 'auto', '', 'revisa https://x.com/a']]) {
    await bot.handleUpdate(tg.msg(`/nueva ${text}`));
    const b = log.findLast((l) => l.path === '/api/tasks').body;
    assert.deepEqual([b.agent, b.project, b.title], [agent, project, title]);
  }
});

test('responder a un mensaje del bot contesta a esa misión; a una lista, pregunta a cuál', async () => {
  const tg = fakeTelegram();
  const { api, log } = fakeApi({ 'POST /api/tasks/7/reply': () => ({ status: 202, body: {} }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  for (const q of ['Te hace una pregunta · #7 Título\n\n¿El #3 o el #4?', '#7 Título\nreviewer', '✔ Misión #7 lanzada (x)', '✔ Respuesta enviada a #7: el agente']) assert.match(await bot.handleUpdate(tg.answerTo(q, 'el azul')), /Respuesta enviada a #7/);
  assert.deepEqual(log[0].body, { text: 'el azul' });
  assert.match(await bot.handleUpdate(tg.answerTo('#7 · Falló · a\n   t\n#8 · Falló · b\n   t', 'el azul')), /A cuál/);
  assert.equal(log.length, 4);
});

test('botones: los ajenos, de grupo o inventados se ignoran; /modo cambia de modo', async () => {
  const tg = fakeTelegram();
  const spaces = { active: 'sistemas', list: [{ id: 'sistemas', label: 'Sistemas', icon: 'S', enabled: true }, { id: 'marketing', label: 'Marketing', icon: 'M', enabled: true }] };
  const { api, log } = fakeApi({ 'GET /api/spaces': () => ({ status: 200, body: spaces }), 'PUT /api/spaces': () => ({ status: 200, body: {} }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  for (const u of [tg.tap('modo:marketing', 999), tg.tap('modo:marketing', 42, 'group'), tg.tap('constructor:1'), tg.tap('../x')]) assert.equal(await bot.handleUpdate(u), null);
  assert.equal(log.length, 0);
  assert.match(await bot.handleUpdate(tg.msg('/modo')), /Modo actual: Sistemas/);
  assert.deepEqual(tg.buttons(), ['modo:sistemas', 'modo:marketing']);
  assert.match(await bot.handleUpdate(tg.tap('modo:marketing')), /en modo M Marketing/);
  assert.deepEqual(log.at(-1).body, { active: 'marketing' });
  assert.match(await bot.handleUpdate(tg.msg('/modo otro')), /Uso/);
});

test('archivos: solo la última versión, se envían al pedirlos y se respeta el tope de 50 MB', async () => {
  const tg = fakeTelegram();
  const files = [{ id: 3, task_id: 5, name: 'web/plan.csv', size: 4, title: 'Plan' }, { id: 1, task_id: 5, name: 'web/plan.csv', size: 4, title: 'Plan' }, { id: 2, task_id: 5, name: 'video.mp4', size: 60_000_000, title: 'Plan' }];
  const { api } = fakeApi({ 'GET /api/files': () => ({ status: 200, body: files }), 'GET /api/tasks/5/files': () => ({ status: 200, body: files }), 'GET /api/state': () => state([T(5, { result: 'y'.repeat(5000) })]) });
  const asked = [];
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn, download: async (id) => { asked.push(id); return Buffer.from('a,b\n'); } });
  await bot.handleUpdate(tg.msg('/ver 5'));
  assert.deepEqual(tg.buttons(), ['file:3', 'file:2', 'full:5', 'ok:5']);
  await bot.handleUpdate(tg.msg('/archivos'));
  assert.deepEqual(tg.buttons(), ['file:3', 'file:2']);
  assert.equal(await bot.handleUpdate(tg.tap('file:3')), null);
  assert.deepEqual(tg.docs[0], { chat: '42', caption: '#5 Plan', name: 'plan.csv', text: 'a,b\n' });
  assert.match(await bot.handleUpdate(tg.tap('file:2')), /50 MB/);
  assert.deepEqual(asked, [3], 'el archivo enorme ni se lee');
  await bot.handleUpdate(tg.tap('full:5'));
  assert.equal(tg.docs[1].text.length, 5000);
});

// ---------- editar y aplicar ----------
test('edición apagada: no se ofrece, y los botones viejos tampoco actúan', async () => {
  const tg = fakeTelegram(); let on = true;
  const { api, log } = fakeApi({ 'GET /api/state': () => state([T(5, { mode: 'edit', change_state: 'pending' })], { projects: [{ name: 'proj', path: 'x' }] }), 'GET /api/tasks/5/changes': () => ({ status: 200, body: { state: 'pending', files: [{ path: 'a', status: 'M', additions: 1, deletions: 0 }], patch: 'p' } }), 'POST /api/tasks/5/reply': () => ({ status: 409, body: { needsConfirm: true } }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn, canEdit: () => on, isolates: async () => false });
  assert.match(await bot.handleUpdate(tg.msg('/editar @proj: algo')), /DIRECTAMENTE y no se podrá revertir/);
  assert.deepEqual(tg.buttons(), ['goedit:1', 'drop:1']);
  await bot.handleUpdate(tg.msg('/cambios 5'));
  const apply = tg.buttons().find((b) => b.startsWith('apply:'));
  await bot.handleUpdate(tg.tap(apply));
  const yes = tg.buttons()[0];
  on = false;
  for (const u of [tg.tap('goedit:1'), tg.tap(apply), tg.tap(yes), tg.msg('/editar @proj: algo'), tg.msg('/responder 5 hola')]) assert.match(await bot.handleUpdate(u), /está apagado/);
  await bot.handleUpdate(tg.msg('/cambios 5'));
  assert.deepEqual(tg.buttons(), ['diff:5'], 'ver sí; aplicar no');
  await bot.handleUpdate(tg.msg('hola'));
  assert.deepEqual(tg.buttons(), ['go:3', 'drop:3']);
  assert.equal(log.some((l) => l.body?.confirm || l.path === '/api/tasks'), false);
});

test('una misión de servidor o de control total no se puede continuar desde el celular', async () => {
  const tg = fakeTelegram();
  const { api, log } = fakeApi({ 'GET /api/state': () => state([T(5, { mode: 'full' }), T(6, { mode: 'infra' })]), default: () => ({ status: 409, body: { needsConfirm: true } }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn, canEdit: () => true });
  for (const id of [5, 6]) { assert.match(await bot.handleUpdate(tg.msg(`/responder ${id} sigue`)), /confirmarlo en la oficina/); assert.deepEqual(tg.buttons(), []); }
  assert.equal(log.some((l) => l.body?.confirm), false);
});

test('integración con git real: editar en copia, responder, aplicar lo visto y descartar', async () => {
  const repo = join(tmp, 'htdocs', 'repo'); mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8' });
  writeFileSync(join(repo, 'composer.json'), '{}'); writeFileSync(join(repo, 'a.txt'), 'v0\n');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  let n = 0;
  const spawnFn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => { child.stdout.end(); child.emit('close', 143); };
    child.stdin.resume();
    child.stdin.on('end', () => setImmediate(() => { writeFileSync(join(opts.cwd, 'a.txt'), `v${++n}\n`); child.stdout.write(JSON.stringify({ type: 'result', result: 'Hecho', total_cost_usd: 0 }) + '\n'); child.stdout.end(); child.emit('close', 0); }));
    return child;
  };
  const app = createApp({ db: openDb(':memory:'), runnerOpts: { spawnFn }, attachmentsDir: join(tmp, 'att2'), deliverablesDir: join(tmp, 'ent2') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => ({})) }; };
  const file = () => readFileSync(join(repo, 'a.txt'), 'utf8').trim();
  const finished = (id) => waitFor(() => app.db.getTask(id).status === 'review' && app.db.getTask(id), 15_000);
  try {
    const tg = fakeTelegram();
    const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn, canEdit: () => app.db.telegramEdit() });
    const tap = (prefix) => { const b = tg.buttons().find((x) => x.startsWith(prefix)); assert.ok(b, `${prefix} en ${tg.buttons()}`); return bot.handleUpdate(tg.tap(b)); };

    // texto → editar → elegir proyecto → confirmar
    await bot.handleUpdate(tg.msg('cambia a.txt'));
    assert.match(await tap('edit:'), /En qué proyecto/);
    const row = tg.sent.at(-1).reply_markup.inline_keyboard.flat().find((b) => b.text.includes('repo'));
    assert.match(await bot.handleUpdate(tg.tap(row.callback_data)), /EDITAR[\s\S]*Trabajará en una copia/);
    assert.equal(app.db.listTasks().length, 0, 'sin confirmar no se crea nada');
    assert.match(await tap('goedit:'), /Misión #1 lanzada \(.*puede editar/);
    const t = await finished(1);
    assert.deepEqual([t.mode, t.project, t.change_state], ['edit', 'repo', 'pending']);
    assert.equal(file(), 'v0', 'el proyecto real no cambia');
    await bot.notifyOnce();
    assert.match(tg.sent.at(-1).text, /cambios por aplicar/);

    assert.match(await tap('cambios:'), /✎ a\.txt \+1 −1/);
    const stale = tg.buttons().find((b) => b.startsWith('apply:'));
    await tap('diff:');
    assert.match(tg.docs[0].text, /\+v1/);

    // confirmación abierta + el agente vuelve a editar: no se aplica lo que no viste
    await bot.handleUpdate(tg.tap(stale)); const staleYes = tg.buttons()[0];
    assert.match(await bot.handleUpdate(tg.msg('/responder 1 otra versión')), /puede EDITAR/);
    assert.match(await tap('yes:'), /Respuesta enviada a #1/);
    await waitFor(() => n === 2); await finished(1);
    assert.match(await bot.handleUpdate(tg.tap(staleYes)), /no hice nada/);
    assert.match(await bot.handleUpdate(tg.tap(stale)), /revísalos otra vez/);
    assert.equal(file(), 'v0');

    // aplicar lo que sí viste, una sola vez
    await bot.handleUpdate(tg.msg('/cambios 1'));
    assert.match(await tap('apply:'), /¿Aplico los cambios de #1/);
    const yes = tg.buttons()[0];
    assert.equal(file(), 'v0', 'todavía falta confirmar');
    assert.match(await bot.handleUpdate(tg.tap(yes)), /aplicados a tu proyecto/);
    assert.equal(file(), 'v2');
    assert.match(await bot.handleUpdate(tg.tap(yes)), /ya no está/);
    assert.match(await bot.handleUpdate(tg.msg('/cambios 1')), /ya se aplicaron/);

    // descartar, y un proyecto con cambios tuyos sin guardar no se toca
    await bot.handleUpdate(tg.msg('/editar reviewer @repo: otra')); await tap('goedit:'); await finished(2);
    writeFileSync(join(repo, 'a.txt'), 'mío\n');
    await bot.handleUpdate(tg.msg('/cambios 2')); await tap('apply:');
    assert.match(await tap('yes:'), /cambios sin guardar/);
    assert.equal(file(), 'mío');
    await bot.handleUpdate(tg.msg('/cambios 2')); await tap('discard:');
    assert.match(await tap('yes:'), /descartados/);
    assert.equal(app.db.getTask(2).change_state, 'discarded');

    assert.equal((await api('PUT', '/api/telegram/edit', { enabled: false })).body.edit, false);
    assert.match(await bot.handleUpdate(tg.msg('/editar @repo: x')), /está apagado/);
  } finally { app.server.close(); app.server.closeAllConnections?.(); }
});

// ---------- conectar y vincular ----------
test('servicio: guarda el token en .env, vincula con un código de un uso y no revela el token', async () => {
  const tg = fakeTelegram(); const db = openDb(':memory:'); const env = {}; const envFile = join(tmp, 'uno.env'); let t = 1_000_000;
  const good = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ-abc';
  const svc = createTelegram({ db, env, envFile, api: async () => state([]), logger: { info() {}, warn() {}, error() {} }, fetchFn: tg.fetchFn, now: () => t, pollSeconds: 0 });
  try {
    svc.start(); assert.equal(svc.status().running, false, 'sin token no hace nada');
    assert.throws(() => svc.newCode(), /conecta el bot/);
    await assert.rejects(svc.setToken('hola'), /no parece un token/);
    await assert.rejects(svc.setToken('123456789:MALOxxxxxxxxxxxxxxxxxxxxxxxx'), /no reconoce/);
    assert.equal(env.TELEGRAM_BOT_TOKEN, undefined, 'un token rechazado no se guarda');
    await svc.setToken(good);
    assert.match(readFileSync(envFile, 'utf8'), /TELEGRAM_BOT_TOKEN=123456789:/);
    assert.equal(svc.status().username, 'mi_oficina_bot');
    const say = (text, chat = 77, type = 'private') => svc.bot().handleUpdate({ update_id: 1, message: { text, chat: { id: chat, type, first_name: 'Ana' } } });
    assert.equal(await say('123456'), null, 'sin código pedido no entra nadie');
    svc.newCode();
    const { code, link } = svc.status().pairing;
    assert.equal(link, `https://t.me/mi_oficina_bot?start=${code}`);
    assert.equal(await say(code, 77, 'group'), null);
    assert.match(await say(`/start ${code}`), /Celular vinculado/);
    assert.equal(await say(code, 88), null, 'el código ya se usó');
    assert.match(await say('/estado'), /Hoy:/);
    assert.deepEqual(svc.status().chats.map((c) => [c.id, c.name]), [['77', 'Ana']]);
    svc.newCode(); t += 11 * 60_000;
    assert.equal(svc.status().pairing, null, 'caduca');
    svc.newCode(); const c2 = svc.status().pairing.code; const bad = c2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await say(bad, 99);
    assert.equal(await say(c2, 99), null, 'tras 5 intentos el código se anula');
    assert.ok(!JSON.stringify([svc.status(), db.auditLog(50)]).includes(good), 'el token no sale en el estado ni en la auditoría');
    assert.equal(svc.unpair('77'), true);
    assert.equal(await say('/estado'), null, 'desvinculado: se le ignora al instante');
    svc.removeToken();
    assert.equal(svc.status().configured, false);
    assert.doesNotMatch(readFileSync(envFile, 'utf8'), /TELEGRAM_BOT_TOKEN/);
  } finally { svc.stop(); }
});

// ---------- avisos ----------
test('avisos: solo al cambiar de estado, sin repetir, preguntas con su texto y sin filtrar resultados largos', async () => {
  const tg = fakeTelegram();
  let tasks = [T(1, { status: 'running', finished_at: null }), T(2, { status: 'running', finished_at: null }), T(3, { status: 'review', result: 'viejo' })];
  const { api } = fakeApi({ 'GET /api/state': () => state(tasks) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42', '43']), api, fetchFn: tg.fetchFn });
  await bot.notifyOnce(); // primera lectura: solo toma nota, no avisa de lo que ya estaba
  assert.equal(tg.sent.length, 0);
  tasks = [T(1, { status: 'review', result: 'SECRETO del resultado largo', finished_at: 'a' }), T(2, { status: 'review', result: 'Hecho.\n\n¿Cuál tenant uso?', finished_at: 'b' }), T(3, { status: 'review', result: 'viejo' })];
  await bot.notifyOnce();
  await bot.notifyOnce(); // sin cambios: no repite
  const texts = tg.sent.map((s) => s.text);
  assert.equal(tg.sent.length, 4, '2 misiones x 2 chats autorizados');
  assert.ok(texts.some((x) => /Terminó · #1/.test(x) && /\/ver 1/.test(x)));
  assert.ok(texts.every((x) => !/SECRETO/.test(x)), 'el resultado no sale sin que lo pidas');
  assert.ok(texts.some((x) => /Te hace una pregunta · #2/.test(x) && /¿Cuál tenant uso\?/.test(x) && /\/responder 2/.test(x)));
  assert.deepEqual(new Set(tg.sent.map((s) => s.chat_id)), new Set(['42', '43']));
});

test('avisos: una misión muy rápida, lanzada o respondida desde Telegram, también avisa', async () => {
  const tg = fakeTelegram();
  let tasks = [];
  const { api } = fakeApi({ 'GET /api/state': () => state(tasks), 'POST /api/tasks': () => ({ status: 201, body: { id: 4 } }), default: () => ({ status: 202, body: {} }) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  await bot.handleUpdate(tg.msg('/nueva reviewer: rápida'));
  tasks = [T(4, { finished_at: 'a' })];
  await bot.notifyOnce(); await bot.notifyOnce();
  await bot.handleUpdate(tg.msg('/responder 4 otra vez'));
  tasks = [T(4, { finished_at: 'b' })];
  await bot.notifyOnce(); await bot.notifyOnce();
  assert.equal(tg.sent.filter((s) => /Terminó · #4/.test(s.text)).length, 2);
});

// ---------- el token no se filtra ----------
test('un fallo de Telegram no deja el token en los logs ni en la respuesta', async () => {
  const logs = [];
  const fetchFn = async (url) => { throw new Error(`fallo conectando a ${url}`); };
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api: async () => state([]), fetchFn, logger: { warn: (m) => logs.push(m), info() {}, error: (m) => logs.push(m) } });
  await bot.handleUpdate({ update_id: 1, message: { text: '/ayuda', chat: { id: 42, type: 'private' } } });
  await assert.rejects(bot.pollOnce(0));
  await bot.handleUpdate({ update_id: 1, message: { text: '/ayuda', chat: { id: 42, type: 'private' } } });
  assert.ok(logs.length >= 1);
  assert.ok(logs.every((l) => !l.includes('SECRET-TOKEN')), logs.join('|'));
});

// ---------- bucle de sondeo ----------
test('pollOnce procesa las actualizaciones y avanza el offset; start omite los mensajes anteriores al arranque', async () => {
  const tg = fakeTelegram();
  const { api } = fakeApi({ 'GET /api/state': () => state([]) });
  const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
  tg.queue.push({ update_id: 50, message: { text: '/ayuda', chat: { id: 42, type: 'private' } } });
  assert.equal(await bot.pollOnce(0), 1);
  assert.equal(tg.sent.length, 1);
  await bot.pollOnce(0);
  assert.equal(tg.calls.filter((c) => c.method === 'getUpdates').at(-1).body.offset, 51);

  const tg2 = fakeTelegram();
  tg2.queue.push({ update_id: 7, message: { text: '/nueva reviewer: viejo', chat: { id: 42, type: 'private' } } });
  let created = 0;
  const bot2 = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api: async (m, p) => { if (m === 'POST') created++; return { status: 200, body: {} }; }, fetchFn: tg2.fetchFn, pollSeconds: 0 });
  await bot2.start();
  await new Promise((r) => setTimeout(r, 100));
  bot2.stop();
  assert.equal(created, 0, 'el mensaje anterior al arranque no se ejecuta');
  assert.equal(tg2.sent.length, 0);
});

// ---------- integración con la API real ----------
test('integración: /nueva sobre la API real crea una misión de lectura y la ejecuta', async () => {
  const calls = [];
  const spawnFn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    calls.push(args);
    child.stdin.on('data', () => {}); // sin consumir el flujo, 'end' nunca se emite
    child.kill = () => { child.stdout.end(); child.emit('close', 143); };
    child.stdin.on('end', () => setImmediate(() => { child.stdout.write(JSON.stringify({ type: 'result', result: 'Sin hallazgos', total_cost_usd: 0.01 }) + '\n'); child.stdout.end(); child.emit('close', 0); }));
    return child;
  };
  const app = createApp({ db: openDb(':memory:'), runnerOpts: { spawnFn }, attachmentsDir: join(tmp, 'att') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const api = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => ({})) }; };
    const tg = fakeTelegram();
    const bot = createTelegramBot({ token: TOKEN, allowed: new Set(['42']), api, fetchFn: tg.fetchFn });
    assert.match(await bot.handleUpdate(tg.msg('/nueva reviewer @proj: revisar el módulo de guías')), /Misión #1 lanzada/);
    await waitFor(() => ['review', 'failed'].includes(app.db.getTask(1).status));
    assert.equal(app.db.getTask(1).status, 'review', String(app.db.getTask(1).error));
    const t = app.db.getTask(1);
    assert.deepEqual([t.mode, t.project, t.agent], ['read', 'proj', 'reviewer']);
    assert.equal(calls[0][calls[0].indexOf('--permission-mode') + 1], 'plan');
    assert.match(await bot.handleUpdate(tg.msg('/nueva fantasma: x')), /Agente desconocido/);
    assert.match(await bot.handleUpdate(tg.msg('/nueva reviewer @noexiste: x')), /Proyecto/);
    assert.match(await bot.handleUpdate(tg.msg('/ver 1')), /Sin hallazgos/);
    assert.match(await bot.handleUpdate(tg.msg('/aprobar 1')), /completada/);
    assert.equal(app.db.getTask(1).status, 'done');
    assert.equal((await api('GET', '/api/telegram')).body.configured, false);
    assert.equal((await api('PUT', '/api/telegram/token', { token: 'x' })).status, 400);
    assert.equal((await api('POST', '/api/telegram/pair')).status, 409);
    assert.equal((await api('DELETE', '/api/telegram/chats/5')).status, 404);
  } finally { app.server.close(); app.server.closeAllConnections?.(); }
});
