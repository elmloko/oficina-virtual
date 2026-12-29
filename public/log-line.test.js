import test from 'node:test';
import assert from 'node:assert/strict';
import { toolSummary } from './log-line.js';

test('herramienta: se ve qué hizo y el comando del servidor, sin el JSON', () => {
  const text = `PowerShell ${JSON.stringify({ command: 'node C:/x/server/tools/infra-exec.mjs "uptime"', description: 'Carga del servidor' })}`;
  assert.deepEqual(toolSummary(text), { title: 'PowerShell · Carga del servidor', detail: 'uptime' });
});

test('herramienta: un JSON cortado también se lee, y lo que no es JSON se deja igual', () => {
  assert.deepEqual(toolSummary('Read {"file_path":"C:\\\\web\\\\index.ph'), { title: 'Read · C:\\web\\index.ph…', detail: '' });
  assert.deepEqual(toolSummary('ssh Correo $ uptime'), { title: 'ssh Correo $ uptime', detail: '' });
});
