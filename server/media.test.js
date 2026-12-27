// Imágenes y videos con OpenRouter simulado (el real cobra por pieza), sobre la API real en memoria.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-media-'));
mkdirSync(join(tmp, 'agents')); mkdirSync(join(tmp, 'htdocs'));
for (const a of ['creador-imagenes', 'backend']) writeFileSync(join(tmp, 'agents', `${a}.md`), `---\nname: ${a}\ndescription: "${a}"\n---\nx\n`);
process.env.HTDOCS_ROOT = join(tmp, 'htdocs'); process.env.AGENTS_DIR = join(tmp, 'agents');
const { openDb } = await import('./db.js');
const { createApp } = await import('./index.js');
const { parseMedia, sniff, IMAGE_MODELS, VIDEO_MODELS } = await import('./media.js');
const { createTelegramBot } = await import('./telegram.js');
after(() => rmSync(tmp, { recursive: true, force: true }));

const KEY = 'sk-or-SECRETO-123';
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(20, 1)]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const wait = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timeout'); };

function fakeRouter() {
  const calls = []; const st = { image: () => Response.json({ data: [{ b64_json: PNG.toString('base64') }], usage: { cost: 0.03 } }), polls: 0, video: null };
  const fetchFn = async (url, init) => {
    calls.push({ url, body: init.body && JSON.parse(init.body), auth: init.headers.Authorization, redirect: init.redirect });
    if (url.endsWith('/images')) return st.image();
    if (url.endsWith('/credits')) return Response.json({ data: { total_credits: 10, total_usage: 2.5 } });
    if (url.endsWith('/videos')) return Response.json({ id: 'j1', polling_url: st.polling ?? 'https://openrouter.ai/api/v1/videos/j1', status: 'pending' }, { status: 202 });
    if (url.includes('/content')) return new Response(MP4);
    if (st.video) return st.video();
    return Response.json(++st.polls < 2 ? { status: 'in_progress' } : { status: 'completed', unsigned_urls: ['https://eu.openrouter.ai/api/v1/videos/j1/content?index=0'], usage: { cost: 0.41 } });
  };
  return { fetchFn, calls, st };
}

const ASK = `Aquí va:\n<<<IMAGEN café portada.png 4:5\nTaza de café, luz cálida\nIMAGEN>>>\n<<<VIDEO reel.mp4 9:16 7s\nVapor subiendo\nVIDEO>>>`;
async function office(t, { reply = () => ASK, env = { OPENROUTER_API_KEY: KEY } } = {}) {
  const prompts = []; const router = fakeRouter();
  const spawnFn = () => {
    const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough(); let p = '';
    c.kill = () => { c.stdout.end(); c.emit('close', 143); };
    c.stdin.on('data', (d) => { p += d; });
    c.stdin.on('end', () => setImmediate(() => { prompts.push(p); c.stdout.write(`${JSON.stringify({ type: 'result', result: reply(prompts.length), total_cost_usd: 0 })}\n`); c.stdout.end(); c.emit('close', 0); }));
    return c;
  };
  const logs = [];
  const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), subscribe() {}, list: () => [] };
  const dir = mkdtempSync(join(tmp, 'o-'));
  const db = openDb(':memory:');
  const app = createApp({ db, logger, runnerOpts: { spawnFn }, attachmentsDir: join(dir, 'a'), deliverablesDir: join(dir, 'e'), mediaOpts: { env, fetchFn: router.fetchFn, pollMs: 5 } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.close(); app.server.closeAllConnections?.(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => ({})) }; };
  const mission = async (agent = 'creador-imagenes') => {
    const { body } = await api('POST', '/api/tasks', { title: 'Campaña', agent, mode: 'read', engine: 'claude' });
    await api('POST', `/api/tasks/${body.id}/run`, {});
    await wait(() => db.getTask(body.id).status === 'review');
    return body.id;
  };
  const settled = (id) => wait(async () => { const l = (await api('GET', `/api/tasks/${id}/media`)).body; return l.every((m) => m.status !== 'running') && l; });
  return { app, api, base, db, router, prompts, logs, mission, settled };
}

test('parseMedia: nombre, proporción, duración, y lo que no es un pedido se deja igual', () => {
  const { text, items } = parseMedia(ASK);
  assert.deepEqual(items.map(({ prompt, ...x }) => x), [{ kind: 'image', name: 'café portada.png', ratio: '4:5', seconds: null }, { kind: 'video', name: 'reel.mp4', ratio: '9:16', seconds: 7 }]);
  assert.match(text, /🎨 \*\*café portada\.png\*\*[\s\S]*🎬 \*\*reel\.mp4\*\*/);
  assert.equal(parseMedia('<<<IMAGEN ../../x.png 99:1\nhola\nIMAGEN>>>').items[0].name, 'x.png');
  assert.equal(parseMedia('<<<IMAGEN ../../x.png 99:1\nhola\nIMAGEN>>>').items[0].ratio, null);
  for (const s of ['<<<IMAGEN a.png\n\nIMAGEN>>>', '<<<ARCHIVO a.md\nx\nARCHIVO>>>', 'texto']) assert.deepEqual(parseMedia(s), { text: s, items: [] });
  assert.equal(parseMedia(Array.from({ length: 12 }, (_, i) => `<<<IMAGEN i${i}.png\np\nIMAGEN>>>`).join('\n')).items.length, 8);
  assert.deepEqual([PNG, JPG, MP4, Buffer.from('<html>')].map(sniff), ['png', 'jpg', 'mp4', null]);
});

