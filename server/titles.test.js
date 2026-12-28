import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleFrom, cleanTitle, TITLE_MAX } from './titles.js';
import { planTitle } from './coordinator.js';

test('titleFrom: primera frase, sin saludo ni «quiero…»', () => {
  assert.equal(titleFrom('Hola, por favor quiero revisar el login. Falla con tildes.'), 'Revisar el login');
  assert.equal(titleFrom('me gustaría corregirlo hoy'), 'Corregirlo hoy');
  assert.equal(titleFrom('Quiero que revises el login'), 'Quiero que revises el login');
  assert.equal(titleFrom('Hola!\n\n- necesito actualizar app.js a la v2.1\nmás detalles'), 'Actualizar app.js a la v2.1');
  assert.equal(titleFrom('Mirar los logs'), 'Mirar los logs');
});
test('titleFrom: recorta sin partir palabras; vacío si no hay texto', () => {
  const t = titleFrom('revisar el módulo de guías '.repeat(10));
  assert.ok(t.length <= TITLE_MAX); assert.match(t, /(revisar|el|módulo|de|guías)…$/);
  assert.equal(titleFrom('x'.repeat(300)).length, TITLE_MAX);
  assert.equal(titleFrom(' \n '), ''); assert.equal(titleFrom(undefined), ''); assert.equal(titleFrom('¿?'), '¿?');
});
test('cleanTitle y planTitle: una línea, con tope, y nada si no es texto', () => {
  assert.equal(cleanTitle(' «Arreglar\nel login». '), 'Arreglar el login');
  assert.equal(cleanTitle({}), ''); assert.equal(cleanTitle('a '.repeat(200)).length <= TITLE_MAX, true);
  assert.equal(planTitle('```json\n{"title":"Auditar guías","steps":[]}\n```'), 'Auditar guías');
  assert.equal(planTitle('{"steps":[]}'), ''); assert.equal(planTitle('sin json'), '');
});
test('titleFrom: «mira» solo es saludo si va con coma', () => { assert.equal(titleFrom('Mira si responde'), 'Mira si responde'); assert.equal(titleFrom('Mira, revisa el login'), 'Revisa el login'); });
