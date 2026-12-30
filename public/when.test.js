import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specOf, fieldsOf, describeSpec } from './when.js';
import { validateSpec } from '../server/scheduler.js';

test('¿Cuándo?: del formulario a la programación, y de vuelta', () => {
  for (const [form, spec, text] of [
    [{ freq: 'daily', time: '07:30' }, { type: 'daily', time: '07:30' }, 'todos los días a las 07:30'],
    [{ freq: 'week', time: '08:00', days: [0] }, { type: 'daily', time: '08:00', days: [1, 2, 3, 4, 5] }, 'de lunes a viernes a las 08:00'],
    [{ freq: 'days', time: '18:00', days: [4, 1] }, { type: 'daily', time: '18:00', days: [1, 4] }, 'cada lunes y jueves a las 18:00'],
    [{ freq: 'days', time: '18:00', days: [6] }, { type: 'daily', time: '18:00', days: [6] }, 'cada sábado a las 18:00'],
    [{ freq: 'daily', times: ['18:00', '08:00', '13:00', '08:00'] }, { type: 'daily', times: ['08:00', '13:00', '18:00'] }, 'todos los días a las 08:00, 13:00 y 18:00'],
    [{ freq: 'interval', every: '2', unit: 'h' }, { type: 'interval', minutes: 120 }, 'cada 2 horas'],
    [{ freq: 'interval', every: '1', unit: 'h' }, { type: 'interval', minutes: 60 }, 'cada hora'],
    [{ freq: 'interval', every: '45', unit: 'min' }, { type: 'interval', minutes: 45 }, 'cada 45 minutos'],
  ]) {
    assert.deepEqual(specOf(form), { spec }); assert.equal(validateSpec(spec), null); assert.equal(describeSpec(spec), text);
    assert.deepEqual(specOf(fieldsOf(spec)), { spec }, `ida y vuelta: ${text}`);
  }
  assert.equal(fieldsOf(undefined).freq, 'daily');
});
test('¿Cuándo?: avisa de lo que falta o no vale', () => {
  for (const [form, re] of [[{ freq: 'days', time: '08:00' }, /al menos un día/], [{ freq: 'daily', time: '' }, /hora/], [{ freq: 'interval', every: '1', unit: 'min' }, /5 minutos/], [{ freq: 'interval', every: '', unit: 'h' }, /intervalo/], [{ freq: 'interval', every: '200', unit: 'h' }, /7 días/]]) assert.match(specOf(form).error, re);
});
