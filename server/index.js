import { createServer } from 'node:http';
import { readFile, stat, mkdir, copyFile } from 'node:fs/promises';
import { existsSync, createReadStream } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { openDb } from './db.js';
import { createRunner } from './runner.js';
import { createScheduler, nextRun, validateSpec } from './scheduler.js';
import { TEMPLATES } from './templates.js';
import { route } from './router.js';
import { SPACES, agentSpaces, agentsIn } from '../public/spaces.js';
import { installAgents, missingAgents } from './marketing-agents.js';
import { viewHeaders, parseRange } from './deliverables.js';
import { listAgents, listProjects, resolveProject, isExtraRoot, isServerRef, serverNames, findServers, setUserFolders, checkFolder } from './registry.js';
import { ORCH_MODES, isOrchMode, leaderList, leaderFor, orchTag, listSuperAgents, saveSuperAgent, deleteSuperAgent } from './orchestration.js';
import { exportBundle, readUpload, planImport, applyImport, scanSources, pickScanned, MAX_IMPORT } from './agents-io.js';
import { insideBase } from './workspace.js';
import { CLAUDE_MODELS, ollamaChatModels } from './system.js';
import { OLLAMA_MODELS } from './router.js';
import { pickDefault, benchCandidates, runBenchmark, mergeBench, recommend, chatModels, listLmStudio, measureLmStudio } from './ollama-models.js';
import { freemem } from 'node:os';
import { spawn as spawnProc, execFile } from 'node:child_process';
import { loadProviders, publicProviders, knownProviders, testProvider, chat, secretEnvNames, MODEL_RE } from './providers.js';
import { createLogger } from './logger.js';
import { classify, needsApproval, runSsh, runSsh2, runPlink, passVar, encodePass, decodePass } from './infra.js';
import { timingSafeEqual } from 'node:crypto';
import { setEnvVar, KEY_RE } from './envfile.js';
import { MODES, splitMode, levelOf, modeAgent, modeLabel } from './modes.js';
import { createVault, SECRET_NAME_RE, PLACEHOLDER_RE, placeholder, validateSecret } from './vault.js';
import { createProbe, collectSystem } from './system.js';
import { createOfficeCtl, officeCtlFromEnv, trusted, EXIT_RESTART, EXIT_STOP } from './office-ctl.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
/** Días que una misión borrada se guarda en la papelera antes de borrarse del todo (TRASH_DAYS, 30 por defecto). */
export const TRASH_DAYS = Math.max(1, Number(process.env.TRASH_DAYS) || 30);
import { createTelegram } from './telegram.js';
import { createMedia } from './media.js';
import { createBackups, applyRestore } from './backup.js';
import { createDispatcher, askClaude } from './dispatcher.js';
import { titleFrom } from './titles.js';
import { joinVideos, isVideo, MAX_CLIPS } from './video-join.js';
import { createMeetings, MAX_AUDIO_BYTES } from './meetings.js';
import { KINDS } from './meeting-notes.js';
import { createVoiceModels } from './voice-models.js';
import { createAudioStore } from './meeting-audio.js';
import { checkUpload, saveFile, readStored, removeFile, removeTaskDir, fileFor, isImage, extOf, MAX_FILE_BYTES, MAX_FILES_PER_TASK, MAX_TOTAL_BYTES, dirFor } from './attachments.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const MANUAL_STATUSES = new Set(['backlog', 'review', 'done']); // el resto lo mueve el runner
// Modos válidos: ver server/modes.js (full = control total de este equipo; los de nivel read valen con cualquier motor)
const SERVER_ENVS = new Set(['prod', 'staging', 'dev']);
/** Valida la lista de servidores (sin secretos: nada de contraseñas ni claves). */
function parseServers(raw) {
  if (!Array.isArray(raw) || raw.length > 100) return { error: 'Lista de servidores inválida' };
  const seen = new Set(); const out = [];
  for (const s of raw) {
    const name = String(s?.name ?? '').trim();
    if (!/^[\w][\w .-]{0,39}$/.test(name)) return { error: `Nombre inválido: «${name.slice(0, 40)}» (letras, números, espacio, punto, guion; máx. 40)` };
    if (seen.has(name.toLowerCase())) return { error: `Nombre repetido: ${name}` };
    seen.add(name.toLowerCase());
    const host = String(s.host ?? '').trim();
    if (!/^[\w][\w.-]{0,99}$/.test(host)) return { error: `Host inválido en «${name}»` };
    const user = String(s.user ?? '').trim();
    if (user && !/^[\w][\w.-]{0,39}$/.test(user)) return { error: `Usuario inválido en «${name}»` };
    const port = s.port === '' || s.port == null ? 22 : Number(s.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: `Puerto inválido en «${name}»` };
    const env = SERVER_ENVS.has(s.env) ? s.env : 'prod';
    if (out.some((o) => passVar(o.name) === passVar(name))) return { error: `«${name}» se parece demasiado a otro servidor (mismo nombre sin símbolos)` };
    out.push({ name, host, user, port, env, notes: String(s.notes ?? '').slice(0, 500), allow_all: s.allow_all === true, client: s.client === 'plink' ? 'plink' : 'ssh' });
  }
  return { value: out };
}
const MAX_REVIEWERS = 4;

/** Enciende un servidor local. Sin shell: se lanza el programa con argumentos fijos (el puerto sale de la configuración, nunca de la petición). */
/** ¿El servidor está en otra máquina? (p. ej. la oficina en Docker y Ollama en el PC: host.docker.internal) */
export const isRemoteUrl = (url) => { try { return !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(url).hostname); } catch { return false; } };
const lmUrl = () => process.env.LMSTUDIO_URL || 'http://127.0.0.1:1234/v1';
/** Desde Docker no se pueden abrir ni cerrar programas de Windows: se dice claro y cómo hacerlo a mano. */
const remoteError = (label, action) => new Error(`La oficina corre en Docker y ${label} está en tu PC: desde aquí no puedo ${action}lo. `
  + (label === 'Ollama'
    ? (action === 'apagar' ? 'Ciérralo en Windows: icono de Ollama junto al reloj (clic derecho) → «Quit Ollama».' : 'Ábrelo en Windows desde el menú Inicio («Ollama»).')
    : (action === 'apagar' ? 'Detén su servidor en LM Studio (pestaña Developer → Stop) o cierra la app.' : 'Abre LM Studio y activa su servidor local (pestaña Developer → Start).')));

export const defaultServerCtl = {
  lmstudio: (port) => new Promise((resolve, reject) => {
    if (isRemoteUrl(lmUrl())) return reject(remoteError('LM Studio', 'encender'));
    const run = (retry) => execFile(config.lmsBin, ['server', 'start', '--port', String(port)], { timeout: 30_000, windowsHide: true }, (err) => (err && err.code !== 'ENOENT' && retry ? setTimeout(() => run(false), 2000) : err ? reject(new Error(err.code === 'ENOENT' ? 'No encontré el programa «lms» de LM Studio (define LMS_BIN en .env)' : err.message)) : resolve()));
    run(true);
  }),
  ollama: () => new Promise((resolve, reject) => {
    if (isRemoteUrl(config.ollamaUrl)) return reject(remoteError('Ollama', 'encender'));
    const child = spawnProc(config.ollamaBin, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'No encontré el programa «ollama» (define OLLAMA_BIN en .env)' : e.message)));
    child.once('spawn', () => { child.unref(); resolve(); }); // sigue vivo aunque se cierre la oficina
  }),
  /** Apaga el servidor. Ollama no tiene comando de apagado: se cierran sus procesos (y la bandeja, que si no lo reabre). */
  stop: {
    lmstudio: () => new Promise((resolve, reject) => {
      if (isRemoteUrl(lmUrl())) return reject(remoteError('LM Studio', 'apagar'));
      execFile(config.lmsBin, ['server', 'stop'], { timeout: 30_000, windowsHide: true }, (err) => (err ? reject(new Error(err.code === 'ENOENT' ? 'No encontré el programa «lms» de LM Studio (define LMS_BIN en .env)' : err.message)) : resolve()));
    }),
    ollama: async () => {
      if (isRemoteUrl(config.ollamaUrl)) throw remoteError('Ollama', 'apagar');
      const kill =(name) => new Promise((resolve) => execFile('taskkill', ['/F', '/IM', name], { windowsHide: true }, () => resolve()));
      await kill('ollama app.exe'); await kill('ollama.exe');
    },
  },
};

/** Modelos de LM Studio vía su CLI: tamaño real en disco y sacarlos de la memoria. Sin shell; el id es el que listó LM Studio. */
export const defaultLmsCtl = {
  /** Map id → bytes, o null si `lms` no está o falla (entonces se estima el tamaño por el nombre). */
  sizes: () => new Promise((resolve) => execFile(config.lmsBin, ['ls', '--json'], { timeout: 15_000, windowsHide: true, maxBuffer: 4e6 }, (err, out) => {
    if (err) return resolve(null);
    try { resolve(new Map(JSON.parse(out).filter((m) => m.modelKey && m.sizeBytes > 0).map((m) => [m.modelKey, m.sizeBytes]))); } catch { resolve(null); }
  })),
  /** Sin id descarga todos. Nunca falla: si no estaba cargado no hay nada que hacer. */
  unload: (id) => new Promise((resolve) => {
    if (id && !MODEL_RE.test(id)) return resolve();
    execFile(config.lmsBin, id ? ['unload', id] : ['unload', '--all'], { timeout: 30_000, windowsHide: true }, () => resolve());
  }),
};

