// Orquestación: líder por mapa, consolidación del plan sincronizado y super agentes (mezcla de personalidades).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SKIN_LIST } from '../public/skins.js';
import { LEADERS, leaderFor, orchTag, parseOrchTag, ensureConsolidation, buildSyncedPrompt, buildCustomPrompt, buildSuperAgent, superInfo, listSuperAgents, saveSuperAgent, deleteSuperAgent } from './orchestration.js';
import { parseAgent } from './agents-io.js';
import { openDb } from './db.js';

const tmp = mkdtempSync(join(tmpdir(), 'oficina-orch-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const md = (name, tools, body) => `---\nname: ${name}\ndescription: "${name} de prueba"\n${tools ? `tools: ${tools}\n` : ''}---\n${body}\n`;
const dir = join(tmp, 'agents');
mkdirSync(dir);
writeFileSync(join(dir, 'security.md'), md('security', 'Read, Grep', 'Auditas seguridad y aislamiento por tenant.'));
writeFileSync(join(dir, 'backend.md'), md('backend', '', 'Implementas endpoints REST.'));
writeFileSync(join(dir, 'docs.md'), md('docs', 'Read, Write', 'Documentas con claridad.'));

test('cada mapa (skin) tiene su líder', () => {
  for (const s of SKIN_LIST) assert.ok(LEADERS[s.id], `falta líder para ${s.id}`);
  assert.equal(leaderFor('imperio').name, 'Darth Vader');
  assert.equal(leaderFor('no-existe').id, 'clasico'); // mapa desconocido: líder por defecto
});

test('la etiqueta de orquestación del objetivo ida y vuelta', () => {
  assert.equal(orchTag('individual', 'imperio'), null);
  assert.equal(orchTag('custom', 'imperio'), 'custom');
  assert.equal(orchTag('synced', 'jedi'), 'synced:jedi');
  assert.equal(parseOrchTag('synced:jedi').leader.name, 'Maestro Yoda');
  assert.equal(parseOrchTag('custom').mode, 'custom');
  assert.equal(parseOrchTag(null).mode, 'individual');
});

test('sincronizada: el último paso consolida todo lo anterior y es de solo lectura', () => {
  const steps = [
    { title: 'a', agent: 'backend', mode: 'edit', project: 'x', depends_on: [] },
    { title: 'b', agent: 'security', mode: 'read', project: null, depends_on: [] },
    { title: 'c', agent: 'docs', mode: 'edit', project: 'x', depends_on: [0] },
  ];
  const out = ensureConsolidation(steps);
  assert.deepEqual(out[2].depends_on, [0, 1]);
  assert.equal(out[2].mode, 'read');
  assert.equal(out[0].mode, 'edit'); // los demás pasos no cambian
  assert.equal(ensureConsolidation([steps[0]]).length, 1);
});

test('los prompts incluyen al líder, el reparto y el contrato JSON', () => {
  const agents = [{ name: 'backend', description: 'api' }];
  const p = buildSyncedPrompt('Auditar', agents, [{ name: 'tienda' }], leaderFor('sith'));
  assert.match(p, /Darth Sidious/);
  assert.match(p, /consolidación/);
  assert.match(p, /"steps"/);
  assert.match(buildCustomPrompt('Auditar', agents, []), /SUPER AGENTES/);
});

test('super agente: junta personalidades, une permisos y queda marcado', () => {
  const sources = ['security', 'backend'].map((n) => ({ name: n, content: readFileSync(join(dir, `${n}.md`), 'utf8') }));
  const b = buildSuperAgent({ name: 'Auditor-API', theme: 'APIs seguras', focus: 'Prioriza multi-tenant', sources });
  assert.equal(b.name, 'auditor-api');
  const a = parseAgent(b.content);
  assert.ok(!a.error);
  assert.equal(a.tools, '*'); // backend no limita herramientas → el conjunto es completo
  assert.match(b.content, /Personalidad: security/);
  assert.match(b.content, /Implementas endpoints REST/);
  assert.match(b.content, /Prioriza multi-tenant/);
  assert.deepEqual([superInfo(b.content).sources, superInfo(b.content).theme], [['security', 'backend'], 'APIs seguras']);
  assert.equal(superInfo(readFileSync(join(dir, 'security.md'), 'utf8')), null);
});

test('super agente: une herramientas limitadas sin repetir y valida entradas', () => {
  const src = (n) => ({ name: n, content: readFileSync(join(dir, `${n}.md`), 'utf8') });
  const b = buildSuperAgent({ name: 'doc-seguro', theme: 'docs', sources: [src('security'), src('docs')] });
  assert.equal(parseAgent(b.content).tools, 'Read, Grep, Write');
  assert.match(buildSuperAgent({ name: 'x', theme: 't', sources: [src('docs'), src('security')] }).error, /Nombre inválido/);
  assert.match(buildSuperAgent({ name: 'solo-uno', theme: 't', sources: [src('docs')] }).error, /al menos 2/);
  assert.match(buildSuperAgent({ name: 'sin-tema', theme: ' ', sources: [src('docs'), src('security')] }).error, /tema/);
  assert.match(buildSuperAgent({ name: 'docs', theme: 't', sources: [src('docs'), src('security')] }).error, /igual/);
  assert.match(buildSuperAgent({ name: 'rep', theme: 't', sources: [src('docs'), src('docs')] }).error, /repetidos/);
});

test('guardar, listar, editar y borrar super agentes; nunca pisa un agente normal', async () => {
  const input = { name: 'equipo-qa', theme: 'calidad', sources: ['security', 'docs'] };
  assert.equal((await saveSuperAgent(dir, input)).created, true);
  assert.equal((await saveSuperAgent(dir, input)).status, 409); // ya existe: se edita, no se crea otra vez
  const upd = await saveSuperAgent(dir, { ...input, theme: 'calidad v2', sources: ['security', 'docs', 'backend'] }, { update: true });
  assert.equal(upd.ok, true);
  assert.deepEqual(listSuperAgents(dir).map((s) => [s.name, s.theme, s.sources.length]), [['equipo-qa', 'calidad v2', 3]]);
  assert.equal((await saveSuperAgent(dir, { ...input, name: 'backend' })).status, 409); // agente normal con ese nombre
  assert.equal((await saveSuperAgent(dir, { ...input, name: 'backend' }, { update: true })).status, 409);
  assert.equal((await saveSuperAgent(dir, { ...input, name: 'nuevo' }, { update: true })).status, 404);
  assert.equal((await saveSuperAgent(dir, { ...input, sources: ['security', 'fantasma'] })).status, 400);
  assert.equal((await saveSuperAgent(dir, { ...input, name: 'x2', sources: ['../security', 'docs'] })).status, 400); // sin recorrer rutas
  assert.equal((await deleteSuperAgent(dir, 'backend')).status, 409); // solo borra super agentes
  assert.equal((await deleteSuperAgent(dir, 'equipo-qa')).ok, true);
  assert.equal(existsSync(join(dir, 'equipo-qa.md')), false);
  assert.equal((await deleteSuperAgent(dir, 'equipo-qa')).status, 404);
});

test('db: el modo de orquestación es individual por defecto y se recuerda', () => {
  const db = openDb(':memory:');
  assert.equal(db.orchestration(), 'individual');
  db.setOrchestration('synced');
  assert.equal(db.orchestration(), 'synced');
  const t = db.createTask({ title: 'o', agent: 'coordinador', kind: 'objective', orch: 'synced:jedi' });
  assert.equal(db.getTask(t.id).orch, 'synced:jedi');
});

test('super agente: guarda traje, color, tono, solo lectura y enfoque para poder editarlos', () => {
  const sources = ['backend', 'docs'].map((n) => ({ name: n, content: readFileSync(join(dir, `${n}.md`), 'utf8') }));
  const b = buildSuperAgent({ name: 'con-estilo', theme: 'APIs tema=raro', focus: 'Filtra por tenant_id\nsiempre', costume: 'sith', color: '#e0553a', tone: 'estricto', readonly: true, sources });
  assert.deepEqual(superInfo(b.content), { sources: ['backend', 'docs'], theme: 'APIs tema=raro', costume: 'sith', color: '#e0553a', tone: 'estricto', readonly: true, focus: 'Filtra por tenant_id\nsiempre' });
  assert.equal(parseAgent(b.content).tools, 'Read, Grep, Glob, WebFetch, WebSearch'); // solo lectura aunque sus fuentes editen
  assert.match(b.content, /Tono estricto/);
  const raro = buildSuperAgent({ name: 'sin-estilo', theme: 't', costume: 'x -->', color: 'red', tone: '__proto__', sources });
  assert.deepEqual([superInfo(raro.content).costume, superInfo(raro.content).color, superInfo(raro.content).tone, superInfo(raro.content).readonly], ['', '', '', false]);
});
