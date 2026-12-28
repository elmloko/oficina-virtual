// La especialidad del agente (las instrucciones de su archivo) llega también a los motores que no usan --agent.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from './db.js';
import { createRunner } from './runner.js';
import { agentInstructions } from './registry.js';

const dir = mkdtempSync(join(tmpdir(), 'persona-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'archivo.md'), '---\r\nname: docs\r\ndescription: "Documenta"\r\n---\r\n<!-- marca -->\r\nEscribe manuales claros.\r\n\r\n---\r\nFin.\r\n');
const registry = { listAgents: () => [{ name: 'docs', description: 'docs' }, { name: 'largo', description: 'l' }], listProjects: () => [], agentInstructions: (n) => (n === 'largo' ? 'x'.repeat(20_000) : agentInstructions(n, dir)) };
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timeout'); };

test('agentInstructions: por nombre, sin encabezado ni comentarios; vacío si no existe', () => {
  assert.match(agentInstructions('docs', dir), /^Escribe manuales claros\.\s+---\s+Fin\.$/);
  assert.equal(agentInstructions('nadie', dir), '');
  assert.equal(agentInstructions('docs', join(dir, 'no-existe')), '');
});

/** Lanza una misión y devuelve lo que recibió el motor. */
async function run(engine, agent = 'docs') {
  const db = openDb(':memory:'); const seen = { args: [], text: '' };
  const spawnFn = (cmd, args) => {
    const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough(); c.kill = () => {};
    seen.args = args; c.stdin.on('data', (d) => { seen.text += d; });
    c.stdin.on('end', () => { c.stdout.write(`${JSON.stringify(engine === 'codex' ? { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } } : { type: 'result', result: 'ok' })}\n`); c.stdout.end(); setImmediate(() => c.emit('close', 0)); });
    return c;
  };
  const fetchFn = async (url, opts) => {
    if (!opts?.body) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'gemma3:4b', size: 1e9 }] }) }; // modelos instalados
    const { messages } = JSON.parse(opts.body); seen.text = messages.find((m) => m.role === 'system').content; seen.user = messages.at(-1).content;
    const line = engine === 'ollama' ? '{"message":{"content":"ok"}}\n' : 'data: {"choices":[{"delta":{"content":"ok"}}]}\n';
    return { ok: true, status: 200, body: (async function* () { yield Buffer.from(line); })() };
  };
  const providers = { nube: { name: 'nube', kind: 'openai', baseUrl: 'https://x.example/v1', key: 'k', model: 'm' }, cerca: { name: 'cerca', kind: 'openai', baseUrl: 'http://127.0.0.1:9/v1', key: '', model: 'm' } };
  const t = db.createTask({ title: 'Manual', description: 'Haz el manual', agent, engine });
  createRunner(db, () => {}, { spawnFn, fetchFn, registry, providers }).enqueue(t.id);
  await waitFor(() => ['review', 'failed'].includes(db.getTask(t.id).status));
  assert.equal(db.getTask(t.id).error, null);
  return { ...seen, log: db.events(t.id).map((e) => e.text).join('\n') };
}

test('Codex, Ollama y los proveedores reciben las instrucciones del agente junto con la misión', async () => {
  for (const e of ['codex', 'ollama', 'nube', 'cerca']) {
    const r = await run(e);
    assert.match(r.text, /Escribe manuales claros/, e);
    assert.match(r.user ?? r.text, /Haz el manual/, e);
  }
});
test('Claude Code sigue usando --agent, sin repetir las instrucciones', async () => {
  const r = await run('claude');
  assert.equal(r.args[r.args.indexOf('--agent') + 1], 'docs');
  assert.doesNotMatch(r.text, /Escribe manuales claros/);
});
test('instrucciones largas: se recortan (más en los modelos locales) y queda anotado', async () => {
  const size = (r) => /x{100,}/.exec(r.text)[0].length;
  assert.deepEqual([size(await run('codex', 'largo')), size(await run('ollama', 'largo')), size(await run('cerca', 'largo'))], [12_000, 4000, 4000]);
  assert.match((await run('codex', 'largo')).log, /primeros 12000 caracteres/);
});
