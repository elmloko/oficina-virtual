// Pruebas de reiniciar, detener y encender la oficina desde la web (API y lanzador real en un puerto libre).
import './test-agents.js'; // primero: fija AGENTS_DIR antes de cargar config.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './index.js';
import { createOfficeCtl, serverDir, EXIT_RESTART, EXIT_STOP } from './office-ctl.js';

const waitFor = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('timeout');
};

async function withApp(ctl, fn) {
  const exits = [];
  const app = createApp({ db: openDb(':memory:'), officeCtl: createOfficeCtl({ ...ctl, exit: (c) => exits.push(c) }) });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, method = 'GET', body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try { await fn({ app, call, exits }); } finally { app.server.closeAllConnections(); app.server.close(); }
}

test('outdated: avisa cuando cambia un .js de server/, no con las pruebas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oficina-ctl-'));
  try {
    writeFileSync(join(dir, 'a.js'), '1');
    const ctl = createOfficeCtl({ dir });
    assert.equal(ctl.outdated(), false);
    writeFileSync(join(dir, 'a.test.js'), '1');
    assert.equal(ctl.outdated(), false);
    utimesSync(join(dir, 'a.js'), new Date(), new Date(Date.now() + 5000));
    assert.equal(ctl.outdated(), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('API: sin lanzador no se puede reiniciar ni detener; en Docker solo reiniciar', async () => {
  await withApp({}, async ({ call, exits }) => {
    assert.equal((await call('/api/state')).body.office.can_restart, false);
    assert.equal((await call('/api/office/restart', 'POST')).status, 409);
    assert.deepEqual(exits, []);
  });
  await withApp({ launcher: 'docker' }, async ({ call, exits }) => {
    assert.equal((await call('/api/office/stop', 'POST')).status, 409);
    assert.equal((await call('/api/office/restart', 'POST')).status, 202);
    await waitFor(() => exits.length);
    assert.deepEqual(exits, [EXIT_RESTART]);
  });
});

test('API: con misiones en curso pide confirmación y las devuelve al Hangar; otra web no puede detenerla', async () => {
  await withApp({ launcher: 'local' }, async ({ app, call, exits }) => {
    const t = app.db.createTask({ title: 'x', agent: 'backend' });
    app.db.updateTask(t.id, { status: 'running' });
    assert.equal((await call('/api/office/stop', 'POST', {}, { Origin: 'https://malo.example' })).status, 403);
    const ask = await call('/api/office/stop', 'POST');
    assert.equal(ask.status, 409); assert.equal(ask.body.needsConfirm, true); assert.equal(ask.body.busy, 1);
    assert.equal(app.db.getTask(t.id).status, 'running');
    assert.equal((await call('/api/office/stop', 'POST', { confirm: true })).status, 202);
    await waitFor(() => exits.length);
    assert.deepEqual(exits, [EXIT_STOP]);
    assert.equal(app.db.getTask(t.id).status, 'backlog');
  });
});

test('lanzador: reinicia, detiene, muestra la pantalla de apagado y vuelve a encender', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oficina-lanz-'));
  const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  writeFileSync(join(dir, '.env'), '');
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: join(dir, 'o.db'), ENV_FILE: join(dir, '.env') };
  for (const k of Object.keys(env)) if (k.startsWith('TELEGRAM_')) delete env[k]; // nunca arrancar el bot real
  const proc = spawn(process.execPath, [join(serverDir, 'launcher.js')], { env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const info = () => fetch(`${base}/api/office`).then((r) => r.json()).catch(() => null);
  const post = (path) => fetch(base + path, { method: 'POST', body: '{}' }).then((r) => r.status);
  try {
    const first = await waitFor(async () => { const i = await info(); return i?.state === 'running' && i; });
    assert.equal(first.can_restart && first.can_stop, true);
    assert.equal(await post('/api/office/restart'), 202);
    await waitFor(async () => { const i = await info(); return i?.state === 'running' && i.started_at !== first.started_at; });
    assert.equal(await post('/api/office/stop'), 202);
    assert.equal((await waitFor(async () => { const i = await info(); return i?.state === 'stopped' && i; })).error, null);
    assert.match(await (await fetch(base)).text(), /Encender oficina/);
    assert.equal((await fetch(`${base}/api/state`)).status, 503);
    assert.equal(await post('/api/office/start'), 202);
    await waitFor(async () => (await info())?.state === 'running');
  } finally {
    // al detenerla solo queda el lanzador, y se puede cerrar sin dejar procesos sueltos
    await waitFor(async () => { const i = await info(); if (i?.state === 'running') await post('/api/office/stop').catch(() => {}); return i?.state === 'stopped'; }).catch(() => {});
    proc.kill();
    await new Promise((ok) => (proc.exitCode !== null || proc.signalCode ? ok() : proc.once('exit', ok)));
    rmSync(dir, { recursive: true, force: true });
  }
});