test('el agente pide, no se paga nada solo, y al pulsar Generar llega como archivo entregado', async (t) => {
  const o = await office(t);
  const id = await o.mission();
  assert.match(o.prompts[0], /SÍ genera imágenes y videos/);
  assert.equal(o.router.calls.length, 0, 'sin tu clic no se llama a OpenRouter');
  assert.doesNotMatch(o.db.getTask(id).result, /<<<|luz cálida/);
  const [img, vid] = (await o.api('GET', `/api/tasks/${id}/media`)).body;
  assert.equal(vid.seconds, 6, '7 s se ajusta a lo que admite el modelo; en empate, lo más barato'); assert.equal(vid.est_usd, 0.3);

  assert.equal((await o.api('POST', `/api/media/${img.id}/generate`)).status, 202);
  assert.equal((await o.api('POST', `/api/media/${img.id}/generate`)).status, 409, 'doble clic no paga dos veces');
  assert.equal((await o.api('POST', `/api/media/${vid.id}/generate`)).status, 202);
  const done = await o.settled(id);
  assert.deepEqual(done.map((m) => [m.status, m.cost_usd]), [['done', 0.03], ['done', 0.41]]);
  assert.deepEqual(o.db.deliverables(id).map((f) => [f.name, f.mime]).sort(), [['café portada.png', 'image/png'], ['reel.mp4', 'video/mp4']]);
  const raw = Buffer.from(await (await fetch(`${o.base}/api/files/${done[0].file_id}`)).arrayBuffer());
  assert.ok(raw.equals(PNG));
  const bodies = o.router.calls.filter((c) => c.body).map((c) => c.body);
  assert.deepEqual(bodies.find((b) => !b.duration), { model: IMAGE_MODELS[1].id, prompt: 'Taza de café, luz cálida', aspect_ratio: '4:5' });
  assert.deepEqual(bodies.find((b) => b.duration), { model: VIDEO_MODELS[0].id, prompt: 'Vapor subiendo', aspect_ratio: '9:16', duration: 6, resolution: '720p' });
  assert.ok(o.router.calls.every((c) => c.auth === `Bearer ${KEY}` && c.redirect === 'error'));
  assert.equal((await o.api('GET', '/api/media')).body.spent_today.toFixed(2), '0.44');
  assert.equal((await o.api('GET', '/api/media/balance')).body.usd, 7.5);
  assert.ok(!JSON.stringify([o.logs, o.prompts, (await o.api('GET', '/api/media')).body, o.db.auditLog(50)]).includes(KEY), 'la clave no sale');
});

test('corregir una pieza: el agente ve lo que pidió y sale la versión 2', async (t) => {
  const o = await office(t, { reply: (n) => `<<<IMAGEN a.png 1:1\nversión ${n}\nIMAGEN>>>` });
  const id = await o.mission();
  const first = (await o.api('GET', `/api/tasks/${id}/media`)).body[0];
  await o.api('POST', `/api/media/${first.id}/generate`); await o.settled(id);
  await o.api('POST', `/api/tasks/${id}/reply`, { text: 'más azul' });
  await wait(() => o.prompts.length === 2 && o.db.getTask(id).status === 'review');
  assert.match(o.prompts[1], /«a\.png» \(generado\): versión 1/);
  o.router.st.image = () => Response.json({ data: [{ b64_json: JPG.toString('base64') }], usage: { cost: 0.03 } });
  const next = (await o.api('GET', `/api/tasks/${id}/media`)).body.at(-1);
  assert.equal(next.turn, 1);
  await o.api('POST', `/api/media/${next.id}/generate`); await o.settled(id);
  assert.deepEqual(o.db.deliverables(id).map((f) => [f.name, f.turn]), [['a.png', 0], ['a.jpg', 1]], 'la extensión es la del contenido real');
});

test('sin clave, apagado o con un agente ajeno a marketing no se ofrece ni se genera', async (t) => {
  const none = await office(t, { env: {} });
  const a = await none.mission();
  assert.doesNotMatch(none.prompts[0], /SÍ genera/); assert.deepEqual((await none.api('GET', `/api/tasks/${a}/media`)).body, []);
  const o = await office(t);
  await o.mission('backend'); assert.doesNotMatch(o.prompts[0], /SÍ genera/);
  const id = await o.mission();
  await o.api('PUT', '/api/media', { enabled: false });
  const r = await o.api('POST', `/api/media/${(await o.api('GET', `/api/tasks/${id}/media`)).body[0].id}/generate`);
  assert.equal(r.status, 409); assert.match(r.body.error, /apagada/); assert.equal(o.router.calls.length, 0);
});