export function createApp({ db = openDb(), voiceModels, voiceWorkerFn, meetingsDir = config.meetingsDir, askNotes, lmsCtl = defaultLmsCtl, runnerOpts = {}, now, providers = loadProviders(), logger = createLogger(), envFile = config.envFile, probe = createProbe({ config }), attachmentsDir = config.attachmentsDir, deliverablesDir = config.deliverablesDir, dispatcher, docsRoot = config.docsRoot, openFolder = (dir) => spawnProc('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref(), ollamaFetch = fetch, serverCtl = defaultServerCtl, freeMem = freemem, runSshFn = runSsh, runSsh2Fn = runSsh2, runPlinkFn = runPlink, approvalWaitMs = 15 * 60_000, agentSources = config.agentSources, officeCtl = createOfficeCtl(), telegramFetch = fetch, mediaOpts = {}, joinFn = (clips) => joinVideos(clips, { bin: config.ffmpegBin }), backupPaths = { dbFile: config.dbFile, envFile, dirs: { adjuntos: attachmentsDir, entregas: deliverablesDir, reuniones: meetingsDir, agentes: config.agentsDir } }, backupDir = config.backupDir } = {}) {
  const startedAt = new Date();
  const APPROVAL_WAIT_MS = approvalWaitMs;
  /** Contraseña guardada de un servidor (vive en .env, codificada); null = se usa tu llave SSH. */
  const serverPassword = (name) => decodePass(process.env[passVar(name)]);
  const vault = createVault({ envFile }); // secretos que el agente usa sin verlos
  /** Lo que escribes: NOMBRE_TOKEN=valor (o PASSWORD, SECRET, API_KEY…) pasa a la bóveda y el agente solo recibe el marcador. */
  const secretsDirect = () => db.settings().secrets_direct === 1;
  const guardSecrets = (text, taskId = null) => {
    if (secretsDirect()) return { text, names: [] }; // modo Directo: lo que escribes le llega al agente tal cual
    const { text: clean, saved } = vault.capture(text);
    for (const s of saved) {
      db.scrubSecret(s.value, placeholder(s.name)); // y desaparece de los registros donde ya estuviera
      db.audit('vault.set', taskId, `${s.name} (desde tu mensaje)`);
      if (taskId) runner.log(taskId, 'info', `🔑 Guardé ${s.name} en tus secretos: el agente solo ve ${placeholder(s.name)} y la oficina pone el valor al ejecutar.`);
    }
    if (saved.length) broadcast({ type: 'vault' });
    return { text: clean, names: saved.map((s) => s.name) };
  };
  const pinHostKey = (name, fp) => { db.setServers(db.servers().map((s) => (s.name === name ? { ...s, hostkey: fp } : s))); db.audit('servers.hostkey', null, `${name}: ${fp}`); };
  const sshRun = (o) => {
    const password = serverPassword(o.server.name);
    if (o.server.client === 'plink') return runPlinkFn({ server: o.server, command: o.command, stdin: o.stdin ?? null, password, plinkBin: config.plinkBin }); // elegido por ti en ese servidor
    return password
      ? runSsh2Fn({ server: o.server, command: o.command, stdin: o.stdin ?? null, password, pinned: o.server.hostkey ?? null, onPin: (fp) => pinHostKey(o.server.name, fp) })
      : runSshFn({ ...o, sshBin: config.sshBin });
  };
  /** Lo que ve la web de cada servidor: nunca la contraseña, solo si hay una guardada. */
  setUserFolders(() => db.folders());
  const publicServers = () => db.servers().map((s) => ({ ...s, has_password: !!serverPassword(s.name) }));
  const engineSet = () => new Set(['auto', ...['claude', 'ollama', 'codex'].filter((e) => !db.disabledEngines().includes(e)), ...Object.keys(providers)]);
  /** Recarga los proveedores en el mismo objeto (el runner conserva la referencia). */
  // Los proveedores apagados a mano se quitan del conjunto activo (su clave sigue guardada en .env).
  const applyOff = () => { for (const n of db.disabledProviders()) delete providers[n]; };
  const reloadProviders = () => { for (const k of Object.keys(providers)) delete providers[k]; Object.assign(providers, loadProviders()); applyOff(); };
  applyOff();
  // Medición de modelos (Ollama y LM Studio): una a la vez; el resultado queda guardado para comparar y elegir.
  const benches = {};
  const benchOf = (engine) => (benches[engine] ??= { running: false, current: null, total: 0, results: [], skipped: [], free_gb: null, abort: null });
  // lo medido se guarda tras cada modelo y se une a lo anterior: medir de nuevo o reintentar uno no borra el resto
  const benchView = (engine) => {
    const bench = benchOf(engine);
    const last = db.engineBench(engine);
    return bench.running
      ? { engine, running: true, current: bench.current, done: bench.results.length, total: bench.total, results: last?.results ?? [], skipped: last?.skipped ?? bench.skipped, best: last?.best ?? null, changed_from: null, at: last?.at ?? null, free_gb: bench.free_gb }
      : { engine, running: false, current: null, total: last?.results?.length ?? 0, results: last?.results ?? [], skipped: last?.skipped ?? [], best: last?.best ?? null, changed_from: last?.changed_from ?? null, at: last?.at ?? null, free_gb: last?.free_gb ?? null };
  };
  const sockets = new Set();
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const ws of sockets) if (ws.readyState === 1) ws.send(s); };
  const emit = (id, extra = {}) => { const task = db.getTask(id); if (task) broadcast({ type: 'task', task, ...extra }); };
  const media = createMedia({ db, logger, save: (...a) => runner.saveDeliverable(...a), onChange: (id) => broadcast({ type: 'files', task_id: id }), ...mediaOpts });
  const backups = createBackups({ db, paths: backupPaths, defaultDir: backupDir, logger, onChange: () => broadcast({ type: 'backups' }) });
  const runner = createRunner(db, emit, { media, attachmentsDir, deliverablesDir, ...runnerOpts, providers, logger });
  dispatcher ??= createDispatcher({ listAgents, agentsDir: config.agentsDir, logger, roster: (space, agents) => agentsIn(space, agents, db.agentSpaces()), ask: (p) => askClaude(p, { spawnFn: runnerOpts.spawnFn }) });
  // ---------- modos de la oficina: sistemas y marketing ----------
  /** Agentes con los modos en los que trabaja cada uno (la web muestra solo los del modo activo). */
  const agentsWithSpaces = () => { const created = db.agentSpaces(); return listAgents().map((a) => ({ ...a, spaces: agentSpaces(a.name, created) })); };
  const spacesInfo = () => {
    const agents = agentsWithSpaces(); const s = db.spaces();
    return { ...s, list: Object.values(SPACES).map((x) => ({ ...x, enabled: s.enabled.includes(x.id), agents: agents.filter((a) => a.spaces.includes(x.id)).length })), missing: missingAgents(agents.map((a) => a.name)) };
  };
  /** Crea los agentes de marketing que falten. Sin `all`, solo los que nunca se crearon: si borraste uno, se respeta. */
  async function installMarketing(all = false) {
    const before = all ? [] : db.installedAgents();
    const names = await installAgents(config.agentsDir, missingAgents(listAgents().map((a) => a.name)).filter((n) => !before.includes(n)));
    db.setInstalledAgents(names);
    if (names.length) { db.audit('agent.create', null, `modo Marketing: ${names.join(', ')}`); logger.info(`Agentes de marketing creados (${names.length}): ${names.join(', ')}`); broadcast({ type: 'agents-changed' }); }
    return names;
  }
  /** Al iniciar: si Marketing está en uso y una actualización trae agentes nuevos, se crean. */
  const syncMarketing = () => (db.spaces().active === 'marketing' ? installMarketing() : Promise.resolve([]));
  const scheduler = createScheduler({ db, runner, emit, now, logger });
  voiceModels ??= createVoiceModels(config.voiceModelsDir, { onProgress: (models) => broadcast({ type: 'meeting-models', models }) });
  // Motores que pueden escribir las notas de una reunión: Claude Code y los proveedores de chat activos.
  const noteEngines = () => [
    ...(db.disabledEngines().includes('claude') ? [] : [{ id: 'claude', label: 'Claude', kind: 'claude', local: false }]),
    ...publicProviders(providers).map((p) => ({ id: p.name, label: p.name === 'lmstudio' ? 'LM Studio' : p.name, kind: p.local ? 'local' : 'api', local: p.local })),
  ];
  const askForNotes = (engine) => async (system, prompt) => {
    const model = db.engineModels()[engine];
    if (engine === 'claude') {
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (secretEnvNames().includes(k) || /^(SERVER_PASS_|VAULT_|TELEGRAM_)/.test(k)) delete env[k];
      return askClaude(prompt, { spawnFn: runnerOpts.spawnFn, env, model: model || 'sonnet', timeoutMs: 6 * 60_000, args: ['--tools', '', '--strict-mcp-config', '--system-prompt', system] }); // sin herramientas: solo lee y escribe texto
    }
    const p = providers[engine];
    if (!p) throw new Error('Ese motor ya no está disponible');
    let use = model || p.model;
    if (engine === 'lmstudio') {
      const have = await listLmStudio({ url: p.baseUrl }).catch(() => { throw new Error('LM Studio no responde: enciende su servidor en Sistema → Motores y modelos'); });
      use = (have.find((m) => m.name === use) ?? have.find((m) => m.state === 'loaded') ?? have[0])?.name ?? use;
    }
    return (await chat(p, { model: use, system, prompt, signal: AbortSignal.timeout(20 * 60_000) })).text;
  };
  const meetings = createMeetings({ audio: createAudioStore(meetingsDir), engines: noteEngines, askFor: askNotes ?? askForNotes, store: db.meetings, models: voiceModels, modelsDir: config.voiceModelsDir, broadcast, logger, workerFn: voiceWorkerFn });
  logger.subscribe((entry) => broadcast({ type: 'log', entry }));
  // Bot de Telegram opcional: habla con esta misma API por localhost, así reutiliza todas sus validaciones.
  const localUrl = (path) => `http://127.0.0.1:${server.address().port}${path}`;
  const telegram = createTelegram({
    db, envFile, logger, fetchFn: telegramFetch, onChange: () => broadcast({ type: 'telegram' }),
    api: async (method, path, body) => {
      const res = await fetch(localUrl(path), { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    },
    download: async (id) => {
      const res = await fetch(localUrl(`/api/files/${id}?download=1`));
      if (!res.ok) throw new Error(`archivo ${id}: ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
  });
  const publicDir = resolve(config.root, 'public');
  let joining = false; // unir videos usa mucha CPU: de uno en uno

  const send = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const readJson = (req) => new Promise((ok, fail) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > 1e6) { fail(new Error('Cuerpo demasiado grande')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { fail(new Error('JSON inválido')); } });
  });

  /** Cuerpo binario con tope de tamaño; corta la conexión en cuanto se pasa. */
  const readRaw = (req, max) => new Promise((ok, fail) => {
    const chunks = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > max) { fail(new Error(`El archivo supera ${max / 1024 / 1024} MB`)); req.destroy(); } else chunks.push(d); });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });
  const dropAttachments = (id) => removeTaskDir(attachmentsDir, id).catch(() => {});
  /** Borra del todo una misión y sus pasos: descarta cambios sin aplicar, adjuntos, chat y la fila. */
  async function purgeTask(id) {
    for (const c of db.allChildren(id)) await purgeTask(c.id);
    runner.cancel(id);
    await runner.discardChanges(id, { force: true }).catch(() => {}); // sin cambios pendientes no hace nada
    const files = db.deliverables(id).length;
    db.deleteTask(id);
    await dropAttachments(id);
    if (files) await removeTaskDir(deliverablesDir, id).catch(() => {}); // sus archivos entregados
    broadcast({ type: 'deleted', id });
  }
  /** La papelera se vacía sola: lo que lleva más de TRASH_DAYS días se borra del todo. */
  async function purgeOldTrash() {
    const ids = db.trashOlderThan(TRASH_DAYS);
    for (const id of ids) if (db.getTask(id)) await purgeTask(id);
    if (ids.length) { db.audit('trash.auto', null, `${ids.length} misiones de más de ${TRASH_DAYS} días`); broadcast({ type: 'trash' }); }
    return ids.length;
  }

  // ---------- reiniciar y detener la oficina ----------
  let closing = false;
  const officeInfo = () => ({ state: closing ? 'closing' : 'running', started_at: startedAt.toISOString(), launcher: officeCtl.launcher, can_restart: officeCtl.canRestart, can_stop: officeCtl.canStop, outdated: officeCtl.outdated() });
  const busyTasks = () => db.listTasks().filter((t) => ['running', 'queued'].includes(t.status)).length;
  /** Cancela lo que esté en curso (vuelve al Hangar y no quedan agentes sueltos trabajando) y termina el proceso. */
  async function closeOffice(code) {
    runner.setPaused(true); // que no arranque nada más mientras se cierra
    if (busyTasks()) runner.cancelAll();
    const end = Date.now() + 5000;
    while (Date.now() < end && Object.values(runner.stats().active).some((n) => n > 0)) await new Promise((ok) => setTimeout(ok, 50));
    officeCtl.exit(code);
  }

  function validate(body, { partial = false } = {}) {
    const agents = new Set(listAgents().map((a) => a.name));
    const out = {};
    for (const k of ['title', 'description', 'project', 'agent', 'engine', 'mode', 'model']) if (body[k] !== undefined) out[k] = body[k];
    if (out.model === '') out.model = null;
    if (out.model != null && !MODEL_RE.test(out.model)) return { error: 'Modelo inválido' };
    if (!partial || 'title' in out) if (typeof out.title !== 'string' || !out.title.trim()) return { error: 'Falta el título' };
    if (!partial || 'agent' in out) if (!agents.has(out.agent)) return { error: 'Agente desconocido' };
    if ('engine' in out && !engineSet().has(out.engine)) return { error: 'Motor inválido (¿falta la clave del proveedor o está desactivado?)' };
    if ('mode' in out && !MODES.has(out.mode)) return { error: 'Modo inválido' };
    if ('mode' in out) Object.assign(out, splitMode(out.mode)); // receta que actúa → su permiso (edit/infra/full) + la receta
    // Modo infraestructura con Claude Code sin servidor de destino: no podría operar nada y se quedaría en un plan. Mejor avisar al crear.
    if (out.mode === 'infra' && !isServerRef(out.project) && (!partial || 'engine' in out) && ['auto', 'claude'].includes(out.engine ?? 'auto')) {
      return { error: 'Para que el agente opere un servidor elige uno en «Proyecto» (agrégalo antes en Sistema → Ajustes → Servidores). Sin servidor de destino solo puede entregar un plan: en ese caso elige otro motor (Codex, Ollama…).' };
    }
    if (out.mode === 'full') {
      if (isServerRef(out.project)) return { error: 'Control total es para este equipo. Para un servidor elige «Operar un servidor».' };
      if (isExtraRoot(out.project)) return { error: 'Las carpetas extra son de solo lectura: elige otro proyecto o ninguno' };
    }
    if (isServerRef(out.project)) {
      if (!findServers(out.project, db.servers())) return { error: 'Servidor desconocido (agrégalo en Sistema → Ajustes)' };
      if (out.mode === 'edit') return { error: 'Un servidor se trabaja en modo infraestructura: el agente planifica y tú ejecutas' };
    } else if (out.project) {
      if (!resolveProject(out.project)) return { error: 'Proyecto fuera de htdocs o inexistente' };
      if (isExtraRoot(out.project) && out.mode === 'edit') return { error: 'Las carpetas extra son de solo lectura' };
    } else if (out.mode === 'edit') return { error: 'Editar requiere un proyecto' };
    return { value: out };
  }

  /** Agentes que revisarán la misión al terminar: lista de agentes existentes, sin repetir ni incluir al propio autor. */
  function parseChain(raw, author) {
    if (raw == null || raw === '') return { value: [] };
    if (!Array.isArray(raw)) return { error: 'La revisión automática debe ser una lista de agentes' };
    const agents = new Set(listAgents().map((a) => a.name));
    const out = [...new Set(raw)];
    if (out.length > MAX_REVIEWERS) return { error: `Como máximo ${MAX_REVIEWERS} revisores` };
    for (const a of out) {
      if (typeof a !== 'string' || !agents.has(a)) return { error: `Revisor desconocido: ${String(a).slice(0, 40)}` };
      if (a === author) return { error: 'Un agente no puede revisarse a sí mismo' };
    }
    return { value: out };
  }

  /** Ejecutar con permiso de edición exige confirmación explícita (confirm:true). */
  /** Pide confirmación si la misión puede editar archivos o actuar de verdad sobre un servidor (Claude Code + modo infraestructura). */
  const needsConfirm = (task) => {
    const plan = route(task, db.disabledEngines(), runner.down());
    return plan.mode === 'edit' || plan.mode === 'full' || (plan.mode === 'infra' && isServerRef(task.project)); // cualquier motor actúa
  };

  function costs() {
    const s = db.settings();
    return { today: db.costToday(), daily_budget_usd: s.daily_budget_usd, byAgent: db.costByAgent(), byDay: db.costByDay() };
  }

  function scheduleFrom(body) {
    const tpl = body.template ? TEMPLATES.find((t) => t.id === body.template) : null;
    if (body.template && !tpl) return { error: 'Plantilla desconocida' };
    const s = {
      name: body.name ?? tpl?.name,
      spec: body.spec ?? tpl?.spec,
      project: body.project || tpl?.defaultProject || null,
      agent: body.agent ?? tpl?.agent,
      engine: body.engine ?? 'auto',
      title: body.title ?? tpl?.title,
      description: body.description ?? tpl?.description ?? '',
    };
    if (typeof s.name !== 'string' || !s.name.trim()) return { error: 'Falta el nombre' };
    if (typeof s.title !== 'string' || !s.title.trim()) return { error: 'Falta el título' };
    if (!listAgents().some((a) => a.name === s.agent)) return { error: 'Agente desconocido' };
    if (!engineSet().has(s.engine)) return { error: 'Motor inválido' };
    const specErr = validateSpec(s.spec);
    if (specErr) return { error: specErr };
    if (isServerRef(s.project)) { if (!findServers(s.project, db.servers())) return { error: 'Servidor desconocido (agrégalo en Sistema → Ajustes)' }; }
    else if (s.project && !resolveProject(s.project)) return { error: 'Proyecto fuera de htdocs o inexistente' };
    if (tpl?.needsProject && !s.project) return { error: 'Esta plantilla requiere un proyecto' };
    return { value: s };
  }

  async function api(req, res, url) {
    const m = (re) => url.pathname.match(re);
    const method = req.method;
    let r;
    // Una misión en la papelera solo se puede ver (su chat), restaurar o borrar del todo.
    const tm = m(/^\/api\/tasks\/(\d+)(?:\/([\w-]+))?$/);
    if (tm && !(tm[2] === 'restore' || (!tm[2] && method === 'DELETE') || (tm[2] === 'events' && method === 'GET')) && db.getTask(Number(tm[1]))?.deleted_at) {
      return send(res, 410, { error: 'Esta misión está en la papelera: restáurala para retomarla' });
    }
    // ---------- papelera ----------
    if (method === 'GET' && url.pathname === '/api/clients') return send(res, 200, { open: sockets.size }); // pestañas con la web abierta (lo usa el arranque automático)
    if (method === 'GET' && url.pathname === '/api/trash') return send(res, 200, { days: TRASH_DAYS, items: db.trashList() });
    if (method === 'DELETE' && url.pathname === '/api/trash') { // vaciar: borra del todo
      const items = db.trashList();
      for (const t of items) await purgeTask(t.id);
      db.audit('trash.empty', null, `${items.length} misiones`);
      broadcast({ type: 'trash' });
      return send(res, 200, { purged: items.length });
    }
    if (method === 'POST' && (r = m(/^\/api\/tasks\/(\d+)\/restore$/))) {
      const id = Number(r[1]);
      const task = db.getTask(id);
      if (!task?.deleted_at) return send(res, 404, { error: 'No está en la papelera' });
      const ids = db.restoreTask(id);
      for (const x of ids) emit(x);
      runner.log(id, 'info', '♻ Restaurada desde la papelera');
      db.audit('task.restore', id, task.title);
      broadcast({ type: 'trash' });
      return send(res, 200, db.getTask(id));
    }

    if (method === 'GET' && url.pathname === '/api/office') return send(res, 200, officeInfo());
    if (method === 'POST' && (r = m(/^\/api\/office\/(restart|stop)$/))) {
      const restart = r[1] === 'restart';
      if (!(restart ? officeCtl.canRestart : officeCtl.canStop)) {
        return send(res, 409, { error: officeCtl.launcher === 'docker' ? 'En Docker la oficina se detiene desde Docker Desktop' : 'La oficina no se abrió con su lanzador: ciérrala y ábrela con iniciar-oficina.cmd' });
      }
      if (closing) return send(res, 409, { error: 'La oficina ya se está cerrando' });
      const body = await readJson(req);
      const busy = busyTasks();
      if (busy && body.confirm !== true) return send(res, 409, { error: `Hay ${busy} misión(es) en curso o en espera: se cancelarán y volverán al Hangar`, needsConfirm: true, busy });
      closing = true;
      db.audit(`office.${r[1]}`, null, busy ? `${busy} misiones canceladas` : '');
      logger.warn(restart ? 'Reinicio pedido desde la web' : 'Detención pedida desde la web');
      res.on('close', () => closeOffice(restart ? EXIT_RESTART : EXIT_STOP)); // cuando la respuesta ya salió
      res.setHeader('Connection', 'close');
      return send(res, 202, officeInfo());
    }
    if (method === 'GET' && url.pathname === '/api/state') {
      return send(res, 200, {
        office: officeInfo(),
        tasks: db.listTasks(), agents: agentsWithSpaces(), spaces: spacesInfo(), projects: listProjects(), stats: runner.stats(),
        engines_off: db.disabledEngines(), servers: publicServers(),
        settings: db.settings(), providers: publicProviders(providers), templates: TEMPLATES, schedules: db.schedules().map((s) => ({ ...s, next_run: nextRun(s, now?.() ?? new Date())?.toISOString() ?? null })), costs: costs(),
        messages: db.messages(150),
      });
    }
    // ---------- importar / exportar agentes (sin repetir: compara nombre y contenido; nunca reemplaza uno tuyo) ----------
    if (method === 'GET' && url.pathname === '/api/agents/export') {
      const names = (url.searchParams.get('names') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const bundle = exportBundle(config.agentsDir, names);
      db.audit('agent.export', null, `${bundle.agents.length} agentes`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="agentes-${bundle.exported_at.slice(0, 10)}.json"` });
      return res.end(JSON.stringify(bundle, null, 2));
    }
    if (method === 'GET' && url.pathname === '/api/agents/scan') return send(res, 200, { sources: agentSources.map((s) => s.label), agents: scanSources(agentSources, config.agentsDir) });
    if (method === 'POST' && url.pathname === '/api/agents/import') {
      let body; try { body = await readJson(req); } catch (e) { return send(res, 400, { error: e.message }); }
      let items;
      if (Array.isArray(body.ids)) { // desde «Buscar en este equipo»: el servidor relee el disco, el navegador solo elige
        if (body.ids.length > MAX_IMPORT) return send(res, 400, { error: `Como máximo ${MAX_IMPORT} agentes por vez` });
        items = pickScanned(agentSources, body.ids.filter((x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)));
        if (!items.length) return send(res, 400, { error: 'Esos agentes ya no están en el equipo; vuelve a buscar' });
      } else {
        const up = readUpload(body);
        if (up.error) return send(res, 400, { error: up.error });
        items = up.items;
      }
      if (body.dry) return send(res, 200, { results: planImport(items, config.agentsDir).map(({ content, ...p }) => p) });
      const results = await applyImport(items, config.agentsDir);
      const done = results.filter((r) => r.status === 'importado').map((r) => r.name);
      if (done.length) {
        db.audit('agent.import', null, done.join(', '));
        logger.info(`Agentes importados (${done.length}): ${done.join(', ')}`);
        broadcast({ type: 'agents-changed' });
      }
      return send(res, 200, { results });
    }
    if (method === 'GET' && url.pathname === '/api/replies/history') return send(res, 200, db.userHistory(Math.min(500, Number(url.searchParams.get('limit')) || 100)));
    if (method === 'GET' && url.pathname === '/api/messages') return send(res, 200, db.messages(Math.min(500, Number(url.searchParams.get('limit')) || 150)));
    if (method === 'GET' && url.pathname === '/api/costs') return send(res, 200, costs());
    if (method === 'GET' && url.pathname === '/api/audit') return send(res, 200, db.auditLog(200));
    if (url.pathname === '/api/settings') {
      if (method === 'GET') return send(res, 200, db.settings());
      if (method === 'PUT') {
        try { const s = db.setSettings(await readJson(req)); db.audit('settings.update', null, JSON.stringify(s)); logger.info('Ajustes actualizados'); runner.kick(); return send(res, 200, s); } catch (e) { return send(res, 400, { error: e.message }); }
      }
    }

    // --- modos de la oficina ---
    if (url.pathname === '/api/spaces') {
      if (method === 'GET') return send(res, 200, spacesInfo());
      if (method === 'PUT') {
        const body = await readJson(req);
        let s; try { s = db.setSpaces({ active: body.active, enabled: body.enabled }); } catch (e) { return send(res, 400, { error: e.message }); }
        let created = [];
        try { if (s.active === 'marketing') created = await installMarketing(); } catch (e) { logger.error(`No se pudieron crear los agentes de marketing: ${e.message}`); }
        db.audit('spaces.update', null, `activo: ${s.active} · encendidos: ${s.enabled.join(', ')}`);
        broadcast({ type: 'spaces' });
        return send(res, 200, { ...spacesInfo(), created });
      }
    }
    if (method === 'POST' && url.pathname === '/api/spaces/agents') {
      const created = await installMarketing(true);
      return send(res, 200, { ...spacesInfo(), created });
    }

    // --- Telegram: conectar el bot y vincular celulares ---
    if (method === 'GET' && url.pathname === '/api/telegram') return send(res, 200, telegram.status());
    if (url.pathname === '/api/telegram/token' && ['PUT', 'DELETE'].includes(method)) {
      try { if (method === 'PUT') await telegram.setToken((await readJson(req)).token); else telegram.removeToken(); } catch (e) { return send(res, 400, { error: e.message }); }
      broadcast({ type: 'telegram' });
      return send(res, 200, telegram.status());
    }
    if (method === 'PUT' && url.pathname === '/api/telegram/edit') {
      const { enabled } = await readJson(req);
      if (typeof enabled !== 'boolean') return send(res, 400, { error: 'Falta enabled (true/false)' });
      db.setTelegramEdit(enabled);
      db.audit(enabled ? 'telegram.edit_on' : 'telegram.edit_off', null, '');
      broadcast({ type: 'telegram' });
      return send(res, 200, telegram.status());
    }
    if (method === 'POST' && url.pathname === '/api/telegram/pair') {
      try { telegram.newCode(); } catch (e) { return send(res, 409, { error: e.message }); }
      return send(res, 200, telegram.status());
    }
    if ((r = m(/^\/api\/telegram\/chats\/(-?\d+)$/)) && method === 'DELETE') {
      if (!telegram.unpair(r[1])) return send(res, 404, { error: 'Ese celular no está vinculado' });
      broadcast({ type: 'telegram' });
      return send(res, 200, telegram.status());
    }

    // --- imágenes y videos con IA ---
    if (url.pathname === '/api/media') {
      if (method === 'GET') return send(res, 200, media.status());
      if (method === 'PUT') { try { media.setSettings(await readJson(req)); } catch (e) { return send(res, 400, { error: e.message }); } return send(res, 200, media.status()); }
    }
    if (method === 'GET' && url.pathname === '/api/media/balance') { try { return send(res, 200, await media.balance()); } catch (e) { return send(res, 409, { error: e.message }); } }
    if ((r = m(/^\/api\/media\/(\d+)(\/generate)?$/)) && method === (r[2] ? 'POST' : 'DELETE')) {
      try { if (r[2]) return send(res, 202, media.generate(Number(r[1]))); media.remove(Number(r[1])); return send(res, 200, { ok: true }); } catch (e) { return send(res, e.status ?? 409, { error: e.message }); }
    }
    if ((r = m(/^\/api\/tasks\/(\d+)\/media$/)) && method === 'GET') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      return send(res, 200, (task.kind === 'objective' ? db.children(task.id).map((c) => c.id) : [task.id]).flatMap((id) => media.ofTask(id)));
    }

    // --- copias de seguridad ---
    if (url.pathname === '/api/backups') {
      if (method === 'GET') return send(res, 200, await backups.status());
      if (method === 'PUT') { const { dir, auto } = await readJson(req); await backups.setSettings({ dir, auto }); return send(res, 200, await backups.status()); }
      if (method === 'POST') { try { await backups.run('manual'); } catch (e) { return send(res, 409, { error: e.message }); } return send(res, 200, await backups.status()); }
    }
    if ((r = m(/^\/api\/backups\/(oficina-[\d_-]+)\/restore$/)) && method === 'POST') {
      if (!officeCtl.canRestart) return send(res, 409, { error: 'Para restaurar hay que reiniciar, y la oficina no se abrió con su lanzador: ciérrala y ábrela con iniciar-oficina.cmd' });
      if (closing) return send(res, 409, { error: 'La oficina ya se está cerrando' });
      if ((await readJson(req)).confirm !== true) return send(res, 409, { error: 'Restaurar reemplaza las misiones y ajustes actuales: requiere confirmación', needsConfirm: true, busy: busyTasks() });
      if (meetings.recording()) return send(res, 409, { error: 'Hay una reunión grabando: termínala antes de restaurar, o se perdería' });
      await backups.order(r[1]);
      closing = true;
      logger.warn(`Restauración pedida: ${r[1]}`);
      res.on('close', () => closeOffice(EXIT_RESTART));
      res.setHeader('Connection', 'close');
      return send(res, 202, officeInfo());
    }

    // --- archivos entregados por los agentes ---
    if (method === 'GET' && url.pathname === '/api/files') return send(res, 200, db.library());
    if ((r = m(/^\/api\/tasks\/(\d+)\/files$/)) && method === 'GET') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      const own = task.kind === 'objective' ? db.children(task.id).map((c) => c.id) : [task.id]; // un objetivo muestra lo que entregaron sus pasos
      return send(res, 200, own.flatMap((id) => db.deliverables(id)).map(({ sha: _sha, ...f }) => f));
    }
    // Une varios clips (en el orden pedido) en un MP4 nuevo; los originales no se tocan.
    if ((r = m(/^\/api\/tasks\/(\d+)\/join-videos$/)) && method === 'POST') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      const ids = (await readJson(req)).files;
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > MAX_CLIPS || new Set(ids).size !== ids.length) return send(res, 400, { error: `Elige entre 2 y ${MAX_CLIPS} videos distintos` });
      const own = new Set(task.kind === 'objective' ? db.children(task.id).map((c) => c.id) : [task.id]);
      const clips = ids.map((id) => (Number.isInteger(id) ? db.getDeliverable(id) : null));
      if (clips.some((f) => !f || !own.has(f.task_id) || !isVideo(f.name))) return send(res, 400, { error: 'Alguno de los archivos no es un video de esta misión' });
      if (joining) return send(res, 409, { error: 'Ya se están uniendo otros videos: espera a que terminen' });
      joining = true;
      try {
        const buf = await joinFn(clips.map((f) => ({ name: f.name, path: fileFor(deliverablesDir, f) })));
        const owner = clips.at(-1);
        const f = await runner.saveDeliverable(owner.task_id, 'video-unido.mp4', buf, owner.turn) ?? db.lastDeliverable(owner.task_id, 'video-unido.mp4');
        db.audit('video.join', task.id, `${clips.length} clips`);
        broadcast({ type: 'files', task_id: owner.task_id });
        const { sha: _sha, ...out } = f;
        return send(res, 201, out);
      } catch (e) { logger.warn(`Unir videos (misión #${task.id}): ${e.message}`); return send(res, 409, { error: e.message }); } finally { joining = false; }
    }
    if ((r = m(/^\/api\/files\/(\d+)$/))) {
      const f = db.getDeliverable(Number(r[1]));
      if (!f) return send(res, 404, { error: 'Ese archivo ya no existe' });
      if (method === 'DELETE') {
        db.deleteDeliverable(f.id);
        await removeFile(deliverablesDir, f).catch(() => {});
        db.audit('file.delete', f.task_id, f.name);
        broadcast({ type: 'files', task_id: f.task_id });
        return send(res, 200, { ok: true });
      }
      if (method === 'GET') {
        const path = fileFor(deliverablesDir, f);
        let size;
        try { size = (await stat(path)).size; } catch { return send(res, 404, { error: 'El archivo ya no está en disco' }); }
        const range = parseRange(req.headers.range, size);
        const headers = viewHeaders(f, url.searchParams.get('download') === '1');
        if (range === 'bad') { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': range ? range.end - range.start + 1 : size, ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` } : {}) });
        const stream = createReadStream(path, range ?? {});
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        return stream.pipe(res);
      }
    }

    // --- sistema ---
    if (method === 'GET' && url.pathname === '/api/system') {
      return send(res, 200, await collectSystem({ db, runner, probe, config, startedAt, now: now?.() ?? new Date() }));
    }
    if (method === 'GET' && url.pathname === '/api/logs') {
      const level = ['info', 'warn', 'error'].includes(url.searchParams.get('level')) ? url.searchParams.get('level') : null;
      return send(res, 200, logger.list({ after: Number(url.searchParams.get('after')) || 0, level }));
    }
    if (method === 'POST' && /^\/api\/queue\/(pause|resume|cancel-all)$/.test(url.pathname)) {
      const action = url.pathname.split('/').pop();
      if (action === 'cancel-all') { const n = runner.cancelAll(); db.audit('queue.cancel_all', null, `${n} tareas`); return send(res, 200, { cancelled: n }); }
      const paused = runner.setPaused(action === 'pause');
      db.audit(`queue.${action}`);
      broadcast({ type: 'queue', paused });
      return send(res, 200, { paused });
    }
    if (method === 'GET' && url.pathname === '/api/models') {
      if (url.searchParams.has('fresh')) probe.ollama.reset?.(); // «Buscar modelos»: leer lo instalado ahora mismo
      const ol = await probe.ollama().catch(() => ({ ok: false }));
      // «Buscar modelos»: lo que ya no está instalado desaparece también de las mediciones guardadas (si el servidor respondió y no hay una medición en curso)
      const forget = (engine, names) => {
        const bn = benchOf(engine);
        if (!url.searchParams.has('fresh') || bn.running || bn.starting) return;
        const b = db.engineBench(engine);
        if (!b) return;
        const results = (b.results ?? []).filter((r) => names.includes(r.name));
        const skipped = (b.skipped ?? []).filter((s) => names.includes(s.name));
        if (results.length === (b.results ?? []).length && skipped.length === (b.skipped ?? []).length) return;
        db.setEngineBench(engine, { ...b, results, skipped, best: recommend(results), changed_from: null });
        logger.info(`${engine === 'ollama' ? 'Ollama' : 'LM Studio'}: se olvidan las mediciones de modelos que ya no están instalados`);
      };
      if (ol.ok) forget('ollama', chatModels(ol.models).map((x) => x.name));
      const ollamaDefault = (ol.ok && pickDefault(ol.models, db.ollamaBench())) || OLLAMA_MODELS.light; // el mejor instalado EN ESTE equipo
      let lm = null; // LM Studio solo responde si su servidor local está encendido
      const lmp = providers.lmstudio;
      if (lmp) {
        try {
          const j = await (await ollamaFetch(`${lmp.baseUrl}/models`, { signal: AbortSignal.timeout(1500) })).json();
          forget('lmstudio', (j.data ?? []).filter((x) => !/embed/i.test(x.id)).map((x) => x.id));
          const best = db.engineBench('lmstudio')?.best;
          lm = (j.data ?? []).filter((x) => !/embed/i.test(x.id)).map((x) => ({ value: x.id, label: x.id, recommended: x.id === best }));
        } catch { lm = null; }
      }
      return send(res, 200, {
        claude: CLAUDE_MODELS,
        codex: await (probe.codexModels?.() ?? Promise.resolve([])).catch(() => []),
        codex_bad: await (probe.codexBadModel?.(db.engineModels().codex) ?? Promise.resolve(null)).catch(() => null), // modelo que tu cuenta ya no ofrece
        ollama: ol.ok ? ollamaChatModels(ol.models, ollamaDefault) : [],
        lmstudio: lm ?? [], lmstudio_up: lm !== null, ollama_up: !!ol.ok,
        engine_models: db.engineModels(), default_seen: db.defaultSeen(),
        defaults: { claude: db.defaultSeen().claude, ollama: ol.ok ? ollamaDefault : null, codex: null, lmstudio: null },
      });
    }
    // --- probar Ollama: una pregunta mínima al modelo que usas (carga el modelo, así que puede tardar) ---
    if (method === 'POST' && m(/^\/api\/system\/ollama\/test$/)) {
      if (db.disabledEngines().includes('ollama')) return send(res, 400, { error: 'Ollama está apagado: enciéndelo primero' });
      if ((runner.stats().active.ollama ?? 0) > 0) return send(res, 409, { error: 'Ollama está ocupado con una misión: espera a que termine para probarlo' });
      const info = await probe.ollama();
      if (!info.ok) return send(res, 200, { ok: false, error: info.error ?? 'Ollama no responde: enciende su servidor' });
      const model = db.engineModels().ollama || pickDefault(info.models ?? [], db.engineBench('ollama'));
      if (!model) return send(res, 200, { ok: false, error: 'No hay ningún modelo de chat instalado (prueba: ollama pull gemma3:4b)' });
      const t0 = Date.now();
      try {
        const r = await ollamaFetch(`${config.ollamaUrl}/api/chat`, {
          method: 'POST', signal: AbortSignal.timeout(120_000),
          body: JSON.stringify({ model, stream: false, keep_alive: 0, options: { num_predict: 12, temperature: 0 }, messages: [{ role: 'user', content: 'Responde solo con la palabra: listo' }] }),
        });
        if (!r.ok) return send(res, 200, { ok: false, model, error: `Ollama respondió ${r.status}` });
        const j = await r.json();
        const text = String(j.message?.content ?? '').trim();
        const ms = Date.now() - t0;
        db.audit('ollama.test', null, `${model} ${ms} ms`);
        return send(res, 200, text ? { ok: true, model, ms, text: text.slice(0, 80) } : { ok: false, model, ms, error: `${model} no devolvió texto (¿es un modelo que «piensa» sin responder?)` });
      } catch (e) {
        return send(res, 200, { ok: false, model, error: e.name === 'TimeoutError' ? `${model} tardó más de 2 min en responder` : e.message });
      }
    }
    // --- apagar el servidor local de Ollama o de LM Studio ---
    if (method === 'POST' && (r = m(/^\/api\/system\/(ollama|lmstudio)\/server\/stop$/))) {
      const engine = r[1];
      const label = engine === 'ollama' ? 'Ollama' : 'LM Studio';
      const lm = providers.lmstudio;
      if (engine === 'lmstudio' && !lm) return send(res, 400, { error: 'LM Studio está apagado en Sistema' });
      const base = engine === 'ollama' ? config.ollamaUrl : lm.baseUrl;
      const up = async () => { try { return (await ollamaFetch(engine === 'ollama' ? `${base}/api/tags` : `${base}/models`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };
      if (!(await up())) return send(res, 200, { ok: true, already: true });
      if ((runner.stats().active[engine] ?? 0) > 0) return send(res, 409, { error: `${label} está ocupado con una misión: espera a que termine o cancélala antes de apagarlo` });
      if (benchOf(engine).running) return send(res, 409, { error: `Hay una medición de ${label} en curso: espera a que termine` });
      try { await (serverCtl.stop ?? defaultServerCtl.stop)[engine](); } catch (e) { return send(res, 400, { error: e.message }); }
      let down = false;
      for (let i = 0; i < 12 && !down; i++) { down = !(await up()); if (!down) await new Promise((r2) => setTimeout(r2, 500)); }
      if (engine === 'ollama') probe.ollama.reset?.(); // que la próxima consulta lo vea apagado ya, no a los 4 s
      db.audit(`${engine}.server.stop`, null, down ? 'ok' : 'sigue respondiendo');
      await refreshDown();
      logger.info(`Servidor de ${label}: ${down ? 'apagado' : 'sigue encendido'}`);
      if (!down) return send(res, 504, { error: `${label} sigue respondiendo tras intentar apagarlo` });
      return send(res, 200, { ok: true, already: false });
    }
    // --- encender el servidor local de Ollama o de LM Studio ---
    if (method === 'POST' && (r = m(/^\/api\/system\/(ollama|lmstudio)\/server$/))) {
      const engine = r[1];
      const label = engine === 'ollama' ? 'Ollama' : 'LM Studio';
      const lm = providers.lmstudio;
      if (engine === 'lmstudio' && !lm) return send(res, 400, { error: 'LM Studio está apagado en Sistema: enciéndelo primero' });
      const base = engine === 'ollama' ? config.ollamaUrl : lm.baseUrl;
      const up = async () => { try { return (await ollamaFetch(engine === 'ollama' ? `${base}/api/tags` : `${base}/models`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };
      if (await up()) return send(res, 200, { ok: true, already: true });
      try { await serverCtl[engine](engine === 'lmstudio' ? new URL(base).port || 1234 : null); } catch (e) { return send(res, 400, { error: e.message }); }
      let ok = false;
      for (let i = 0; i < 60 && !ok; i++) { ok = await up(); if (!ok) await new Promise((r2) => setTimeout(r2, 500)); }
      if (engine === 'ollama') probe.ollama.reset?.(); // que la próxima consulta lo vea encendido ya, no a los 4 s
      db.audit(`${engine}.server.start`, null, ok ? 'ok' : 'sin respuesta');
      await refreshDown();
      logger.info(`Servidor de ${label}: ${ok ? 'encendido' : 'no respondió a tiempo'}`);
      if (!ok) return send(res, 504, { error: `${label} no respondió tras encenderlo (revisa que esté instalado)` });
      return send(res, 200, { ok: true, already: false });
    }
    // --- medir los modelos instalados en esta computadora (Ollama o LM Studio) ---
    if ((r = m(/^\/api\/system\/(ollama|lmstudio)\/benchmark$/))) {
      const engine = r[1];
      const label = engine === 'ollama' ? 'Ollama' : 'LM Studio';
      const bench = benchOf(engine);
      if (method === 'GET') return send(res, 200, benchView(engine));
      if (method === 'POST') {
        if (bench.running || bench.starting) return send(res, 409, { error: 'Ya hay una medición en curso' });
        if (runner.stats().active[engine] > 0) return send(res, 409, { error: `${label} está ocupado con una misión: espera a que termine para medir` });
        // se marca ya: preparar tarda (listar, tamaños, descargar) y un doble clic lanzaba dos mediciones que se pisaban los modelos
        bench.starting = true;
        try {
          const body = await readJson(req).catch(() => ({}));
          // «Reintentar»: solo esos modelos, aunque no quepan en la RAM libre (lo pediste tú expresamente)
          const only = Array.isArray(body.models) ? body.models.filter((n) => typeof n === 'string' && MODEL_RE.test(n)) : null;
          const reset = body.reset === true && !only?.length; // «volver a medir todos de cero»: todos los instalados, sin conservar lo medido antes
          const force = body.force === true || !!only?.length || reset; // «medir también los omitidos»
          let models; let baseUrl; let fetchFn; let measureFn;
          let reclaim = 0; // bytes de modelos ya cargados que se descargan antes de medir
          if (engine === 'ollama') {
            const ol = await probe.ollama().catch(() => ({ ok: false }));
            if (!ol.ok) return send(res, 400, { error: ol.error ?? 'Ollama no responde (¿está iniciado?)' });
            models = ol.models; baseUrl = config.ollamaUrl; fetchFn = ollamaFetch;
          } else {
            const lm = providers.lmstudio;
            if (!lm) return send(res, 400, { error: 'LM Studio está apagado en Sistema: enciéndelo primero' });
            try { models = await listLmStudio({ url: lm.baseUrl, fetchFn: ollamaFetch }); } catch { return send(res, 400, { error: 'LM Studio no responde: abre la app y activa su servidor local (pestaña Developer)' }); }
            const sizes = await lmsCtl.sizes(); // tamaño real en disco: el nombre engaña (un «27b» cuantizado puede ocupar menos de 5 GB)
            if (sizes) models = models.map((x) => (sizes.has(x.name) ? { ...x, size: sizes.get(x.name), size_est: false } : x));
            reclaim = models.filter((x) => x.state === 'loaded').reduce((a, x) => a + (x.size ?? 0), 0);
            baseUrl = lm.baseUrl; fetchFn = ollamaFetch;
            // como `keep_alive: 0` en Ollama: al terminar cada uno se descarga para dejar la RAM al siguiente
            measureFn = async (x, opts) => { const out = await measureLmStudio(x, opts); await lmsCtl.unload(x.name); return out; };
          }
          const installed = chatModels(models).map((x) => x.name);
          if (only?.length) {
            models = models.filter((x) => only.includes(x.name));
            if (!models.length) return send(res, 400, { error: `Ese modelo ya no está instalado en ${label}` });
          }
          const freeGb = (freeMem() + reclaim) / 1e9;
          const { candidates, skipped } = benchCandidates(models, freeGb, { force });
          if (!candidates.length) {
            // hay modelos pero ninguno se puede medir ahora: decir por qué en vez de «no hay modelos»
            if (skipped.length) return send(res, 400, { can_force: true, error: `No hay ningún modelo que se pueda medir ahora: ${skipped.map((s) => `${s.name} (${s.reason})`).join(' · ')}. Cierra programas para liberar memoria o descarga un modelo más pequeño.` });
            return send(res, 400, { error: engine === 'ollama' ? 'No hay modelos de chat que medir (descarga uno, p. ej. «ollama pull gemma3:4b»)' : 'LM Studio no tiene modelos de chat descargados' });
          }
          if (engine === 'lmstudio' && reclaim) { await lmsCtl.unload(); logger.info('LM Studio: modelos descargados de la memoria para poder medir'); }
          Object.assign(bench, { running: true, current: null, total: candidates.length, results: [], skipped, free_gb: Math.round(freeGb * 10) / 10, abort: new AbortController() });
          db.audit(`${engine}.benchmark`, null, `${candidates.length} modelos`);
          logger.info(`Midiendo ${candidates.length} modelos de ${label}`);
          let base = db.engineBench(engine); // lo de antes: se conserva lo que esta medición no vuelva a medir
          // de cero: se descartan las mediciones de los modelos instalados (se medirán todos otra vez); las de los ya
          // desinstalados se conservan y no hay «recomendado anterior» con el que comparar
          if (reset && base) base = { ...base, results: (base.results ?? []).filter((r) => !installed.includes(r.name)), skipped: [], best: null, changed_from: null };
          if (reset) db.audit(`${engine}.benchmark.reset`, null, `${candidates.length} modelos`);
          const save = (results) => {
            const merged = mergeBench(base, { results, skipped, at: new Date().toISOString(), free_gb: bench.free_gb, installed });
            db.setEngineBench(engine, merged);
            return merged;
          };
          if (base?.results?.length) save([]); // ya refleja los desinstalados y los omitidos de ahora
          runBenchmark(candidates, { url: baseUrl, fetchFn, measureFn, signal: bench.abort.signal, onProgress: (results, current) => {
            bench.results = [...results]; bench.current = current;
            if (results.length) save(results); // si el servidor se reinicia a mitad, lo ya medido no se pierde
          } })
            .then((results) => {
              const done = save(results);
              logger.info(`Medición de ${label} terminada. Recomendado: ${done.best ?? 'ninguno'}${done.changed_from ? ` (nuevo: mejor que ${done.changed_from})` : ''}`);
            })
            .catch((e) => logger.warn(`Medición de ${label} falló: ${e.message}`))
            .finally(() => { bench.running = false; bench.current = null; });
          return send(res, 202, benchView(engine));
        } finally { bench.starting = false; }
      }
      if (method === 'DELETE') { bench.abort?.abort(); return send(res, 200, benchView(engine)); }
    }
    if (method === 'PUT' && (r = m(/^\/api\/system\/engines\/(claude|codex|ollama|lmstudio)\/model$/))) {
      const { model } = await readJson(req);
      if (typeof model !== 'string' || (model && !MODEL_RE.test(model))) return send(res, 400, { error: 'Modelo inválido' });
      db.setEngineModel(r[1], model);
      db.audit('engine.model', null, `${r[1]}=${model || 'predeterminado'}`);
      logger.info(`Modelo de ${r[1]}: ${model || 'predeterminado de tu sesión'}`);
      return send(res, 200, { engine: r[1], model });
    }
    if (method === 'PUT' && (r = m(/^\/api\/system\/engines\/(claude|ollama|codex)\/toggle$/))) {
      const { enabled } = await readJson(req);
      if (typeof enabled !== 'boolean') return send(res, 400, { error: 'Falta enabled (true/false)' });
      db.setEngineEnabled(r[1], enabled);
      db.audit(enabled ? 'engine.enabled' : 'engine.disabled', null, r[1]);
      logger.info(`Motor ${r[1]} ${enabled ? 'activado' : 'desactivado'}`);
      broadcast({ type: 'providers' });
      return send(res, 200, { name: r[1], enabled });
    }
    if ((r = m(/^\/api\/system\/providers\/([\w-]+)\/(test|key|toggle)$/))) {
      const def = knownProviders(process.env, db.disabledProviders()).find((p) => p.name === r[1]);
      if (!def) return send(res, 404, { error: 'Proveedor desconocido' });
      if (r[2] === 'toggle' && method === 'PUT') {
        if (!def.configured) return send(res, 400, { error: 'Primero pon la clave del proveedor' });
        const { enabled } = await readJson(req);
        if (typeof enabled !== 'boolean') return send(res, 400, { error: 'Falta enabled (true/false)' });
        db.setProviderEnabled(def.name, enabled);
        reloadProviders();
        db.audit(enabled ? 'provider.enabled' : 'provider.disabled', null, def.name);
        logger.info(`Proveedor ${def.name} ${enabled ? 'activado' : 'desactivado'}`);
        broadcast({ type: 'providers' });
        return send(res, 200, knownProviders(process.env, db.disabledProviders()).find((p) => p.name === def.name));
      }
      if (r[2] === 'test' && method === 'POST') {
        const p = providers[def.name] ?? (db.disabledProviders().includes(def.name) ? loadProviders()[def.name] : undefined); // también se puede probar la clave de uno apagado
        if (!p) return send(res, 400, { error: 'El proveedor no tiene clave configurada' });
        const out = await testProvider(p, { fetchFn: runnerOpts.fetchFn });
        logger[out.ok ? 'info' : 'warn'](`Prueba de ${def.name}: ${out.ok ? `OK (${out.ms} ms)` : out.error}`);
        return send(res, 200, out);
      }
      if (r[2] === 'key') {
        if (!def.needsKey) return send(res, 400, { error: 'Este proveedor no usa clave' });
        if (method === 'PUT') {
          const { key } = await readJson(req);
          if (typeof key !== 'string' || !KEY_RE.test(key)) return send(res, 400, { error: 'Clave inválida (8-300 caracteres imprimibles, sin espacios)' });
          setEnvVar(envFile, def.keyEnv, key);
          process.env[def.keyEnv] = key;
        } else if (method === 'DELETE') {
          setEnvVar(envFile, def.keyEnv, null);
          delete process.env[def.keyEnv];
        } else return send(res, 405, { error: 'Método no permitido' });
        reloadProviders();
        db.audit(method === 'PUT' ? 'provider.key_set' : 'provider.key_removed', null, def.name); // jamás se registra la clave
        logger.info(`Clave de ${def.name} ${method === 'PUT' ? 'guardada' : 'eliminada'}`);
        return send(res, 200, knownProviders(process.env, db.disabledProviders()).find((p) => p.name === def.name));
      }
    }

    // --- tareas ---
    if (method === 'POST' && url.pathname === '/api/tasks') {
      let body = await readJson(req);
      const vaulted = [];
      for (const k of ['title', 'description']) if (typeof body[k] === 'string') { const g = guardSecrets(body[k]); body = { ...body, [k]: g.text }; vaulted.push(...g.names); }
      // Sin título: se saca de las instrucciones (después de guardar los secretos, para que nunca acaben en la etiqueta).
      const autoTitle = body.title === undefined && typeof body.description === 'string';
      if (autoTitle) {
        if (!body.description.trim()) return send(res, 400, { error: 'Cuéntame qué quieres lograr' });
        body = { ...body, title: titleFrom(body.description) };
      }
      // Sin agente (o "auto"): lo elige el despachador y, si ninguno encaja, crea uno nuevo.
      const auto = !body.agent || body.agent === 'auto';
      if (auto) {
        const probe = validate({ ...body, agent: listAgents()[0]?.name });
        if (probe.error) return send(res, 400, { error: probe.error });
      }
      let choice = null;
      const space = db.spaces().active;
      const suggested = auto ? modeAgent(body.mode, listAgents()) : null; // el modo ya dice quién (p. ej. «Nueva función Laravel» → laravel)
      if (suggested) choice = { agent: suggested, reason: `lo sugiere el modo «${modeLabel(body.mode)}»`, created: null };
      else if (auto) {
        try { choice = await dispatcher.choose({ title: body.title, description: body.description ?? '', project: body.project || null, mode: levelOf(body.mode ?? 'read'), space }); } catch (e) { return send(res, 409, { error: `No se pudo elegir agente: ${e.message}` }); }
      }
      if (choice) body = { ...body, agent: choice.agent, ...(autoTitle && choice.title ? { title: choice.title } : {}) };
      const { error, value } = validate(body);
      if (error) return send(res, 400, { error });
      const chain = parseChain(body.review, value.agent);
      if (chain.error) return send(res, 400, { error: chain.error });
      if (choice?.created && space !== 'sistemas') db.setAgentSpace(choice.created.name, space); // el agente nuevo es de este modo
      const task = db.createTask({ ...value, chain: chain.value, space });
      db.audit('task.create', task.id, `${task.agent} ${task.project ?? ''}`);
      if (choice) {
        if (choice.created) db.audit('agent.create', task.id, `${choice.created.name}: ${choice.created.description}`);
        db.addEvent(task.id, 'info', `Agente elegido automáticamente: ${choice.agent}${choice.created ? ' (agente nuevo creado)' : ''} — ${choice.reason}`);
      }
      emit(task.id);
      if (choice?.created) { // aviso en vivo: la web lo muestra como notificación (en todas las pestañas abiertas)
        logger.info(`Agente nuevo creado: ${choice.created.name} (para la misión #${task.id})`);
        broadcast({ type: 'agent-created', agent: choice.created, task: { id: task.id, title: task.title }, reason: choice.reason });
      }
      for (const n of vaulted) runner.log(task.id, 'info', `🔑 Guardé ${n} en tus secretos: el agente solo ve ${placeholder(n)} y la oficina pone el valor al ejecutar.`);
      const out = vaulted.length ? { ...task, vaulted } : task;
      return send(res, 201, choice ? { ...out, auto: choice } : out);
    }
    // Quién haría la misión (vista previa del formulario): solo palabras clave, sin consultar a Claude.
    if (method === 'POST' && url.pathname === '/api/dispatch/preview') {
      const body = await readJson(req).catch(() => ({}));
      const title = String(body.title ?? '').slice(0, 200); const description = String(body.description ?? '').slice(0, 4000);
      if (!(title + description).trim()) return send(res, 200, { agent: null, sure: false });
      const sug = modeAgent(body.mode, listAgents());
      if (sug) return send(res, 200, { agent: sug, description: listAgents().find((a) => a.name === sug)?.description ?? '', sure: true, byMode: true });
      return send(res, 200, dispatcher.preview?.({ title, description, mode: levelOf(body.mode ?? 'read'), space: db.spaces().active }) ?? { agent: null, sure: false });
    }
    // --- infraestructura: el agente pide ejecutar un comando; lo fuerte espera tu aprobación ---
    if (url.pathname === '/api/infra/exec' && method === 'POST') {
      const body = await readJson(req);
      const task = db.getTask(Number(body.task_id));
      const token = runner.infraToken(task?.id);
      const a = Buffer.from(String(body.token ?? '')); const b = Buffer.from(token ?? '');
      if (!task || !token || a.length !== b.length || !timingSafeEqual(a, b)) return send(res, 403, { error: 'No autorizado: solo una misión en modo infraestructura en curso puede usar esta herramienta' });
      if (task.status !== 'running' || task.mode !== 'infra' || !isServerRef(task.project)) return send(res, 403, { error: 'La misión no está en curso en modo infraestructura sobre un servidor' });
      const targets = findServers(task.project, db.servers());
      if (!targets) return send(res, 404, { error: 'El servidor de destino ya no está registrado' });
      // con varios servidores cada comando dice en cuál corre: nunca se adivina
      const wanted = String(body.server ?? '').trim().toLowerCase();
      const server = wanted ? targets.find((s) => s.name.toLowerCase() === wanted) : targets.length === 1 ? targets[0] : null;
      if (!server) return send(res, 400, { error: `Indica en qué servidor va el comando (--servidor "NOMBRE"). Los de esta misión: ${targets.map((s) => s.name).join(', ')}` });
      const command = String(body.command ?? '').trim();
      // Salida: 'agent' (la ve el modelo), 'user' (solo tú, en el registro) o 'secret' (se guarda en la bóveda sin que nadie la vea)
      const output = body.output === 'user' || body.output === 'secret' ? body.output : 'agent';
      const secretName = output === 'secret' ? String(body.secret_name ?? '') : null;
      if (output === 'secret') {
        if (!SECRET_NAME_RE.test(secretName)) return send(res, 400, { error: 'Nombre de secreto inválido: MAYÚSCULAS, números y _ (p. ej. DB_PASSWORD)' });
        if (vault.get(secretName) != null) return send(res, 409, { error: `Ya existe el secreto ${secretName}: usa otro nombre (los secretos del usuario no se reemplazan)` });
      }
      const exp = vault.expand(command);
      if (exp.missing.length) return send(res, 400, { error: `No hay ningún secreto guardado como ${exp.missing.join(', ')}. Pídele al usuario que lo guarde (Sistema → Ajustes → Secretos, o escribiendo NOMBRE=valor en su respuesta). Disponibles: ${vault.names().join(', ') || 'ninguno'}` });
      const direct = secretsDirect();
      let { tier, reason, critical } = classify(command.replace(PLACEHOLDER_RE, 'VALOR'), { ignoreSecrets: direct || output !== 'agent' }); // Directo: leer un .env es lectura normal
      if (exp.used.length && tier !== 'strong') { tier = 'strong'; reason = `usa ${exp.used.join(', ')} (la oficina pone el valor al ejecutar; el modelo no lo ve)`; } // usar un secreto siempre se revisa (podría enviarlo fuera)
      else if (exp.used.length) reason = `${reason} · usa ${exp.used.join(', ')}`;
      // Una rutina corre sola: en un servidor solo lee, aunque esté en «Permitir todo». Si tú le respondes en el chat, ya estás presente.
      if (task.schedule_id && tier !== 'read' && !db.events(task.id).some((e) => e.kind === 'user')) {
        runner.log(task.id, 'info', `✕ No se ejecutó en ${server.name} (una rutina solo lee): ${command.slice(0, 300)} — ${reason}`);
        return send(res, 200, { ok: false, denied: true, note: 'es una rutina y solo puede leer: no lo intentes de otra forma, déjalo anotado en tu informe' });
      }
      const wouldAsk = needsApproval(tier, server.env);
      const allowAll = !!task.allow_all || server.allow_all === true; // «Permitir todo» en la misión o en el servidor
      const ask = wouldAsk && !allowAll;
      const show = command.length > 300 ? `${command.slice(0, 300)}…` : command;
      if (ask) {
        const ap = db.createApproval({ task_id: task.id, server: server.name, command, tier, reason, critical });
        runner.log(task.id, 'info', `⏸ Espera tu permiso (#${ap.id}) en ${server.name}: ${show} — ${reason}`);
        db.audit('infra.ask', task.id, `${server.name}: ${show}`);
        broadcast({ type: 'approval', approval: ap });
        const deadline = Date.now() + APPROVAL_WAIT_MS;
        let cur = ap;
        while (cur.status === 'pending' && Date.now() < deadline) {
          await new Promise((r2) => setTimeout(r2, 500));
          cur = db.getApproval(ap.id);
          if (db.getTask(task.id)?.status !== 'running') { cur = db.decideApproval(ap.id, 'denied') ?? db.getApproval(ap.id); break; } // misión cancelada: no se ejecuta nada
        }
        if (cur.status === 'pending') { cur = db.decideApproval(ap.id, 'expired') ?? db.getApproval(ap.id); }
        broadcast({ type: 'approval', approval: cur });
        if (cur.status !== 'approved') {
          runner.log(task.id, 'info', `✕ No se ejecutó (#${ap.id}): ${cur.status === 'denied' ? 'lo rechazaste' : 'nadie lo aprobó a tiempo'}`);
          return send(res, 200, { ok: false, denied: true, note: cur.status === 'expired' ? 'sin respuesta a tiempo' : '' });
        }
      }
      if (wouldAsk && allowAll) runner.log(task.id, 'info', `🔓 Permitido automáticamente (${task.allow_all ? 'permitir todo en la misión' : 'permitir todo en el servidor'}): ${reason}`);
      const where = output === 'user' ? ' (salida solo para ti)' : output === 'secret' ? ` (salida → secreto ${secretName})` : '';
      runner.log(task.id, 'tool', `ssh ${server.name} $ ${show}${where}`);
      db.audit('infra.exec', task.id, `${server.name}: ${show}${where}`);
      // Con secretos, el comando real viaja por stdin a la shell remota: no aparece en la línea de comandos de ningún lado.
      const r = await sshRun(exp.used.length ? { server, command: 'exec "${SHELL:-/bin/sh}" -s', stdin: `${exp.script}\n` } : { server, command });
      const masked = direct ? r : { ...r, stdout: vault.mask(r.stdout), stderr: vault.mask(r.stderr) };
      runner.log(task.id, 'info', `↳ código ${r.code}${r.timedOut ? ' (tiempo agotado)' : ''}${masked.stderr && output === 'agent' ? ` · ${masked.stderr.slice(0, 200)}` : ''}`);
      if (output === 'agent') return send(res, 200, { ok: r.code === 0, ...masked });
      const errNote = r.code !== 0 && masked.stderr ? ` Error: ${masked.stderr.slice(0, 300)}` : '';
      if (output === 'user') {
        const raw = [r.stdout, r.stderr].filter(Boolean).join('\n').trimEnd();
        runner.log(task.id, 'private', raw || '(sin salida)');
        db.audit('infra.private', task.id, `${server.name}: salida mostrada solo al usuario`);
        const lines = raw ? raw.split('\n').length : 0;
        return send(res, 200, { ok: r.code === 0, code: r.code, timedOut: r.timedOut, stdout: '', stderr: '', note: `La salida (${lines} línea${lines === 1 ? '' : 's'}) se mostró solo al usuario en el registro de la misión; tú no la recibes. Si necesitas usar ese valor en otro comando, vuelve a leerlo con --guardar-secreto.${errNote}` });
      }
      const value = (r.stdout ?? '').replace(/\r?\n$/, '');
      const bad = r.code !== 0 ? 'el comando falló' : validateSecret(secretName, value);
      if (bad) return send(res, 200, { ok: false, code: r.code || 1, stdout: '', stderr: '', note: `No se guardó el secreto: ${bad}.${errNote}` });
      vault.set(secretName, value);
      db.scrubSecret(value, placeholder(secretName));
      db.audit('vault.set', task.id, `${secretName} (leído de ${server.name})`); // nunca el valor
      runner.log(task.id, 'info', `🔑 Guardé ${secretName} en tus secretos (${value.length} caracteres). El agente solo ve ${placeholder(secretName)}.`);
      broadcast({ type: 'vault' });
      return send(res, 200, { ok: true, code: 0, stdout: '', stderr: '', note: `Guardado como ${placeholder(secretName)} (${value.length} caracteres). Úsalo así en tus comandos; nunca verás el valor.` });
    }
    // Duplicar el chat: copia la conversación y sus adjuntos; la original queda como está.
    if ((r = m(/^\/api\/tasks\/(\d+)\/fork$/)) && method === 'POST') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      if (task.kind === 'objective') return send(res, 400, { error: 'Una misión en equipo no se puede duplicar' });
      if (['queued', 'running'].includes(task.status)) return send(res, 409, { error: 'Espera a que termine de responder para duplicarlo' });
      const copy = db.forkTask(task.id);
      for (const att of db.attachments(task.id)) {
        const added = db.addAttachment(copy.id, att.name, att.mime, att.size);
        try {
          await mkdir(dirFor(config.attachmentsDir, copy.id), { recursive: true });
          await copyFile(fileFor(config.attachmentsDir, att), fileFor(config.attachmentsDir, added));
        } catch { db.deleteAttachment(added.id); }
      }
      db.audit('task.fork', copy.id, `copia de #${task.id}`);
      emit(copy.id);
      return send(res, 201, copy);
    }
    // «Permitir todo» en esta misión: deja de preguntar (y aprueba lo que estaba esperando). Se apaga solo cuando termina la misión.
    if ((r = m(/^\/api\/tasks\/(\d+)\/allow-all$/)) && method === 'POST') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      if (task.mode !== 'infra' || !isServerRef(task.project)) return send(res, 400, { error: 'Solo aplica a misiones de infraestructura sobre un servidor' });
      const { enabled } = await readJson(req);
      const on = enabled !== false;
      db.updateTask(task.id, { allow_all: on ? 1 : 0 });
      db.audit(on ? 'infra.allowall.on' : 'infra.allowall.off', task.id, task.project);
      runner.log(task.id, 'info', on ? '🔓 Permitir todo: el agente ya no te pregunta en esta misión' : '🔒 Vuelve a preguntar lo fuerte');
      if (on) for (const ap of db.pendingApprovals().filter((a) => a.task_id === task.id)) broadcast({ type: 'approval', approval: db.decideApproval(ap.id, 'approved') });
      emit(task.id);
      return send(res, 200, db.getTask(task.id));
    }
    if (url.pathname === '/api/approvals' && method === 'GET') return send(res, 200, db.pendingApprovals());
    if ((r = m(/^\/api\/approvals\/(\d+)\/(approve|deny)$/)) && method === 'POST') {
      const ap = db.getApproval(Number(r[1]));
      if (!ap) return send(res, 404, { error: 'No existe' });
      if (ap.status !== 'pending') return send(res, 409, { error: 'Ya estaba decidido' });
      const done = db.decideApproval(ap.id, r[2] === 'approve' ? 'approved' : 'denied');
      db.audit(r[2] === 'approve' ? 'infra.approve' : 'infra.deny', ap.task_id, `${ap.server}: ${ap.command.slice(0, 200)}`);
      broadcast({ type: 'approval', approval: done });
      return send(res, 200, done);
    }
    // --- bóveda de secretos: la web ve los nombres; el valor solo cuando tú pulsas «Ver» ---
    if (url.pathname === '/api/vault' && method === 'GET') return send(res, 200, vault.names().map((name) => ({ name, placeholder: placeholder(name), length: vault.get(name).length })));
    if ((r = m(/^\/api\/vault\/([A-Z][A-Z0-9_]{1,47})(\/value)?$/))) {
      const name = r[1];
      if (r[2] && method === 'GET') {
        const value = vault.get(name);
        if (value == null) return send(res, 404, { error: 'No existe ese secreto' });
        db.audit('vault.view', null, name);
        return send(res, 200, { name, value });
      }
      if (!r[2] && method === 'PUT') {
        const { value } = await readJson(req).catch(() => ({}));
        const err = validateSecret(name, value);
        if (err) return send(res, 400, { error: err });
        vault.set(name, value);
        const cleaned = db.scrubSecret(value, placeholder(name)); // si ya estaba escrito en algún registro, se borra
        db.audit('vault.set', null, name); // nunca el valor
        broadcast({ type: 'vault' });
        return send(res, 200, { name, placeholder: placeholder(name), cleaned });
      }
      if (!r[2] && method === 'DELETE') {
        if (vault.get(name) == null) return send(res, 404, { error: 'No existe ese secreto' });
        vault.remove(name);
        db.audit('vault.remove', null, name);
        broadcast({ type: 'vault' });
        return send(res, 200, { ok: true });
      }
    }
    if (url.pathname === '/api/servers' && method === 'GET') return send(res, 200, publicServers());
    // «Probar conexión»: entra igual que una misión y corre un comando fijo de solo lectura
    if ((r = m(/^\/api\/servers\/([^/]+)\/test$/)) && method === 'POST') {
      const server = db.servers().find((s) => s.name === decodeURIComponent(r[1]));
      if (!server) return send(res, 404, { error: 'Servidor desconocido' });
      const started = Date.now();
      let out;
      const probe = async (command) => { try { return await sshRun({ server, command }); } catch (e) { return { code: -1, stdout: '', stderr: e.message }; } };
      out = await probe('echo oficina-ok; hostname; uptime');
      // FortiOS no entiende comandos de Linux («Unknown action 0»): se repite con su propio comando de estado
      const forti = /Unknown action/.test(`${out.stdout}\n${out.stderr}`);
      if (forti) out = await probe('get system status');
      const ok = forti ? /Version:\s*Forti/.test(out.stdout) : out.code === 0 && /oficina-ok/.test(out.stdout);
      const detail = ok ? (forti ? out.stdout.match(/^(Version|Hostname):.*/gm).join(' · ') : out.stdout.replace('oficina-ok', '').trim()) : (out.timedOut? 'Se agotó el tiempo de espera' : (out.stderr || out.stdout || `código ${out.code}`).trim());
      db.audit('servers.test', null, `${server.name}: ${ok ? 'conecta' : 'falla'}`);
      return send(res, 200, { ok, ms: Date.now() - started, detail: vault.mask(detail).slice(0, 400) });
    }
    if ((r = m(/^\/api\/servers\/([^/]+)\/password$/)) && method === 'PUT') {
      const name = decodeURIComponent(r[1]);
      if (!db.servers().some((s) => s.name === name)) return send(res, 404, { error: 'Servidor desconocido' });
      const { password } = await readJson(req);
      if (password === '' || password === null) {
        setEnvVar(envFile, passVar(name), null); delete process.env[passVar(name)];
        db.audit('servers.password.remove', null, name);
        return send(res, 200, { has_password: false });
      }
      if (typeof password !== 'string' || password.length > 200 || /[\u0000-\u001f]/.test(password)) return send(res, 400, { error: 'Contraseña inválida (máx. 200 caracteres, sin saltos de línea)' });
      const value = encodePass(password);
      setEnvVar(envFile, passVar(name), value); process.env[passVar(name)] = value;
      db.audit('servers.password.set', null, name); // nunca se registra la contraseña
      return send(res, 200, { has_password: true });
    }
    if (url.pathname === '/api/servers' && method === 'PUT') {
      const { servers } = await readJson(req);
      const { error, value } = parseServers(servers);
      if (error) return send(res, 400, { error });
      const used = new Set(db.listTasks().filter((t) => ['queued', 'running'].includes(t.status) && isServerRef(t.project)).map((t) => t.project));
      const busy = new Set([...used].flatMap(serverNames));
      const gone = db.servers().find((s) => busy.has(s.name) && !value.some((v) => v.name === s.name));
      if (gone) return send(res, 409, { error: `«${gone.name}» tiene una misión en curso: espera a que termine` });
      const routine = db.schedules().find((s) => isServerRef(s.project) && serverNames(s.project).some((n) => !value.some((v) => v.name === n)));
      if (routine) return send(res, 409, { error: `La rutina «${routine.name}» usa ese servidor: bórrala antes de quitarlo` });
      const before = db.servers();
      // la huella fijada se conserva mientras no cambie el host o el puerto
      const merged = value.map((v) => { const o = before.find((b) => b.name === v.name); return o?.hostkey && o.host === v.host && o.port === v.port ? { ...v, hostkey: o.hostkey } : v; });
      for (const b of before) if (!merged.some((v) => v.name === b.name)) { setEnvVar(envFile, passVar(b.name), null); delete process.env[passVar(b.name)]; } // quitar el servidor borra su contraseña
      db.setServers(merged);
      db.audit('servers.update', null, `${value.length} servidores`);
      broadcast({ type: 'providers' });
      return send(res, 200, publicServers());
    }
    // ---------- orquestación: individual / sincronizada (líder del mapa) / personalizada (super agentes) ----------
    const orchState = (skin) => ({
      mode: db.orchestration(), modes: ORCH_MODES, leaders: leaderList(), leader: leaderFor(skin),
      supers: listSuperAgents(config.agentsDir), agents: agentsWithSpaces(),
    });
    /** Super agentes del modo de oficina activo: solo ellos pueden formar equipo ahí. */
    const activeSupers = () => { const created = db.agentSpaces(); const { active } = db.spaces(); return listSuperAgents(config.agentsDir).filter((s) => agentSpaces(s.name, created).includes(active)); };
    if (method === 'GET' && url.pathname === '/api/orchestration') return send(res, 200, orchState(url.searchParams.get('skin')));
    if (method === 'PUT' && url.pathname === '/api/orchestration') {
      const body = await readJson(req);
      if (!isOrchMode(body.mode)) return send(res, 400, { error: 'Modo de orquestación inválido' });
      if (body.mode === 'custom' && !activeSupers().length) return send(res, 409, { error: 'Crea primero al menos un super agente para usar el modo personalizado' });
      db.setOrchestration(body.mode);
      db.audit('orchestration.mode', null, body.mode);
      return send(res, 200, orchState(body.skin));
    }
    if (method === 'POST' && url.pathname === '/api/orchestration/supers') {
      const body = await readJson(req);
      const out = await saveSuperAgent(config.agentsDir, body);
      if (out.error) return send(res, out.status, { error: out.error });
      const { active } = db.spaces(); const from = body.sources.map((n) => agentSpaces(n, db.agentSpaces()));
      db.setAgentSpace(out.name, from.some((s) => s.includes(active)) ? active : from[0][0]); // trabaja en el modo donde lo creas, salvo que todas sus personalidades sean del otro
      db.audit('super.create', null, out.name);
      broadcast({ type: 'agents-changed' });
      return send(res, 201, orchState());
    }
    if ((r = m(/^\/api\/orchestration\/supers\/([a-z0-9][a-z0-9_-]{1,63})$/))) {
      if (method === 'PUT') {
        const out = await saveSuperAgent(config.agentsDir, { ...(await readJson(req)), name: r[1] }, { update: true });
        if (out.error) return send(res, out.status, { error: out.error });
        db.audit('super.update', null, out.name);
        broadcast({ type: 'agents-changed' });
        return send(res, 200, orchState());
      }
      if (method === 'DELETE') {
        const out = await deleteSuperAgent(config.agentsDir, r[1]);
        if (out.error) return send(res, out.status, { error: out.error });
        if (db.orchestration() === 'custom' && !listSuperAgents(config.agentsDir).length) db.setOrchestration('individual'); // sin super agentes no hay modo personalizado
        db.audit('super.delete', null, r[1]);
        broadcast({ type: 'agents-changed' });
        return send(res, 200, orchState());
      }
    }
    if (method === 'POST' && url.pathname === '/api/objectives') {
      const body = await readJson(req);
      const vaulted = [];
      for (const k of ['title', 'description']) if (typeof body[k] === 'string') { const g = guardSecrets(body[k]); body[k] = g.text; vaulted.push(...g.names); } // igual que en una misión: el agente nunca ve la clave
      if (body.title === undefined && typeof body.description === 'string') body.title = titleFrom(body.description); // un solo texto: el título sale de él
      if (typeof body.title !== 'string' || !body.title.trim()) return send(res, 400, { error: 'Cuéntame qué quieres lograr' });
      const saved = db.orchestration();
      const mode = body.orch ?? (saved === 'custom' && !activeSupers().length ? 'individual' : saved); // cómo se organiza el equipo: lo que elijas o, si no dices nada, lo último que usaste
      if (!isOrchMode(mode)) return send(res, 400, { error: 'Forma de organizar el equipo inválida' });
      if (mode === 'custom' && !activeSupers().length) return send(res, 409, { error: 'Aún no tienes super agentes en este modo de la oficina: crea uno en Sistema → Super agentes o elige otra forma de organizar el equipo' });
      const project = body.project || null;
      if (isServerRef(project) && !findServers(project, db.servers())) return send(res, 400, { error: 'Servidor desconocido (agrégalo en Sistema → Ajustes)' });
      if (project && !isServerRef(project) && !resolveProject(project)) return send(res, 400, { error: 'Proyecto fuera de htdocs o inexistente' });
      // Opciones avanzadas: el motor y el modelo son para los pasos (el plan lo hace Claude); los revisores ven el trabajo de todos al final.
      const engine = body.engine || 'auto'; const model = body.model || null;
      if (!engineSet().has(engine)) return send(res, 400, { error: 'Motor inválido (¿falta la clave del proveedor o está desactivado?)' });
      if (model != null && !MODEL_RE.test(model)) return send(res, 400, { error: 'Modelo inválido' });
      const chain = parseChain(body.review, null);
      if (chain.error) return send(res, 400, { error: chain.error });
      const task = db.createTask({ title: body.title.trim().slice(0, 200), description: body.description ?? '', project, chain: chain.value, agent: 'coordinador', engine: 'claude', mode: 'read', kind: 'objective', orch: orchTag(mode, body.skin) });
      db.updateTask(task.id, { step_opts: JSON.stringify({ engine, model }), ...(body.autorun === true ? { autorun: 1 } : {}) });
      if (body.orch && mode !== saved) db.setOrchestration(mode); // se recuerda para la próxima
      db.audit('objective.create', task.id, task.title);
      emit(task.id);
      for (const n of vaulted) runner.log(task.id, 'info', `🔑 Guardé ${n} en tus secretos: el agente solo ve ${placeholder(n)} y la oficina pone el valor al ejecutar.`);
      return send(res, 201, vaulted.length ? { ...task, vaulted } : task);
    }
    if ((r = m(/^\/api\/tasks\/(\d+)$/))) {
      const id = Number(r[1]);
      const task = db.getTask(id);
      if (!task) return send(res, 404, { error: 'No existe' });
      if (method === 'DELETE') {
        // Primero a la papelera (con su chat, adjuntos y cambios sin aplicar); de la papelera, o con ?permanent=1, se borra del todo.
        if (task.deleted_at || url.searchParams.get('permanent') === '1') {
          await purgeTask(id);
          db.audit('task.delete', id, task.title);
          broadcast({ type: 'trash' });
          return send(res, 200, { ok: true, purged: true });
        }
        const kids = db.children(id);
        for (const x of [id, ...kids.map((c) => c.id)]) runner.cancel(x);
        db.trashTask(id, [id, ...kids.map((c) => c.id)]);
        for (const c of kids) broadcast({ type: 'deleted', id: c.id });
        db.audit('task.trash', id, task.title);
        broadcast({ type: 'deleted', id });
        broadcast({ type: 'trash' });
        return send(res, 200, { ok: true, trashed: true, days: TRASH_DAYS });
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        // Una vez enviada, las instrucciones iniciales quedan fijas (las correcciones van en el chat); las opciones sí se pueden cambiar.
        // El título es solo una etiqueta y se puede cambiar siempre; si era lo único que había, pasa a ser las instrucciones para no perderlas.
        const renamed = typeof body.title === 'string' && !('description' in body);
        if (renamed) body.title = body.title.trim().slice(0, 200);
        if (task.started_at && 'description' in body) return send(res, 400, { error: 'Las instrucciones iniciales no se cambian una vez enviada la misión: escribe la corrección en el chat de la misión.' });
        const opts = ['project', 'agent', 'engine', 'mode', 'model', 'review'].filter((k) => k in body);
        if (opts.length && ['queued', 'running'].includes(task.status)) return send(res, 409, { error: 'La misión está en curso: cancélala o espera a que termine para cambiar sus opciones.' });
        if ('project' in body && body.project !== task.project && task.change_state === 'pending') return send(res, 409, { error: 'Tiene cambios sin aplicar en su proyecto: aplícalos o descártalos antes de cambiar de proyecto.' });
        const { error, value } = validate({ ...body, project: 'project' in body ? body.project : task.project, mode: body.mode ?? task.mode }, { partial: true });
        if (error) return send(res, 400, { error });
        const patch = {};
        for (const k of ['title', 'description', 'project', 'agent', 'engine', 'mode', 'model']) if (k in body) patch[k] = value[k];
        if (renamed && !task.description?.trim()) patch.description = task.title;
        if (renamed && patch.title !== task.title) db.audit('task.rename', id, patch.title);
        if ('mode' in body) patch.recipe = value.recipe;
        const author = value.agent ?? task.agent;
        if ('review' in body || task.chain.includes(author)) { // revisores: nunca el propio autor
          const chain = parseChain('review' in body ? body.review : task.chain.filter((a) => a !== author), author);
          if (chain.error) return send(res, 400, { error: chain.error });
          if (JSON.stringify(chain.value) !== JSON.stringify(task.chain)) Object.assign(patch, { chain: chain.value, chain_fired: 0 }); // se lanzan tras la próxima ejecución
        }
        if (opts.length) {
          const what = opts.map((k) => (k === 'review' ? `revisión: ${(patch.chain ?? task.chain).join(', ') || 'ninguna'}` : `${k}: ${k === 'mode' ? modeLabel(body.mode) : (patch[k] ?? '—')}`)).join(' · ');
          runner.log(id, 'info', `⚙ Opciones cambiadas (valen desde la próxima ejecución o respuesta): ${what}`);
          db.audit('task.options', id, what);
        }
        if (body.status !== undefined) {
          if (!MANUAL_STATUSES.has(body.status) || ['queued', 'running'].includes(task.status)) return send(res, 400, { error: 'Cambio de estado no permitido' });
          patch.status = body.status;
        }
        const updated = db.updateTask(id, patch);
        if (patch.status) db.audit('task.move', id, patch.status);
        emit(id);
        runner.kick();
        return send(res, 200, updated);
      }
    }
    // --- carpeta de la misión en Documentos ---
    if (method === 'POST' && (r = m(/^\/api\/tasks\/(\d+)\/open-folder$/))) {
      const task = db.getTask(Number(r[1]));
      if (!task?.workdir || !existsSync(task.workdir) || !insideBase(task.workdir, docsRoot)) return send(res, 404, { error: 'Esta misión no tiene una carpeta en Documentos' });
      try { openFolder(task.workdir); } catch (e) { return send(res, 500, { error: `No se pudo abrir la carpeta: ${e.message}` }); }
      return send(res, 200, { ok: true, path: task.workdir });
    }
    // --- adjuntos ---
    if ((r = m(/^\/api\/tasks\/(\d+)\/attachments$/))) {
      const id = Number(r[1]);
      const task = db.getTask(id);
      if (!task) return send(res, 404, { error: 'No existe' });
      if (method === 'GET') return send(res, 200, db.attachments(id));
      if (method === 'POST') {
        const have = db.attachments(id);
        if (have.length >= MAX_FILES_PER_TASK) return send(res, 409, { error: `Máximo ${MAX_FILES_PER_TASK} adjuntos por misión` });
        if (Number(req.headers['content-length']) > MAX_FILE_BYTES) { res.setHeader('Connection', 'close'); return send(res, 413, { error: `El archivo supera ${MAX_FILE_BYTES / 1024 / 1024} MB` }); }
        let buf;
        try { buf = await readRaw(req, MAX_FILE_BYTES); } catch (e) { return send(res, 413, { error: e.message }); }
        const chk = checkUpload(url.searchParams.get('name'), buf);
        if (chk.error) return send(res, 400, { error: chk.error });
        if (have.reduce((n, a) => n + a.size, 0) + buf.length > MAX_TOTAL_BYTES) return send(res, 409, { error: `Los adjuntos de una misión no pueden pasar de ${MAX_TOTAL_BYTES / 1024 / 1024} MB` });
        const att = db.addAttachment(id, chk.name, chk.mime, buf.length);
        try { await saveFile(attachmentsDir, att, buf); } catch (e) { db.deleteAttachment(att.id); return send(res, 500, { error: 'No se pudo guardar el archivo' }); }
        db.audit('attachment.add', id, `${chk.name} (${buf.length} bytes)`);
        return send(res, 201, att);
      }
    }
    if ((r = m(/^\/api\/attachments\/(\d+)$/))) {
      const att = db.getAttachment(Number(r[1]));
      if (!att) return send(res, 404, { error: 'No existe' });
      if (method === 'DELETE') {
        db.deleteAttachment(att.id);
        await removeFile(attachmentsDir, att).catch(() => {});
        db.audit('attachment.delete', att.task_id, att.name);
        return send(res, 200, { ok: true });
      }
      if (method === 'GET') {
        let data;
        try { data = await readStored(attachmentsDir, att); } catch { return send(res, 404, { error: 'El archivo ya no está en disco' }); }
        const inline = isImage(extOf(att.name)); // el resto se descarga: nunca se interpreta como página
        res.writeHead(200, {
          'Content-Type': inline ? att.mime : 'application/octet-stream',
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(att.name)}`,
          'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store', 'Content-Length': data.length,
        });
        return res.end(data);
      }
    }
    if ((r = m(/^\/api\/tasks\/(\d+)\/(run|cancel|events|launch|reply|changes|apply|discard)$/))) {
      const id = Number(r[1]);
      const task = db.getTask(id);
      if (!task) return send(res, 404, { error: 'No existe' });
      if (r[2] === 'events' && method === 'GET') return send(res, 200, db.events(id));
      if (r[2] === 'run' && method === 'POST') {
        const body = await readJson(req);
        if (needsConfirm(task) && body.confirm !== true) return send(res, 409, { error: 'Esta tarea puede editar archivos: requiere confirmación', needsConfirm: true });
        try { runner.enqueue(id); } catch (e) { return send(res, 409, { error: e.message }); }
        return send(res, 202, db.getTask(id));
      }
      if (r[2] === 'changes' && method === 'GET') {
        try { return send(res, 200, await runner.changes(id)); } catch (e) { return send(res, 409, { error: e.message }); }
      }
      if ((r[2] === 'apply' || r[2] === 'discard') && method === 'POST') {
        const body = await readJson(req);
        if (body.confirm !== true) {
          return send(res, 409, { error: r[2] === 'apply' ? 'Aplicar modifica tu proyecto real: requiere confirmación' : 'Descartar elimina los cambios de la misión: requiere confirmación', needsConfirm: true });
        }
        try {
          const out = r[2] === 'apply' ? await runner.applyChanges(id) : await runner.discardChanges(id);
          if (out.ok === false) return send(res, 409, { error: out.message, reason: out.reason });
          return send(res, 200, db.getTask(id));
        } catch (e) { return send(res, 409, { error: e.message }); }
      }
      if (r[2] === 'reply' && method === 'POST') {
        const body = await readJson(req);
        let text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(res, 400, { error: 'Escribe una respuesta' });
        if (text.length > 4000) return send(res, 400, { error: 'La respuesta es demasiado larga (máx. 4000 caracteres)' });
        if (needsConfirm(task) && body.confirm !== true) return send(res, 409, { error: 'Esta misión puede editar archivos: requiere confirmación', needsConfirm: true });
        const vaulted = guardSecrets(text, id);
        text = vaulted.text;
        try { runner.reply(id, text); } catch (e) { return send(res, 409, { error: e.message }); }
        return send(res, 202, { ...db.getTask(id), vaulted: vaulted.names });
      }
      if (r[2] === 'cancel' && method === 'POST') { runner.cancel(id); return send(res, 200, db.getTask(id)); }
      if (r[2] === 'launch' && method === 'POST') {
        if (task.kind !== 'objective') return send(res, 400, { error: 'Solo las misiones en equipo tienen plan' });
        const body = await readJson(req);
        const steps = db.children(id).filter((c) => ['backlog', 'failed'].includes(c.status));
        if (!steps.length) return send(res, 409, { error: 'No hay pasos pendientes' });
        if (steps.some(needsConfirm) && body.confirm !== true) return send(res, 409, { error: 'El plan incluye pasos que editan archivos o entran a un servidor: requiere confirmación', needsConfirm: true });
        const errors = [];
        for (const s of steps) { try { runner.enqueue(s.id); } catch (e) { errors.push(`#${s.id}: ${e.message}`); } }
        db.audit('plan.launch', id, `${steps.length} pasos`);
        return send(res, errors.length ? 207 : 202, { launched: steps.length - errors.length, errors });
      }
    }

    // --- reuniones (micrófono → texto con quién habla) ---
    if (url.pathname.startsWith('/api/meetings')) {
      try {
        if (url.pathname === '/api/meetings' && method === 'GET') return send(res, 200, { meetings: meetings.list(), models: voiceModels.status(), engines: noteEngines(), kinds: KINDS.map(({ id, label, extra }) => ({ id, label, extra })) });
        if (url.pathname === '/api/meetings' && method === 'POST') {
          const { title } = await readJson(req);
          meetings.warm();
          return send(res, 201, meetings.create(title));
        }
        if (url.pathname === '/api/meetings/search' && method === 'GET') return send(res, 200, meetings.search(url.searchParams.get('q')));
        if (url.pathname === '/api/meetings/chat') {
          const scope = url.searchParams.get('scope') ?? '';
          if (method === 'GET') return send(res, 200, meetings.chat(scope));
          if (method === 'DELETE') return send(res, 200, meetings.clearChat(scope));
          if (method === 'POST') { const b = await readJson(req); return send(res, 202, meetings.ask(scope, b.question, b.engine)); }
        }
        if (url.pathname === '/api/meetings/models' && method === 'POST') { voiceModels.download(); return send(res, 202, voiceModels.status()); }
        if ((r = m(/^\/api\/meetings\/(\d+)\/lines\/(\d+)$/)) && method === 'PATCH') return send(res, 200, meetings.updateLine(Number(r[1]), Number(r[2]), await readJson(req)));
        if ((r = m(/^\/api\/meetings\/(\d+)(?:\/(audio|stop|recount|notes|translations))?$/))) {
          const id = Number(r[1]);
          if (r[2] === 'audio' && method === 'POST' && url.searchParams.get('file') === '1') return send(res, 200, await meetings.feed(id, Number(url.searchParams.get('offset') ?? NaN), await readRaw(req, MAX_AUDIO_BYTES)));
          if (r[2] === 'audio' && method === 'POST') return send(res, 200, meetings.audio(id, Number(url.searchParams.get('offset') ?? NaN), await readRaw(req, MAX_AUDIO_BYTES), url.searchParams.get('src') ?? ''));
          if (r[2] === 'audio' && method === 'GET') return meetings.serveAudio(req, res, id);
          if (r[2] === 'audio' && method === 'DELETE') return send(res, 200, meetings.removeAudio(id));
          if (r[2] === 'notes' && method === 'POST') { const b = await readJson(req); return send(res, 202, meetings.summarize(id, b.engine, { type: b.type, focus: b.focus })); }
          if (r[2] === 'translations' && method === 'POST') return send(res, 200, meetings.translated(id, (await readJson(req)).items));
          if (r[2] === 'stop' && method === 'POST') return send(res, 200, await meetings.stop(id, (await readJson(req)).speakers ?? null));
          if (r[2] === 'recount' && method === 'POST') return send(res, 200, meetings.recount(id, (await readJson(req)).speakers ?? null));
          if (!r[2] && method === 'GET') return send(res, 200, meetings.get(id));
          if (!r[2] && method === 'PATCH') return send(res, 200, meetings.update(id, await readJson(req)));
          if (!r[2] && method === 'DELETE') { meetings.remove(id); return send(res, 200, { ok: true }); }
        }
      } catch (e) { return send(res, e.status ?? 400, { error: e.message }); }
    }

    // --- carpetas tuyas (además de las de htdocs) ---
    if (url.pathname === '/api/folders' && method === 'POST') {
      const { path, base, error } = checkFolder((await readJson(req)).path);
      if (error) return send(res, 400, { error });
      const list = db.folders();
      let folder = list.find((f) => f.path.toLowerCase() === path.toLowerCase());
      if (!folder) {
        let name = `~${base}`;
        for (let i = 2; list.some((f) => f.name.toLowerCase() === name.toLowerCase()); i++) name = `~${base} (${i})`;
        folder = { name, path };
        db.setFolders([...list, folder]);
        db.audit('folders.add', null, path);
      }
      return send(res, 201, { ...folder, mine: true });
    }
    if ((r = m(/^\/api\/folders\/([^/]+)$/)) && method === 'DELETE') {
      const name = decodeURIComponent(r[1]);
      if (!db.folders().some((f) => f.name === name)) return send(res, 404, { error: 'No existe' });
      if (db.listTasks().some((t) => t.project === name && (['queued', 'running'].includes(t.status) || t.change_state === 'pending'))) return send(res, 409, { error: 'Hay una misión en curso o con cambios sin aplicar en esa carpeta' });
      if (db.schedules().some((s) => s.project === name)) return send(res, 409, { error: 'Una rutina usa esa carpeta: bórrala antes' });
      db.setFolders(db.folders().filter((f) => f.name !== name));
      db.audit('folders.remove', null, name);
      return send(res, 200, { ok: true });
    }

    // --- rutinas ---
    // Misión → rutina: lo mismo que hacía, ahora cada cierto tiempo. Sin estrenar va a la papelera; si ya trabajó, se queda con su resultado.
    if ((r = m(/^\/api\/tasks\/(\d+)\/to-routine$/)) && method === 'POST') {
      const task = db.getTask(Number(r[1]));
      if (!task) return send(res, 404, { error: 'No existe' });
      if (task.kind === 'objective') return send(res, 400, { error: 'Una misión en equipo no se puede convertir en rutina' });
      if (task.parent_id || task.review_of || task.consult_of) return send(res, 400, { error: 'Los pasos, revisiones y consultas no se pueden convertir en rutina' });
      if (['queued', 'running'].includes(task.status)) return send(res, 409, { error: 'Espera a que termine para convertirla en rutina' });
      if (task.schedule_id && db.getSchedule(task.schedule_id)) return send(res, 409, { error: 'Esta misión ya es de una rutina' });
      const body = await readJson(req);
      const original = task.description.trim() || task.title; // sin descripción, el título es la instrucción
      const description = 'description' in body ? guardSecrets(String(body.description)).text.trim() : original;
      if (!description) return send(res, 400, { error: 'Cuéntame qué quieres que haga' });
      const title = description === original ? task.title : titleFrom(description);
      const { error, value } = scheduleFrom({ name: String(body.name ?? '').trim() || title, title, description, spec: body.spec, project: 'project' in body ? body.project : task.project, agent: body.agent ?? task.agent, engine: task.engine });
      if (error) return send(res, 400, { error });
      const s = db.createSchedule({ ...value, mode: task.recipe || task.mode, model: task.model, space: task.space, last_run: (now?.() ?? new Date()).toISOString() });
      db.audit('schedule.create', task.id, `${s.name} (era la misión #${task.id})`);
      const unused = task.status === 'backlog' && !task.started_at && !task.result && !db.events(task.id).some((e) => e.kind === 'user');
      if (unused) {
        db.trashTask(task.id);
        db.audit('task.trash', task.id, task.title);
        broadcast({ type: 'deleted', id: task.id });
        broadcast({ type: 'trash' });
      } else runner.log(task.id, 'info', `⏱ Convertida en la rutina «${s.name}»: esta misión se queda con su resultado.`);
      return send(res, 201, { ...s, trashed: unused });
    }
    // Rutina → misión: queda en el Hangar para lanzarla cuando quieras y deja de repetirse.
    if ((r = m(/^\/api\/schedules\/(\d+)\/to-mission$/)) && method === 'POST') {
      const s = db.getSchedule(Number(r[1]));
      if (!s) return send(res, 404, { error: 'No existe' });
      const base = { title: s.title, description: s.description, project: s.project, agent: s.agent, engine: s.engine, model: s.model };
      const srv = isServerRef(s.project);
      const keeps = s.mode && (levelOf(s.mode) === 'infra') === srv; // su modo de antes, si todavía encaja con el sitio
      let checked = validate({ ...base, mode: keeps ? s.mode : srv ? 'infra' : 'read' });
      if (checked.error && keeps) checked = validate({ ...base, mode: srv ? 'infra' : 'read' });
      if (checked.error) return send(res, 400, { error: checked.error }); // la rutina sigue intacta
      const task = db.createTask({ ...checked.value, space: s.space });
      db.deleteSchedule(s.id);
      db.audit('task.create', task.id, `era la rutina «${s.name}»`);
      db.audit('schedule.delete', task.id, `${s.name} (ahora es la misión #${task.id})`);
      db.addEvent(task.id, 'info', `🎯 Antes era la rutina «${s.name}»`);
      emit(task.id);
      return send(res, 201, task);
    }
    if (method === 'GET' && url.pathname === '/api/schedules') return send(res, 200, db.schedules());
    if (method === 'POST' && url.pathname === '/api/schedules') {
      let body = await readJson(req);
      let choice = null;
      if (!body.template && typeof body.description === 'string' && body.title === undefined) { // rutina propia: un solo texto; el nombre y el agente se ponen solos
        const text = guardSecrets(body.description).text.trim();
        if (!text) return send(res, 400, { error: 'Cuéntame qué quieres que haga' });
        body = { ...body, description: text, title: titleFrom(text) };
        body.name ??= body.title;
        if (!body.agent || body.agent === 'auto') {
          const probe = scheduleFrom({ ...body, agent: listAgents()[0]?.name });
          if (probe.error) return send(res, 400, { error: probe.error }); // valida antes de consultar a Claude
          const space = db.spaces().active;
          try { choice = await dispatcher.choose({ title: body.title, description: text, project: body.project || null, mode: isServerRef(body.project) ? 'infra' : 'read', space }); } catch (e) { return send(res, 409, { error: `No se pudo elegir agente: ${e.message}` }); }
          if (choice.created) { if (space !== 'sistemas') db.setAgentSpace(choice.created.name, space); db.audit('agent.create', null, `${choice.created.name}: ${choice.created.description}`); broadcast({ type: 'agents-changed' }); }
          body = { ...body, agent: choice.agent, ...(choice.title ? { title: choice.title, name: choice.title } : {}) };
        }
      }
      const { error, value } = scheduleFrom(body);
      if (error) return send(res, 400, { error });
      const s = db.createSchedule({ ...value, last_run: (now?.() ?? new Date()).toISOString() });
      db.audit('schedule.create', null, s.name);
      return send(res, 201, s);
    }
    if ((r = m(/^\/api\/schedules\/(\d+)(\/run)?$/))) {
      const id = Number(r[1]);
      const s = db.getSchedule(id);
      if (!s) return send(res, 404, { error: 'No existe' });
      if (r[2] && method === 'POST') return send(res, 202, scheduler.runSchedule(s));
      if (method === 'DELETE') { db.deleteSchedule(id); db.audit('schedule.delete', null, s.name); return send(res, 200, { ok: true }); }
      if (method === 'PATCH') {
        const body = await readJson(req);
        const patch = {};
        if ('enabled' in body) patch.enabled = !!body.enabled;
        if ('name' in body) patch.name = String(body.name);
        if (['name', 'description', 'project', 'agent'].some((k) => k in body)) { // editar la rutina: se valida como si fuera nueva
          const description = 'description' in body ? guardSecrets(String(body.description)).text.trim() : s.description;
          if ('description' in body && !description) return send(res, 400, { error: 'Cuéntame qué quieres que haga' });
          const changed = description !== s.description;
          const title = changed ? titleFrom(description) : s.title;
          let name = 'name' in body ? String(body.name).trim() : s.name;
          if (changed && name === s.title) name = title; // el nombre se había puesto solo: sigue al texto nuevo
          const { error, value } = scheduleFrom({ name, title, description, spec: body.spec ?? s.spec, project: 'project' in body ? body.project : s.project, agent: body.agent ?? s.agent, engine: s.engine });
          if (error) return send(res, 400, { error });
          Object.assign(patch, { name: value.name, title: value.title, description: value.description, project: value.project, agent: value.agent });
          if (!('spec' in body)) db.audit('schedule.update', null, value.name);
        }
        if ('spec' in body) { const err = validateSpec(body.spec); if (err) return send(res, 400, { error: err }); patch.spec = body.spec; patch.last_run = (now?.() ?? new Date()).toISOString(); db.audit('schedule.update', null, s.name); } // desde ahora: que no se dispare al guardar por una hora que ya pasó
        return send(res, 200, db.updateSchedule(id, patch));
      }
    }
    return send(res, 404, { error: 'Ruta no encontrada' });
  }

  async function serveStatic(res, pathname) {
    const file = resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(publicDir + sep)) { res.writeHead(403); return res.end(); }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { res.writeHead(404); res.end('No encontrado'); }
  }

  const server = createServer(async (req, res) => {
    if (!trusted(req)) { res.writeHead(403); return res.end('Prohibido'); }
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else await serveStatic(res, url.pathname);
    } catch (e) { send(res, 400, { error: e.message }); }
  });

  const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ req }) => trusted(req) });
  wss.on('connection', (ws) => { sockets.add(ws); ws.on('close', () => sockets.delete(ws)); });

  /** Comprueba qué motores locales tienen el servidor apagado y se lo pasa al runner (Auto los esquiva). */
  // Claude Code cuenta como «caído» si su CLI no está instalado (p. ej. dentro de Docker): Auto manda la misión a Ollama.
  async function refreshDown() {
    const off = db.disabledEngines();
    const [ol, cl] = await Promise.all([probe.ollama().catch(() => ({ ok: false })), probe.claude().catch(() => ({ ok: false }))]);
    runner.setDown([...(off.includes('ollama') || ol.ok ? [] : ['ollama']), ...(off.includes('claude') || cl.ok ? [] : ['claude'])]);
    return runner.down();
  }

  return { server, db, runner, scheduler, logger, refreshDown, purgeOldTrash, syncMarketing, meetings, telegram, media, backups };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { // vale en Windows y en Linux (Docker)
  const log = createLogger({ echo: true });
  const restored = await applyRestore({ dbFile: config.dbFile, envFile: config.envFile, dirs: { adjuntos: config.attachmentsDir, entregas: config.deliverablesDir, reuniones: config.meetingsDir, agentes: config.agentsDir } });
  if (restored) log[restored.ok ? 'warn' : 'error'](restored.ok ? `Copia restaurada: ${restored.id}. Lo que había quedó guardado en ${restored.previous}${restored.keys ? ` · claves recuperadas: ${restored.keys}` : ''}` : `No se restauró la copia (la oficina sigue como estaba): ${restored.error}`);
  const { server, scheduler, logger, refreshDown, purgeOldTrash, syncMarketing, telegram, media, backups } = createApp({ logger: log, officeCtl: officeCtlFromEnv() });
  server.listen(config.port, config.host, () => {
    scheduler.start();
    syncMarketing().catch((e) => logger.error(`No se pudieron crear los agentes de marketing: ${e.message}`));
    purgeOldTrash().catch((e) => logger.warn(`Papelera: ${e.message}`)); setInterval(() => purgeOldTrash().catch(() => {}), 6 * 3600_000).unref();
    refreshDown(); setInterval(refreshDown, 15_000).unref(); // monitor de servidores locales (solo en producción, no en tests)
    telegram.start(); // sin token no hace nada
    media.resume();
    setTimeout(() => backups.tick(), 60_000).unref(); setInterval(() => backups.tick(), 3600_000).unref(); // una copia al día, si la oficina está abierta
    logger.info(`Servidor iniciado en http://${config.host}:${config.port}`);
    console.log(`Oficina virtual en http://${config.host}:${config.port}`);
    if (process.connected) process.send('ready'); // el lanzador sabe así que el arranque fue bien
  });
}
