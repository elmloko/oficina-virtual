import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CREW, castCrew, crewKey } from './meeting-crew.js';

test('castCrew: nadie repite personaje mientras alcancen, y con más voces no falla', () => {
  const m = { id: 1, names: { 2: 'Ana', 5: 'Luis' } };
  const some = [1, 2, 3, 4, 5, 6]; assert.equal(new Set(Object.values(castCrew(m, some))).size, some.length);
  const many = Array.from({ length: CREW.length + 3 }, (_, i) => i + 1);
  assert.equal(Object.keys(castCrew(m, many)).length, many.length);
});
test('castCrew: lo elegido manda y sigue a la persona por su nombre en otra reunión', () => {
  const chosen = { [crewKey({ id: 1, names: { 2: 'Ana ' } }, 2)]: 'farol' };
  assert.equal(castCrew({ id: 9, names: { 1: 'ana' } }, [1, 2], chosen)[1], 'farol');
  assert.equal(castCrew({ id: 9, names: {} }, [1], { 'm:9:1': 'no-existe' })[1], CREW[0].id);
});
test('los personajes se dibujan dentro de su recuadro', () => {
  for (const c of CREW) for (const pose of [{}, { blink: true }, { talk: true }]) c.draw((x, y, w, h) => assert.ok(x >= 0 && y >= 0 && x + w <= 20 && y + h <= 20, `${c.id} ${[x, y, w, h]}`), pose);
});
