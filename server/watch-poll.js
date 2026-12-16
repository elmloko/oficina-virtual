// Arranque para Docker con el código montado en vivo: reinicia el servidor cuando cambia un .js de server/.
// `node --watch` no sirve aquí: Docker Desktop no pasa al contenedor los avisos de cambios de las carpetas de Windows,
// así que se comparan las fechas de modificación cada poco (sondeo).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { snapshot, changed, serverDir, EXIT_RESTART } from './office-ctl.js';

const EVERY_MS = 1500;

let child = null;
function start() {
  child = spawn(process.execPath, [join(serverDir, 'index.js')], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, OFICINA_LAUNCHER: 'docker' } });
  child.on('exit', (code, signal) => {
    if (restarting) return; // lo relanza el sondeo
    if (code === EXIT_RESTART) { console.log('[watch] reinicio pedido desde la web'); last = snapshot(); start(); return; }
    if (signal !== 'SIGTERM') console.log(`[watch] el servidor terminó (código ${code}); espero un cambio para arrancarlo`);
  });
}

let restarting = false;
let last = snapshot();
setInterval(() => {
  const now = snapshot();
  if (!changed(last, now)) return;
  last = now;
  console.log('[watch] cambio en server/: reinicio el servidor');
  restarting = true;
  const relaunch = () => { restarting = false; start(); };
  if (child && child.exitCode === null) { child.once('exit', relaunch); child.kill('SIGTERM'); } else relaunch();
}, EVERY_MS);

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { child?.kill(sig); process.exit(0); });
start();
