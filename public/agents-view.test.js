import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterAgents, groupBySpace } from './agents-view.js';
import { agentSpaces } from './spaces.js';

const A = [
  { name: 'backend', description: 'APIs y validación', tools: '*' },
  { name: 'reviewer', description: 'Revisa código', tools: 'Read, Grep' },
  { name: 'seo', description: 'Palabras clave', tools: 'Read, Edit' },
  { name: 'apis-pro', description: 'Súper', tools: 'Read' },
];
const canEdit = (t) => t === '*' || t.includes('Edit');
const names = (l) => l.map((a) => a.name);

test('agentes: busca por palabras sin distinguir acentos y filtra', () => {
  assert.deepEqual(names(filterAgents(A, { query: 'VALIDACION apis' })), ['backend']);
  assert.deepEqual(names(filterAgents(A, { filter: 'edit', canEdit })), ['backend', 'seo']);
  assert.deepEqual(names(filterAgents(A, { filter: 'read', canEdit })), ['reviewer', 'apis-pro']);
  assert.deepEqual(names(filterAgents(A, { filter: 'super', supers: new Set(['apis-pro']) })), ['apis-pro']);
  assert.deepEqual(names(filterAgents(A, { filter: 'used', used: new Map([['seo', {}]]), query: 'clave' })), ['seo']);
  assert.equal(filterAgents(A).length, 4);
});

test('agentes: por modo y sala, el modo activo primero, sin perder ni repetir a nadie', () => {
  const all = ['backend', 'reviewer', 'brand', 'seo', 'tiktok-ads'].map((name) => ({ name, spaces: agentSpaces(name) }));
  const flat = (s) => s.groups.flatMap((g) => names(g.agents)).sort();
  const sis = groupBySpace(all, { active: 'sistemas' });
  assert.deepEqual(sis.map((s) => [s.space, flat(s)]), [['sistemas', ['backend', 'brand', 'reviewer']], ['marketing', ['seo', 'tiktok-ads']]]);
  assert.deepEqual(sis[1].groups.map((g) => g.dept.id), ['mk-publicidad', 'mk-contenido']);
  assert.deepEqual(groupBySpace(all, { active: 'marketing' }).map((s) => [s.space, flat(s)]), [['marketing', ['brand', 'seo', 'tiktok-ads']], ['sistemas', ['backend', 'reviewer']]]);
  assert.deepEqual(groupBySpace(all, { active: 'sistemas', view: 'marketing' }).map(flat), [['brand', 'seo', 'tiktok-ads']]);
  assert.deepEqual(groupBySpace([{ name: 'backend' }], { active: 'sistemas' }).map(flat), [['backend']]); // servidor antiguo, sin modos
});
