// Reiniciar y detener la oficina desde la web. El servidor no puede volver a arrancarse solo: termina con un código
// acordado y quien lo lanzó (launcher.js en Windows, watch-poll.js en Docker) decide qué hacer según ese código.
import { readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT_RESTART = 75;
export const EXIT_STOP = 76;
export const serverDir = dirname(fileURLToPath(import.meta.url));

/** Solo peticiones de este equipo (anti DNS-rebinding / CSRF): Host local y, si hay Origin, que también lo sea. */
const localHost = (h) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h ?? '');
export const trusted = (req) => localHost(req.headers.host) && (!req.headers.origin || localHost(req.headers.origin.replace(/^https?:\/\//, '')));

/** Fecha de modificación de cada .js de server/ (sin pruebas). */
export function snapshot(dir = serverDir) {
  const out = new Map();
  for (const f of readdirSync(dir, { recursive: true })) {
    if (!String(f).endsWith('.js') || String(f).endsWith('.test.js')) continue;
    try { out.set(String(f), statSync(join(dir, f)).mtimeMs); } catch { /* borrado entre listar y leer */ }
  }
  return out;
}

export const changed = (a, b) => a.size !== b.size || [...a].some(([f, t]) => b.get(f) !== t);

/**
 * `launcher`: quién arrancó el servidor: 'local' (reinicia y detiene), 'docker' (solo reinicia) o null (ninguno de los dos).
 * `outdated()`: el código de server/ cambió en disco después de arrancar, así que hace falta reiniciar.
 */
export function createOfficeCtl({ launcher = null, exit = (code) => process.exit(code), dir = serverDir } = {}) {
  const boot = snapshot(dir);
  return {
    launcher,
    canRestart: !!launcher,
    canStop: launcher === 'local',
    outdated: () => { try { return changed(boot, snapshot(dir)); } catch { return false; } },
    exit,
  };
}

/** El control real del proceso: lee quién lo lanzó y lo quita del entorno para que no lo hereden los agentes. */
export function officeCtlFromEnv() {
  const launcher = process.connected ? process.env.OFICINA_LAUNCHER ?? null : null; // sin canal IPC el lanzador ya no está
  delete process.env.OFICINA_LAUNCHER;
  return createOfficeCtl({ launcher });
}
