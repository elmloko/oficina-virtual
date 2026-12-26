import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, turns, talkTime, meetingToText, meetingToMarkdown, notesToMarkdown, splitCitations, pickLanguage, lineAt, spans, pendingTasks, taskMission } from './meeting-text.js';

const line = (id, speaker, start, end, text) => ({ id, speaker, start, end, text });
const m = { title: 'Ventas', created_at: '2026-12-26 15:00:00', duration: 65, names: { 2: 'Ana' }, lines: [line(3, 2, 5, 8, 'Subimos.'), line(1, 1, 0, 2, 'Hola.'), line(2, 1, 2.5, 4, '¿Cómo vamos?')] };

test('clock: minutos y, si hace falta, horas', () => {
  assert.deepEqual([0, 65.9, 3725].map(clock), ['00:00', '01:05', '1:02:05']);
});
test('splitCitations: citas simples, varias en un corchete, sin minuto y corchetes que no lo son', () => {
  assert.deepEqual(splitCitations('Ana llama [#12 03:45]. [x] Ver [#3] y [#4 1:00:05, 02:00; #5 00:10]'), [
    { text: 'Ana llama ' }, { id: 12, t: 225 }, { text: '. [x] Ver ' }, { id: 3, t: null }, { text: ' y ' }, { id: 4, t: 3605 }, { id: 4, t: 120 }, { id: 5, t: 10 }]);
});
test('pickLanguage: con duda en palabras sueltas sigue el idioma que se venía hablando', () => {
  const r = (...xs) => xs.map(([detectedLanguage, confidence]) => ({ detectedLanguage, confidence }));
  assert.equal(pickLanguage(r(['en', 1]), 'Can you help me?', 'es'), 'en');
  assert.equal(pickLanguage(r(['es', 0.46], ['en', 0.31]), 'Perfecto.', 'en'), 'en');
  assert.equal(pickLanguage(r(['en', 0.73]), 'Okay.', 'es'), 'es');
  assert.equal(pickLanguage(r(['en', 1]), 'Yeah, sure.', 'es'), 'en');
  assert.equal(pickLanguage(r(['ar-Latn', 0.9], ['en', 0.05]), 'No.', undefined), 'en');
  assert.equal(pickLanguage([], 'x'), 'es');
});
test('exportar con traducción: va debajo del original', () => {
  const t = { ...m, names: {}, lines: [{ ...line(1, 1, 0, 2, 'Hello.'), lang: 'en', tr: 'Hola.' }, { ...line(2, 1, 2, 3, 'Gracias.'), lang: 'es', tr: '' }] };
  assert.equal(meetingToText(t), '[00:00] Persona 1: Hello. Gracias.\n    → Hola. Gracias.');
  assert.match(meetingToMarkdown(t), /Hello\. Gracias\.\n\n> Hola\. Gracias\./);
});
test('lineAt y spans: qué se oye en cada segundo y tramos de cada voz', () => {
  assert.deepEqual([-1, 0, 2.6, 4.5, 99].map((t) => lineAt(m.lines, t)?.id), [undefined, 1, 2, 2, 3]);
  assert.deepEqual(spans(m.lines), [{ speaker: 1, start: 0, end: 4 }, { speaker: 2, start: 5, end: 8 }]);
  assert.equal(spans(m.lines, 0.1).length, 3);
});
test('pendingTasks y taskMission: lo que falta, y el encargo con nombres y sin transcripción', () => {
  const t = (texto, hecha) => ({ texto, hecha, responsable: 'Persona 2', fecha: 'el lunes' });
  const a = { ...m, id: 1, digest: null, tasks: [t('A', true), t('B')] }; const b = { ...m, id: 2, digest: { resumen: 'Persona 2 avisa.' }, tasks: [t('C')] };
  assert.deepEqual(pendingTasks([a, b]).map((x) => [x.meeting.id, x.task.texto]), [[2, 'C'], [1, 'B']]);
  const d = taskMission(b, b.tasks[0]);
  assert.equal(d.title, 'C'); assert.match(d.description, /Responsable: Ana · Para: el lunes/); assert.match(d.description, /Ana avisa\./); assert.doesNotMatch(d.description, /Subimos/);
});
test('turns y talkTime: ordena, une frases seguidas de la misma persona y suma su tiempo', () => {
  assert.deepEqual(turns(m.lines).map((t) => [t.speaker, t.lines.length]), [[1, 2], [2, 1]]);
  assert.deepEqual(talkTime(m.lines), [[1, 3.5], [2, 3]]);
});
test('exportar: usa los nombres puestos y «Persona N» para el resto', () => {
  assert.equal(meetingToText(m), '[00:00] Persona 1: Hola. ¿Cómo vamos?\n[00:05] Ana: Subimos.');
  const md = meetingToMarkdown(m);
  assert.match(md, /^# Ventas\n/); assert.match(md, /Persona 1 \(00:03\), Ana \(00:03\)/); assert.match(md, /\*\*Ana\*\* · 00:05\n\nSubimos\./);
});
test('notas en Markdown: casillas, responsables y nombres puestos después', () => {
  const md = notesToMarkdown({ ...m, notes: 'ojo', digest: { resumen: 'Persona 2 informa.', importante: [{ texto: 'Vence', t: 5 }], temas: [] }, tasks: [{ texto: 'Llamar', responsable: 'Persona 2', fecha: 'lunes', t: 65, hecha: true }] });
  assert.match(md, /Ana informa\./); assert.match(md, /- \[x\] Llamar — \*\*Ana\*\* \(lunes\) · 01:05/); assert.match(md, /- Vence · 00:05/); assert.match(md, /## Mis apuntes\n\nojo/);
  assert.ok(!md.includes('Temas')); assert.equal(notesToMarkdown(m), '');
});
