// Lanzador de la oficina en Windows: arranca server/index.js y se queda esperando. Permite reiniciar y detener desde la web
// (Sistema → Resumen) y, con la oficina detenida, atiende el mismo puerto con una página mínima para volver a encenderla.
// Si el servidor no llega a arrancar (p. ej. un error de sintaxis tras un cambio), esa página muestra el motivo.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { EXIT_RESTART, EXIT_STOP, serverDir, trusted } from './office-ctl.js';

// config.js vuelca el .env en process.env: el servidor recibe el entorno original para que relea el .env en cada arranque.
const childEnv = { ...process.env, OFICINA_LAUNCHER: 'local' };
const { config } = await import('./config.js');

let lastError = null;

function start() {
  let ready = false;
  let tail = '';
  // Sin windowsHide: comparte la consola del lanzador, así Ctrl+C o cerrar la ventana cierran los dos.
  const child = spawn(process.execPath, [join(serverDir, 'index.js')], { stdio: ['inherit', 'inherit', 'pipe', 'ipc'], env: childEnv });
  child.stderr.on('data', (d) => { process.stderr.write(d); tail = (tail + d).slice(-3000); });
  child.on('message', (m) => { if (m === 'ready') { ready = true; lastError = null; } });
  child.on('close', (code) => {
    if (code === EXIT_RESTART) { console.log('[lanzador] reinicio pedido desde la web'); return start(); }
    if (code === EXIT_STOP) { console.log('[lanzador] oficina detenida desde la web'); lastError = null; return standby(); }
    if (!ready) { lastError = tail.trim() || `El servidor terminó con código ${code}`; return standby(); }
    process.exit(code ?? 1); // cerrado desde fuera (detener-oficina.cmd, Administrador de tareas)
  });
}

const PAGE = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Oficina detenida</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #07090f; color: #dfe6ff; font: 15px/1.5 system-ui, sans-serif; }
main { width: min(640px, calc(100vw - 32px)); box-sizing: border-box; background: #0f1422; border: 2px solid #26304f; padding: 24px; }
h1 { margin: 0 0 8px; font-size: 20px; color: #ffd84a; }
p { margin: 0 0 16px; color: #a3aed0; }
button { font: inherit; padding: 8px 18px; background: #ffd84a; border: 2px solid #ffd84a; color: #07090f; font-weight: 600; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
button:focus-visible { outline: 2px solid #4aa3ff; outline-offset: 2px; }
pre { margin: 0 0 16px; padding: 10px; max-height: 260px; overflow: auto; background: #07090f; border: 1px solid #ff5a5a; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
</style></head><body><main>
<h1 id="title">Oficina detenida</h1>
<p id="text" role="status">Tus misiones y ajustes están guardados. Enciéndela cuando quieras seguir.</p>
<pre id="error" hidden></pre>
<button id="go" type="button">Encender oficina</button>
</main><script>
const $ = (id) => document.getElementById(id);
const info = () => fetch('/api/office', { cache: 'no-store' }).then((r) => r.json());
const show = (error) => {
  $('go').disabled = false; $('go').textContent = error ? 'Volver a intentarlo' : 'Encender oficina';
  if (!error) return;
  $('title').textContent = 'La oficina no pudo arrancar';
  $('text').textContent = 'El servidor se cerró al iniciar. Corrige el error y vuelve a intentarlo.';
  $('error').textContent = error; $('error').hidden = false;
};
// Si la encienden desde otra pestaña, esta también vuelve sola.
const watch = async () => { try { const i = await info(); if (i.state === 'running') return location.reload(); if (!$('go').disabled) show(i.error); } catch { /* arrancando */ } setTimeout(watch, 2000); };
$('go').onclick = async () => {
  $('go').disabled = true; $('go').textContent = 'Encendiendo…';
  await fetch('/api/office/start', { method: 'POST' }).catch(() => {});
  for (const end = Date.now() + 30000; Date.now() < end;) {
    await new Promise((r) => setTimeout(r, 500));
    try { const i = await info(); if (i.state === 'running') return location.reload(); return show(i.error); } catch { /* arrancando */ }
  }
  show('El servidor no respondió en 30 segundos. Revisa data/oficina.log.');
};
watch();
</script></body></html>`;

/** Oficina detenida: atiende el puerto hasta que pidan encenderla. */
function standby() {
  let starting = false;
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', Connection: 'close' }); res.end(body); };
    const json = (code, body) => send(code, 'application/json', JSON.stringify(body));
    if (!trusted(req)) return send(403, 'text/plain', 'Prohibido');
    if (path === '/api/office' && req.method === 'GET') return json(200, { state: 'stopped', error: lastError });
    if (path === '/api/office/start' && req.method === 'POST') {
      if (!starting) {
        starting = true;
        res.on('close', () => { server.close(start); server.closeAllConnections(); }); // primero libera el puerto
      }
      return json(202, { ok: true });
    }
    if (path.startsWith('/api/')) return json(503, { error: 'La oficina está detenida' });
    return send(200, 'text/html', PAGE);
  });
  server.on('error', (e) => { // p. ej. el puerto ya lo usa otra oficina: no hay nada que atender
    console.error(`[lanzador] no puedo usar ${config.host}:${config.port}: ${e.message}`);
    process.exit(1);
  });
  server.listen(config.port, config.host);
}

start();
