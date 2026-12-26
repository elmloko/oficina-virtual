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
  const chosen = { [crewKey({ id: 1, names: { 2: 'Ana ' } }, 2)]: 'han' };
  assert.equal(castCrew({ id: 9, names: { 1: 'ana' } }, [1, 2], chosen)[1], 'han');
  assert.equal(castCrew({ id: 9, names: {} }, [1], { 'm:9:1': 'no-existe' })[1], CREW[0].id);
});
test('los personajes se dibujan dentro de su recuadro', () => {
  assert.equal(new Set(CREW.map(c => c.id)).size, CREW.length);
  for (const c of CREW) c.draw((x, y, w, h) => assert.ok(x >= 0 && y >= 0 && x + w <= 20 && y + h <= 20, `${c.id} ${[x, y, w, h]}`));
});

test('las preferencias antiguas siguen asignando personajes distintos', () => {
  const ids = 'brisa musgo marea chispa cobalto prisma crater cometa zumbo farol orbita tuerca'.split(' ');
  const speakers = ids.map((_, i) => i + 1);
  const saved = Object.fromEntries(speakers.map(n => [`m:9:${n}`, ids[n - 1]]));
  const cast = castCrew({ id: 9 }, speakers, saved);
  assert.equal(cast[1], 'leia');
  assert.equal(cast[12], 'r2d2');
  assert.equal(new Set(Object.values(cast)).size, ids.length);
});
