import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filesByAnswer, filterFiles, kindOf, latestFiles, parseCsv } from './files-ui.js';
import { deptOf, deptsOf, layoutOffice } from './office-layout.js';
import { SKIN_LIST, stageFor, uniformLabel } from './skins.js';
import { EMBLEMS, SCENES } from './scenes.js';
import { MARKETING_ONLY } from './spaces.js';

const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('escenario de marketing: puente orbital propio con colores y uniformes del skin activo', () => {
  for (const s of SKIN_LIST) {
    assert.equal(stageFor(s, 'sistemas'), s, 'sistemas queda como estaba');
    const m = stageFor(s, 'marketing');
    assert.deepEqual([m.id, m.costumes], [s.id, s.costumes], 'mismos avatares');
    assert.equal(m.title, 'COMANDO GALÁCTICO');
    assert.equal(m.scene, 'orbital');
    for (const key of ['scene', 'floor', 'wall', 'desk']) assert.notDeepEqual(m[key], s[key]);
    for (const key of ['emblem', 'ui']) assert.equal(m[key], s[key]);
    assert.ok(SCENES[m.scene] && EMBLEMS[m.emblem]);
    assert.ok(contrast(m.ui.text, m.ui.bg) >= 7 && contrast(m.ui.text, m.ui.panel2) >= 7);
    assert.ok(contrast(m.ui.muted, m.ui.panel) >= 4.5 && contrast(m.ui.gold, m.ui.panel) >= 4.5);
    assert.ok(contrast('#10131f', m.ui.gold) >= 4.5 && contrast('#10131f', s.ui.gold) >= 4.5, 'conmutador de modos');
  }
});

test('Marketing mantiene el orden de Sistemas y uniforma también a los agentes compartidos', () => {
  const teams = deptsOf('marketing');
  assert.deepEqual(teams.map(d => d.look), deptsOf('sistemas').map(d => d.id));
  const agents = teams.flatMap(d => d.agents.map(name => ({ name })));
  const { chars, rooms } = layoutOffice(agents, [], 'marketing');
  for (const team of teams) {
    const members = chars.filter(c => c.dept === team.id);
    assert.equal(members.length, team.agents.length);
    assert.ok(members.every(c => c.look === team.look));
    const { x, w } = rooms.find(r => r.id === team.id).rect;
    for (const y of new Set(members.map(c => c.y))) {
      const xs = members.filter(c => c.y === y).map(c => c.x);
      assert.equal((Math.min(...xs) + Math.max(...xs)) / 2, x + w / 2);
    }
  }
});

test('salas de marketing: cada agente en la suya y con coordenadas válidas', () => {
  const agents = MARKETING_ONLY.map((name) => ({ name }));
  const l = layoutOffice(agents, [], 'marketing');
  const ids = new Set(deptsOf('marketing').map((d) => d.id));
  for (const n of MARKETING_ONLY) assert.ok(ids.has(deptOf(n, 'marketing')), n);
  for (const p of [...l.chars, ...l.rooms.flatMap((r) => r.desks)]) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  assert.ok(MARKETING_ONLY.every((n) => JSON.stringify(l).includes(`"${n}"`)));
});

test('archivos: tipo, última versión, filtros y reparto por respuesta', () => {
  const f = (id, name, turn = 0, extra = {}) => ({ id, name, turn, task_id: 1, title: 'Afiche', agent: 'seo', space: 'marketing', ...extra });
  assert.deepEqual(['a.PNG', 'b.mp4', 'c.html', 'd.srt', 'e.csv', 'f.php', 'sin'].map(kindOf), ['image', 'video', 'web', 'doc', 'data', 'other', 'other']);
  const list = [f(1, 'a.svg'), f(2, 'b.csv'), f(3, 'a.svg', 1), f(4, 'a.svg', 0, { task_id: 2, space: 'sistemas' })];
  assert.deepEqual(latestFiles(list).map((x) => x.id), [4, 3, 2]);
  assert.deepEqual(filterFiles(list, { q: 'afiche #2' }).map((x) => x.id), [4]);
  assert.deepEqual(filterFiles(list, { kind: 'data', space: 'marketing' }).map((x) => x.id), [2]);
  assert.deepEqual(filesByAnswer(list, 2).map((g) => g.length), [3, 1]);
  assert.deepEqual(filesByAnswer([f(9, 'x.md', 7)], 1)[0].length, 1, 'nunca se pierde un archivo');
});

test('parseCsv: comillas, separador y saltos dentro de una celda', () => {
  assert.deepEqual(parseCsv('a;b\r\n"x;1";"di ""hola""\nya"\n'), [['a', 'b'], ['x;1', 'di "hola"\nya']]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('cada uniforme indica su trabajo en ambos modos', () => {
  for (const mode of ['sistemas', 'marketing']) {
    for (const skin of SKIN_LIST) for (const dept of deptsOf(mode)) {
      const label = uniformLabel(skin, dept);
      assert.match(label, /^.+ - .+$/);
      assert.doesNotMatch(label, /undefined/);
    }
  }
  const qa = deptsOf('sistemas').find(d => d.id === 'inteligencia');
  const video = deptsOf('marketing').find(d => d.id === 'mk-video');
  assert.equal(uniformLabel(SKIN_LIST[0], qa, 'tester'), 'Stormtrooper - QA');
  assert.equal(uniformLabel(SKIN_LIST[0], video, 'creador-videos'), 'Stormtrooper - Video');
});