test('tope diario, ajustes inválidos e imágenes automáticas (los videos nunca)', async (t) => {
  const o = await office(t);
  for (const bad of [{ daily_usd: -1 }, { daily_usd: 'x' }, { daily_usd: '' }, { image_model: 'otro/caro' }, { auto_images: 'sí' }]) assert.equal((await o.api('PUT', '/api/media', bad)).status, 400);
  await o.api('PUT', '/api/media', { daily_usd: 0.1, auto_images: true });
  const id = await o.mission();
  const [img, vid] = await o.settled(id);
  assert.deepEqual([img.status, vid.status], ['done', 'pending']);
  const r = await o.api('POST', `/api/media/${vid.id}/generate`);
  assert.match(r.body.error, /tope de hoy: llevas \$0\.03 de \$0\.10/);
  assert.equal((await o.api('DELETE', `/api/media/${img.id}`)).status, 409);
  assert.equal((await o.api('DELETE', `/api/media/${vid.id}`)).status, 200);
  assert.deepEqual((await o.api('GET', `/api/tasks/${id}/media`)).body.map((m) => m.id), [img.id]);
});

test('errores claros: sin saldo, contenido que no es imagen, dirección ajena; se puede reintentar', async (t) => {
  const o = await office(t);
  const id = await o.mission();
  const [img, vid] = (await o.api('GET', `/api/tasks/${id}/media`)).body;
  const go = async (m) => { await o.api('POST', `/api/media/${m.id}/generate`); return (await o.settled(id)).find((x) => x.id === m.id); };
  o.router.st.image = () => Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 });
  let r = await go(img); assert.match(r.error, /no tiene saldo/); assert.equal(r.cost_usd, 0);
  o.router.st.image = () => Response.json({ data: [{ b64_json: Buffer.from('<html>').toString('base64') }], usage: { cost: 0.02 } });
  r = await go(img); assert.match(r.error, /no es una pieza válida/); assert.equal(r.cost_usd, 0.02, 'lo cobrado cuenta aunque no sirva');
  o.router.st.image = () => { throw new Error(`fetch failed ${KEY}`); };
  r = await go(img); assert.match(r.error, /conectar con OpenRouter/); assert.equal(r.cost_usd, 0.035, 'sin respuesta se cuenta por prudencia');
  assert.equal(o.db.media.spentToday().toFixed(3), '0.055');
  o.router.st.polling = 'https://malo.example/api/v1/videos/j1';
  r = await go(vid); assert.match(r.error, /dirección inesperada/);
  assert.ok(o.router.calls.every((c) => c.url.startsWith('https://openrouter.ai/')), 'la clave no viaja a otro sitio');
  o.router.st.polling = null; o.router.st.video = () => Response.json({ status: 'failed', error: 'contenido rechazado' });
  r = await go(vid); assert.match(r.error, /contenido rechazado/);
});

test('al reiniciar retoma el video sin volver a pedirlo y marca la imagen interrumpida', async (t) => {
  const o = await office(t);
  const id = await o.mission();
  const [img, vid] = (await o.api('GET', `/api/tasks/${id}/media`)).body;
  o.db.media.update(img.id, { status: 'running', est_usd: 0.035 });
  o.db.media.update(vid.id, { status: 'running', est_usd: 0.4, model: 'm', job_url: 'https://openrouter.ai/api/v1/videos/j1' });
  o.app.media.resume();
  const [a, b] = await o.settled(id);
  assert.match(a.error, /se cerró/); assert.equal(b.status, 'done');
  assert.equal(o.router.calls.some((c) => c.body), false, 'no se paga otro video');
});

test('Telegram: ofrece generar con el precio y envía la pieza cuando está', async (t) => {
  const o = await office(t);
  const id = await o.mission();
  const sent = []; const docs = [];
  const fetchFn = async (url, init) => { if (url.endsWith('sendMessage')) sent.push(JSON.parse(init.body)); if (url.endsWith('sendDocument')) docs.push(init.body.get('document').name); return Response.json({ ok: true, result: {} }); };
  const bot = createTelegramBot({ token: 't', allowed: new Set(['42']), api: o.api, fetchFn, mediaPollMs: 5, download: async () => PNG });
  const chat = { id: 42, type: 'private' };
  await bot.handleUpdate({ message: { chat, text: `/ver ${id}` } });
  const gen = sent.at(-1).reply_markup.inline_keyboard.flat().filter((b) => b.callback_data.startsWith('gen:'));
  assert.match(gen[0].text, /Generar ~\$0\.035 · café/); assert.match(gen[1].text, /~\$0\.30/);
  assert.match(await bot.handleUpdate({ callback_query: { id: '1', data: gen[0].callback_data, message: { chat } } }), /Generando «café portada\.png»/);
  await wait(() => docs.length === 1);
  assert.deepEqual(docs, ['café portada.png']);
  assert.match(await bot.handleUpdate({ callback_query: { id: '1', data: gen[0].callback_data, message: { chat } } }), /ya está generada/);
});
