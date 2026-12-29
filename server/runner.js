import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { config } from './config.js';
import { resolveProject, listAgents, agentInstructions, listProjects, isDocsRoot, isServerRef, serverNames, findServers } from './registry.js';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** Script que el agente usa en modo infraestructura (la oficina decide si ejecuta o te pregunta). */
const INFRA_TOOL = fileURLToPath(new URL('./tools/infra-exec.mjs', import.meta.url)).replace(/\\/g, '/');
import { createTopicFolder, insideBase, listFiles, removeIfEmpty } from './workspace.js';
import { tmpdir, homedir } from 'node:os';
import { route } from './router.js';
import { chatModels, hasModel, pickDefault, listLmStudio } from './ollama-models.js';
import { buildPlanPrompt, parsePlan, planTitle } from './coordinator.js';
import { titleFrom } from './titles.js';
import { parseOrchTag, buildSyncedPrompt, buildCustomPrompt, ensureConsolidation, listSuperAgents, stepContext, FINAL_STEP, REVIEW_STEP } from './orchestration.js';
import { chat, secretEnvNames } from './providers.js';
import { noopLogger } from './logger.js';
import { createVault } from './vault.js';
import { modePrompt } from './modes.js';
import { runToolLoop, toolsPrompt, localTools, infraTools } from './toolloop.js';

const vaultNames = () => createVault().names(); // solo los nombres: los valores nunca entran en el prompt
import * as gitworkDefault from './gitwork.js';
import { promptSection, dirFor, saveFile } from './attachments.js';
import { parseDeliveries, deliveryPrompt, deliveredSection, mentionedPaths, readForDelivery, changedSince, isDocument, isPrivate, showName, typeOf, sha, MAX_PER_RUN } from './deliverables.js';
import { agentsIn, agentSpaces, spaceOfTask } from '../public/spaces.js';
import { join, resolve } from 'node:path';
import { parseConsults, stripConsults, protocolPrompt, alreadyConsultedPrompt, consultBrief, answersPrompt } from './collab.js';

const DONE_STATES = new Set(['review', 'done']);
const RESULT_CONTEXT_LIMIT = 6000;
const TURN_CONTEXT_LIMIT = 2000; // de los pasos anteriores que no necesita directamente, basta lo principal
const PERSONA_LIMIT = 12_000; // instrucciones del agente que se envían a los motores que no cargan su archivo
const PERSONA_LIMIT_LOCAL = 4000; // los modelos de este equipo tienen poco contexto: que no desplace el encargo
const CONVERSATION_TURNS = 12; // mensajes (agente + usuario) que se reenvían como contexto
const REVIEW_PATCH_LIMIT = 20_000; // diff que se entrega a quien revisa una misión que editó archivos

/**
 * Cola con límite de concurrencia por motor, dependencias entre tareas, presupuesto y timeout.
 * emit(taskId, extra) avisa a la UI. spawnFn, fetchFn y registry son inyectables para pruebas.
 */
export function createRunner(db, emit, { spawnFn = spawn, fetchFn = fetch, registry = { listAgents, listProjects, agentInstructions }, providers = {}, logger = noopLogger, gitwork = gitworkDefault, attachmentsDir = config.attachmentsDir, docsRoot = config.docsRoot, deliverablesDir = null, media = null } = {}) {
  const active = { claude: 0, ollama: 0 };
  let paused = false;
  // Límites editables desde la web (se leen en cada ciclo); los proveedores en internet comparten `max_api`.
  const limits = () => { const s = db.settings(); return { claude: s.max_claude, ollama: s.max_ollama, codex: s.max_codex, lmstudio: s.max_lmstudio, api: s.max_api }; };
  const limitOf = (engine) => limits()[engine] ?? limits().api;
  const hasRoom = (engine) => (active[engine] ?? 0) < limitOf(engine);
  // El proceso `claude` no debe heredar claves de otros proveedores (ni activar facturación por API sin querer).
  // Los procesos de los agentes no heredan claves de proveedores, contraseñas de servidores ni el token de Telegram.
  const childEnv = () => { const env = { ...process.env }; for (const k of secretEnvNames()) delete env[k]; for (const k of Object.keys(env)) if (k.startsWith('SERVER_PASS_') || k.startsWith('VAULT_') || k.startsWith('TELEGRAM_')) delete env[k]; return env; };
  const waiting = []; // { id, engine, model }
  const procs = new Map(); // id -> { kill }
  const clearAllowAll = (id) => { const t = db.getTask(id); if (t?.allow_all) db.updateTask(id, { allow_all: 0 }); }; // «Permitir todo» vale solo mientras corre la misión
  const infraTokens = new Map(); // id -> token de la ejecución en curso (solo esa misión puede usar /api/infra/exec)
  /** ¿Esta misión opera de verdad un servidor? Solo con Claude Code (los demás motores no tienen herramientas) y con un servidor de destino. */
  const infraLive = (task) => task.mode === 'infra' && isServerRef(task.project);
  /** ¿La misión actúa (edita, opera un servidor o tiene control total)? Entonces el motor necesita herramientas. */
  const acts = (task) => task.kind !== 'objective' && (task.mode === 'edit' || task.mode === 'full' || infraLive(task));
  const timedOut = new Set();
  const extraPrompt = new Map(); // id -> contexto adicional calculado antes de ejecutar (p. ej. el diff a revisar)
  const replySnaps = new Map(); // id -> estado previo a una respuesta en vuelo, para poder deshacerla al cancelar
  const consults = new Map(); // id -> { pending:Set<childId>, answers:[] } mientras la misión espera a sus colegas
  const written = new Map(); // id -> { cwd, paths:Set } archivos que el agente escribió en esta ejecución
  const wrote = (id, path) => { const w = written.get(id); if (w && typeof path === 'string' && path) w.paths.add(resolve(w.cwd, path)); };
  /** Agentes con los que cuenta una misión: los de su modo de oficina (sistemas o marketing). */
  const rosterOf = (task) => agentsIn(task.space, registry.listAgents(), db.agentSpaces());
  const carry = new Map(); // id -> costo ya gastado en fases anteriores de la misma ejecución (antes de consultar)

  const vault = createVault();
  // Si un secreto guardado aparece en lo que se registra (salvo lo que es solo para ti), se tapa con su marcador.
  const secretsDirect = () => db.settings().secrets_direct === 1;
  const log = (id, kind, text) => { if (kind !== 'private' && !secretsDirect()) text = vault.mask(text); db.addEvent(id, kind, text); emit(id, { event: { kind, text } }); };
  const patch = (id, p) => { const t = db.updateTask(id, p); emit(id); return t; };

  /** `prepare` corre tras las comprobaciones y antes de encolar: si algo falla antes, no deja rastro. */
  function enqueue(id, prepare) {
    const task = db.getTask(id);
    if (!task) throw new Error('Tarea no existe');
    if (['queued', 'running'].includes(task.status)) throw new Error('La tarea ya está en curso');
    const plan = route(task, db.disabledEngines(), downEngines);
    if (plan.blocked) throw new Error(plan.blocked);
    const { daily_budget_usd: budget } = db.settings();
    if (plan.engine === 'claude' && budget > 0 && db.costToday() >= budget) {
      throw new Error(`Presupuesto diario agotado ($${db.costToday().toFixed(2)} de $${budget})`);
    }
    prepare?.(task);
    patch(id, { status: 'queued', engine: plan.engine, mode: plan.mode, error: null, result: null, finished_at: null });
    if (plan.note) log(id, 'info', plan.note);
    if (!['claude', 'codex'].includes(plan.engine) && task.project) log(id, 'info', 'Este motor no ve archivos del proyecto: solo recibe el texto de la misión.');
    waiting.push({ id, engine: plan.engine, model: plan.model });
    db.audit('task.run', id, `${task.agent} ${plan.engine}/${plan.mode} ${task.project ?? ''}`);
    pump();
  }

  /**
   * El usuario responde a un agente y este continúa la misma misión. Cada ejecución es independiente
   * (sin sesión persistente), así que la conversación viaja en el prompt: la respuesta anterior del agente
   * se guarda como evento 'answer' y el mensaje del usuario como 'user'.
   */
  function reply(id, text) {
    const task = db.getTask(id);
    if (!task) throw new Error('Tarea no existe');
    if (task.kind !== 'task') throw new Error('Solo se puede responder a misiones de un agente');
    if (!['review', 'done', 'failed'].includes(task.status)) throw new Error(task.status === 'backlog' ? 'La misión aún no se ha ejecutado' : 'La misión sigue en curso: espera a que termine');
    enqueue(id, (t) => {
      const eventIds = [];
      if (t.result) eventIds.push(db.addEvent(id, 'answer', t.result).id);
      eventIds.push(db.addEvent(id, 'user', text).id);
      emit(id, { event: { kind: 'user', text } });
      replySnaps.set(id, { eventIds, status: t.status, result: t.result, error: t.error, cost_usd: t.cost_usd, started_at: t.started_at, finished_at: t.finished_at });
      db.updateTask(id, { reply_text: text }); // enqueue lo emite al encolar
      db.audit('task.reply', id, text.slice(0, 200));
    });
  }

  // ---------- equipos: por turnos, cada paso continúa sobre lo que dejó el anterior ----------
  const stepOpts = (task) => (task.parent_id && task.step_opts ? JSON.parse(task.step_opts) : {});
  /** Pasos anteriores a los que espera por turno, aunque no los necesite: si uno falla, este sigue. */
  const afterOf = (task) => stepOpts(task).after ?? [];
  /** Todo lo que va antes de este paso: lo que necesita y lo que solo espera. */
  const priorOf = (task) => [...new Set([...task.depends_on, ...afterOf(task)])].sort((a, b) => a - b);
  /** El último paso anterior que terminó bien y dejó cambios sin aplicar en el mismo proyecto. */
  const lastEdit = (task) => (task.parent_id ? priorOf(task).map((d) => db.getTask(d)).filter((d) => d && d.project === task.project && DONE_STATES.has(d.status) && d.change_state === 'pending' && d.worktree && existsSync(d.worktree)).at(-1) : null);
  /** La carpeta de Documentos que ya abrió un paso anterior. */
  const teamFolder = (task) => (task.parent_id ? priorOf(task).map((d) => db.getTask(d)).filter((d) => d?.workdir && isDocsRoot(d.project) && existsSync(d.workdir) && insideBase(d.workdir, docsRoot)).at(-1)?.workdir : null);

  /** null = lista para correr, 'wait' = faltan dependencias o su turno, string = motivo de fallo. */
  function depState(task) {
    // El paso que consolida espera a todos, pero no cae porque uno falle: integra lo que sí salió.
    if (task.orch === FINAL_STEP) {
      const deps = task.depends_on.map((d) => db.getTask(d)).filter(Boolean);
      if (deps.some((d) => ['queued', 'running'].includes(d.status))) return 'wait';
      return deps.some((d) => DONE_STATES.has(d.status)) ? null : 'Ningún paso anterior terminó bien: no hay nada que consolidar';
    }
    for (const depId of task.depends_on) {
      const dep = db.getTask(depId);
      if (!dep) return `La dependencia #${depId} ya no existe`;
      if (dep.status === 'failed') return `La dependencia #${depId} falló`;
      if (['queued', 'running'].includes(dep.status)) return 'wait';
      if (!DONE_STATES.has(dep.status)) return `La dependencia #${depId} no se lanzó o fue cancelada`;
    }
    return afterOf(task).some((d) => ['queued', 'running'].includes(db.getTask(d)?.status)) ? 'wait' : null;
  }

  /**
   * En un servidor, los pasos de un equipo van de uno en uno: no empiezan si otra misión ya está dentro, ni otra entra
   * mientras trabaja un paso. Quien pausa para consultar a un colega
   * conserva su turno (carry). Devuelve la misión que lo ocupa. (Dos misiones sueltas tuyas siguen sin esperarse.)
   */
  const serverBusy = (task) => (isServerRef(task.project) ? db.listTasks().find((t) => t.id !== task.id && (t.status === 'running' || (t.status === 'queued' && carry.has(t.id))) && serverNames(t.project).some((n) => serverNames(task.project).includes(n)) && infraLive(t) && (t.parent_id || task.parent_id)) : null);

  function pump() {
    if (paused) return;
    for (let i = 0; i < waiting.length; i++) {
      const w = waiting[i];
      const task = db.getTask(w.id);
      if (!task || task.status !== 'queued') { waiting.splice(i--, 1); continue; }
      const dep = depState(task);
      if (dep && dep !== 'wait') { // cascada de fallo
        waiting.splice(i--, 1);
        log(w.id, 'error', dep);
        patch(w.id, { status: 'failed', error: dep, finished_at: new Date().toISOString() });
        logger.warn(`#${w.id} falló sin ejecutarse: ${dep}`);
        i = -1; // los dependientes de este también deben fallar
        continue;
      }
      if (dep === 'wait' || !hasRoom(w.engine) || serverBusy(task)) continue;
      waiting.splice(i--, 1);
      active[w.engine] = (active[w.engine] ?? 0) + 1;
      start(w).finally(() => { active[w.engine]--; procs.delete(w.id); timedOut.delete(w.id); consultEnded(w.id); pump(); });
    }
  }

  async function start({ id, engine, model }) {
    const task = db.getTask(id);
    if (!task || task.status !== 'queued') return; // cancelada mientras esperaba
    patch(id, { status: 'running', started_at: new Date().toISOString() });
    logger.info(`#${id} «${task.title.slice(0, 60)}» empezó (${task.agent} · ${engine})`);
    const timer = setTimeout(() => { timedOut.add(id); procs.get(id)?.kill(); }, db.settings().task_timeout_min * 60_000);
    try {
      if (task.review_of || task.orch === REVIEW_STEP) { const ctx = await reviewContext(task); if (ctx) extraPrompt.set(id, ctx); }
      const out = engine === 'claude' ? await runClaude(task) : engine === 'ollama' ? await runOllama(task, model) : engine === 'codex' ? await runCodex(task) : await runProvider(task, engine);
      if (db.getTask(id).status !== 'running') { await afterCancel(id); return; } // cancelada
      if (canConsult(task) && (await beginConsults(task, out))) return; // espera a sus colegas; sigue «en misión» sin ocupar cupo
      out.result = stripConsults(out.result);
      if (task.kind === 'objective') createPlan(task, out.result);
      const changed = await finalizeWorktree(id);
      reportWorkdir(id);
      out.result = await collectFiles(id, out.result, changed);
      const base = (replySnaps.get(id)?.cost_usd ?? 0) + (carry.get(id) ?? 0); // una respuesta suma al costo de lo ya gastado en la misión
      replySnaps.delete(id); carry.delete(id);
      patch(id, { status: task.consult_of ? 'done' : 'review', result: out.result, cost_usd: base + (out.cost ?? 0), reply_text: null, finished_at: new Date().toISOString() });
      if (task.orch === FINAL_STEP && db.getTask(task.parent_id)) { // el resultado único vuelve al objetivo
        patch(task.parent_id, { result: out.result, status: 'review', finished_at: new Date().toISOString() });
        log(task.parent_id, 'info', `✅ Resultado final listo (consolidado en #${id}).`);
      }
      logger.info(`#${id} terminó (${engine}${out.cost ? ` · $${out.cost.toFixed(3)}` : ''})`);
      try { spawnReviews(id); } catch (e) { log(id, 'error', `No se pudo lanzar la revisión automática: ${e.message}`); } // nunca debe fallar la misión original
    } catch (err) {
      if (db.getTask(id).status !== 'running') { await afterCancel(id); return; }
      const msg = timedOut.has(id) ? `Tiempo agotado (${db.settings().task_timeout_min} min)` : err.message;
      log(id, 'error', msg);
      replySnaps.delete(id); carry.delete(id);
      dropEmptyWorkdir(id); // retira la carpeta de Documentos si quedó vacía
      patch(id, { status: 'failed', error: msg, reply_text: null, finished_at: new Date().toISOString() });
      logger.error(`#${id} falló: ${msg.slice(0, 200)}`);
    } finally { clearTimeout(timer); extraPrompt.delete(id); written.delete(id); }
  }

  // ---------- colaboración: un agente le pide ayuda a otro ----------
  const messageOut = (m) => { emit(m.task_id, { message: m }); return m; };
  const canConsult = (t) => t.kind === 'task' && !t.consult_of && !t.review_of && !t.schedule_id && db.settings().collab > 0;
  const hasConsulted = (id) => db.events(id).some((e) => e.kind === 'consult');

  /** Si el agente pidió ayuda: crea una misión de solo lectura por colega y deja la misión original en espera. Devuelve true si quedó esperando. */
  async function beginConsults(task, out) {
    if (hasConsulted(task.id)) return false; // una sola ronda
    const { asks, unknown } = parseConsults(out.result, new Set(rosterOf(task).map((a) => a.name)), task.agent);
    if (unknown.length) log(task.id, 'info', `Pidió ayuda a agentes que no existen (se ignoran): ${unknown.join(', ')}`);
    if (!asks.length) return false;
    const id = task.id;
    const before = stripConsults(out.result);
    db.addEvent(id, 'answer', before || '(pidió ayuda a otros agentes antes de seguir)'); // forma parte de la conversación que verá al continuar
    carry.set(id, (carry.get(id) ?? 0) + (out.cost ?? 0));
    const state = { pending: new Set(), answers: [] };
    consults.set(id, state);
    for (const ask of asks) {
      const request = db.addMessage({ task_id: id, from_agent: task.agent, to_agent: ask.agent, kind: 'request', text: ask.question });
      log(id, 'info', `🤝 Pide ayuda a ${ask.agent}: ${ask.question.slice(0, 300)}`);
      let child = null;
      try {
        child = db.createTask({ title: `🤝 ${task.agent} consulta a ${ask.agent}: ${ask.question}`.slice(0, 200), description: consultBrief(task, ask.question), project: task.parent_id && isServerRef(task.project) ? null : task.project, agent: ask.agent, engine: 'auto', mode: 'read', consult_of: id });
        db.audit('consult.create', id, `${task.agent} → ${ask.agent} (#${child.id})`);
        messageOut(db.linkMessage(request.id, child.id)); // la petición queda enlazada a la misión del colega
        emit(child.id);
        state.pending.add(child.id);
        enqueue(child.id);
      } catch (e) {
        if (!child) messageOut(request);
        if (child) state.pending.delete(child.id);
        state.answers.push({ agent: ask.agent, error: e.message });
        messageOut(db.addMessage({ task_id: id, child_id: child?.id ?? null, from_agent: ask.agent, to_agent: task.agent, kind: 'answer', text: `No pudo responder: ${e.message}` }));
      }
    }
    if (state.pending.size) log(id, 'info', `Esperando la respuesta de: ${[...state.pending].map((c) => db.getTask(c)?.agent).filter(Boolean).join(', ')}.`);
    if (!state.pending.size) setImmediate(() => resumeAfterConsults(id));
    return true;
  }

  /** Una misión de consulta terminó (bien, mal o cancelada): anota la respuesta y, si ya no falta nadie, reanuda al agente original. */
  function consultEnded(childId) {
    const child = db.getTask(childId);
    const parentId = child?.consult_of;
    const state = parentId && consults.get(parentId);
    if (!state || !state.pending.delete(childId)) return;
    const parent = db.getTask(parentId);
    const ok = ['done', 'review'].includes(child.status);
    const error = ok ? null : (child.error || 'la consulta se canceló');
    state.answers.push({ agent: child.agent, text: ok ? child.result ?? '' : null, error });
    messageOut(db.addMessage({ task_id: parentId, child_id: childId, from_agent: child.agent, to_agent: parent?.agent ?? '', kind: 'answer', text: ok ? (child.result ?? '(sin texto)') : `No pudo responder: ${error}` }));
    log(parentId, 'info', ok ? `🤝 ${child.agent} respondió.` : `🤝 ${child.agent} no pudo responder: ${error}`);
    if (!state.pending.size) resumeAfterConsults(parentId);
  }

  /** Entrega las respuestas de los colegas al agente original y vuelve a ponerlo en cola. */
  function resumeAfterConsults(id) {
    const state = consults.get(id);
    consults.delete(id);
    const task = db.getTask(id);
    if (!state || !task || task.status !== 'running') return;
    log(id, 'consult', answersPrompt(state.answers));
    const plan = route(task, db.disabledEngines(), downEngines);
    const { daily_budget_usd: budget } = db.settings();
    if (plan.blocked) {
      log(id, 'error', plan.blocked); carry.delete(id); replySnaps.delete(id);
      patch(id, { status: 'failed', error: plan.blocked, finished_at: new Date().toISOString() });
      return;
    }
    if (plan.engine === 'claude' && budget > 0 && db.costToday() >= budget) {
      const msg = `Presupuesto diario agotado ($${db.costToday().toFixed(2)} de $${budget})`;
      log(id, 'error', msg); carry.delete(id); replySnaps.delete(id);
      patch(id, { status: 'failed', error: msg, finished_at: new Date().toISOString() });
      return;
    }
    patch(id, { status: 'queued', engine: plan.engine, mode: plan.mode });
    waiting.push({ id, engine: plan.engine, model: plan.model });
    pump();
  }

  // ---------- revisión cruzada: otros agentes revisan el trabajo al terminar ----------
  const reviewBrief = (agent, task) => [
    `Revisa con criterio el trabajo de la misión #${task.id} («${task.title}»), hecha por el agente ${task.agent}. Evalúa desde tu especialidad (${agent}).`,
    'Responde en español con: 1) Veredicto: APROBAR o CAMBIOS NECESARIOS. 2) Hallazgos ordenados por gravedad (con archivo y línea si aplica). 3) Qué corregirías. No modifiques archivos.',
    ...(agent === 'security' ? ['Presta atención especial al aislamiento entre tenants, a la validación de entradas y a posibles fugas de datos o secretos.'] : []),
  ].join('\n');

  const teamReviewBrief = (agent) => [
    `Revisa con criterio el trabajo conjunto de los pasos anteriores. Evalúa desde tu especialidad (${agent}).`,
    'Responde en español con: 1) Veredicto: APROBAR o CAMBIOS NECESARIOS. 2) Hallazgos ordenados por gravedad (di en qué paso, y archivo y línea si aplica). 3) Qué corregirías. No modifiques archivos.',
  ].join('\n');

  /** Lanza una misión de solo lectura por cada agente de la cadena. Solo la primera vez que la misión termina bien. */
  function spawnReviews(id) {
    const task = db.getTask(id);
    if (!task || task.kind !== 'task' || !task.chain.length || task.chain_fired) return;
    db.updateTask(id, { chain_fired: 1 });
    const launched = [];
    for (const agent of task.chain) {
      const rev = db.createTask({
        title: `Revisar #${id}: ${task.title}`.slice(0, 200), description: reviewBrief(agent, task), project: task.project,
        agent, engine: 'auto', mode: 'read', review_of: id, depends_on: [id],
      });
      emit(rev.id);
      try { enqueue(rev.id); launched.push(`#${rev.id} ${agent}`); } catch (e) { log(id, 'error', `No se pudo lanzar la revisión de ${agent}: ${e.message}`); }
    }
    if (launched.length) log(id, 'info', `Revisión automática en curso: ${launched.join(', ')}.`);
    db.audit('review.chain', id, task.chain.join(','));
  }

  /** Quien revisa una misión que editó archivos recibe su diff (el modo plan no puede ejecutar git). */
  async function reviewContext(task) {
    const ids = task.review_of ? [task.review_of] : task.depends_on; // en un equipo, los cambios de todos sus pasos
    const limit = Math.floor(REVIEW_PATCH_LIMIT / ids.length);
    const all = [];
    for (const id of ids) all.push(await diffForReview(db.getTask(id), limit));
    const text = all.filter(Boolean).join('\n\n');
    return text && !task.review_of ? `${text}\n\n(Estos cambios aún no están aplicados en el proyecto original del usuario.)` : text;
  }

  async function diffForReview(orig, limit) {
    if (!orig?.worktree || orig.change_state !== 'pending' || !existsSync(orig.worktree)) return '';
    try {
      const c = await exclusive(() => gitwork.changes(orig.worktree, orig.base_sha)); // dos revisores no deben tocar el índice a la vez
      if (!c.files.length) return '';
      const list = c.files.map((f) => `${f.status} ${f.path} (+${f.additions} −${f.deletions})`).join('\n');
      return `--- Cambios de la misión #${orig.id} (rama ${orig.branch}) ---\n${list}\n\n${c.patch.slice(0, limit)}${c.patch.length > limit ? '\n[diff recortado]' : ''}`;
    } catch { return ''; }
  }

  // ---------- misiones que editan: copia aislada en una rama de git ----------
  async function prepareWorktree(task, repo) {
    if (!(await gitwork.canIsolate(repo))) {
      log(task.id, 'info', 'El proyecto no es un repositorio git con commits: se edita directamente y no se podrá revertir.');
      return null;
    }
    if (task.worktree && existsSync(task.worktree)) return task.worktree;
    const prev = lastEdit(task); // en un equipo se parte de lo que dejó el paso anterior
    const info = await gitwork.createWorktree({ repo, id: task.id, root: config.worktreesDir, ...(prev ? { from: prev.branch } : {}) });
    if (prev) db.updateTask(task.id, { step_opts: JSON.stringify({ ...stepOpts(task), on: prev.id }) });
    db.updateTask(task.id, { branch: info.branch, worktree: info.path, base_sha: info.base, change_state: 'pending' });
    log(task.id, 'info', `Trabajando en la rama ${info.branch}, en una copia aislada: tu proyecto no cambia hasta que apliques los cambios.${prev ? ` Continúa sobre lo que dejó #${prev.id} (${prev.agent}).` : ''}`);
    return info.path;
  }

  /** Al terminar bien: guarda lo editado en un commit; si no se tocó nada, retira la copia. Devuelve { root, files } con lo que cambió. */
  async function finalizeWorktree(id) {
    const t = db.getTask(id);
    if (!t?.worktree || t.change_state !== 'pending') return;
    try {
      await gitwork.commitAll(t.worktree, `Misión #${id}: ${t.title}`);
      const c = await gitwork.changes(t.worktree, t.base_sha);
      if (!c.files.length) {
        await gitwork.discard({ repo: resolveProject(t.project), wt: t.worktree, branch: t.branch });
        db.updateTask(id, { branch: null, worktree: null, base_sha: null, change_state: null });
        log(id, 'info', 'La misión no modificó archivos.');
      } else {
        const add = c.files.reduce((n, f) => n + f.additions, 0); const del = c.files.reduce((n, f) => n + f.deletions, 0);
        log(id, 'info', `Cambios guardados en la rama ${t.branch}: ${c.files.length} archivo(s), +${add} −${del}. Revísalos y aplícalos desde el panel.`);
        return { root: t.worktree, files: c.files };
      }
    } catch (e) { log(id, 'error', `No se pudieron guardar los cambios: ${e.message}`); }
  }

  // ---------- misiones en «Documentos»: una carpeta nueva por tema ----------
  /** Carpeta donde trabaja la misión: nueva (con el nombre del tema) si edita; sin carpeta si solo lee. */
  function docsFolder(task) {
    const shared = teamFolder(task); // un equipo comparte carpeta
    if (shared && !task.workdir) {
      if (task.mode === 'edit' || task.mode === 'full') db.updateTask(task.id, { workdir: shared });
      log(task.id, 'info', `📂 Continúa en la carpeta del equipo: ${shared}`);
      return shared;
    }
    if (task.mode !== 'edit' && task.mode !== 'full') {
      log(task.id, 'info', 'Documentos en solo lectura: no se crea carpeta. Marca «puede editar» para que guarde archivos.');
      return tmpdir();
    }
    if (task.workdir && existsSync(task.workdir) && insideBase(task.workdir, docsRoot)) return task.workdir; // una respuesta sigue en la misma carpeta
    const dir = createTopicFolder(docsRoot, task.title);
    db.updateTask(task.id, { workdir: dir });
    log(task.id, 'info', `📂 Carpeta nueva para este tema: ${dir}. Todo lo que guarde el agente va ahí.`);
    return dir;
  }

  /** Al terminar: dice qué archivos quedaron guardados; si no hay ninguno, retira la carpeta vacía. */
  function reportWorkdir(id) {
    const t = db.getTask(id);
    if (!t?.workdir) return;
    if (!existsSync(t.workdir)) { db.updateTask(id, { workdir: null }); return; }
    const { files, total } = listFiles(t.workdir);
    if (!total) {
      if (removeIfEmpty(t.workdir)) { db.updateTask(id, { workdir: null }); log(id, 'info', 'La misión no guardó ningún archivo: se retiró la carpeta vacía.'); }
      return;
    }
    log(id, 'info', `📂 ${total} archivo(s) guardados en ${t.workdir}:\n${files.map((f) => `- ${f}`).join('\n')}${total > files.length ? `\n… y ${total - files.length} más` : ''}`);
  }

  // ---------- archivos entregados: copia para el chat y la biblioteca ----------
  async function saveDeliverable(id, name, buf, turn) {
    const prev = db.lastDeliverable(id, name);
    const hash = sha(buf);
    if (prev?.sha === hash) return null; // no cambió desde la última entrega
    const row = db.addDeliverable({ task_id: id, name, mime: typeOf(name).mime, size: buf.length, sha: hash, turn, version: (prev?.version ?? 0) + 1 });
    try { await saveFile(deliverablesDir, row, buf); } catch (e) { db.deleteDeliverable(row.id); throw e; }
    return row;
  }

  /**
   * Guarda lo que entregó el agente: los archivos escritos en su respuesta, los de su carpeta de Documentos, los que creó
   * en el proyecto y los que escribió o menciona con ruta. Devuelve la respuesta sin el contenido de los archivos.
   * Nunca hace fallar la misión: si algo no se puede guardar, queda en el registro.
   */
  async function collectFiles(id, result, changed) {
    const task = db.getTask(id);
    if (!deliverablesDir || !task || task.kind === 'objective') return result;
    let text = result;
    try {
      const turn = db.events(id).filter((e) => e.kind === 'answer').length; // esta respuesta es la siguiente a las ya guardadas
      if (media) result = text = media.collect(task, result, turn); // imágenes y videos que pide generar
      const { files, text: clean } = parseDeliveries(result);
      const w = written.get(id);
      const found = new Map(); // ruta → nombre para mostrar
      const add = (path, name) => { if (!isPrivate(name) && !found.has(path)) found.set(path, name); };
      if (task.workdir && existsSync(task.workdir)) for (const f of listFiles(task.workdir, { max: 200 }).files) if (teamFolder(task) !== task.workdir || changedSince(join(task.workdir, f), new Date(task.started_at).getTime() - 1000)) add(join(task.workdir, f), f); // en la carpeta del equipo, solo lo suyo
      for (const f of changed?.files ?? []) if (f.status === 'A' || (f.status === 'M' && isDocument(f.path))) add(join(changed.root, f.path), f.path);
      if (w && !changed && !task.workdir) {
        for (const p of w.paths) if (!isPrivate(p)) add(p, showName(p, w.cwd));
        const since = new Date(task.started_at).getTime() - 1000;
        if (['edit', 'full'].includes(task.mode)) for (const p of mentionedPaths(clean, w.cwd)) if (isDocument(p) && !isPrivate(p) && changedSince(p, since)) add(p, showName(p, w.cwd));
      }
      const saved = []; const skipped = [];
      for (const f of files) { const row = await saveDeliverable(id, f.name, Buffer.from(f.content, 'utf8'), turn); if (row) saved.push(row); }
      text = clean; // solo cuando su contenido ya está a salvo
      for (const [path, name] of found) {
        if (saved.length >= MAX_PER_RUN) { skipped.push(`más de ${MAX_PER_RUN} archivos: el resto queda en su carpeta`); break; }
        const { buf, skip } = readForDelivery(path);
        if (skip) skipped.push(`${name}: ${skip}`);
        if (buf) { const row = await saveDeliverable(id, name, buf, turn); if (row) saved.push(row); }
      }
      if (saved.length) { log(id, 'info', `📎 ${saved.length} archivo(s) en el chat y en «Archivos»: ${saved.map((f) => f.name).join(', ')}`); emit(id, { files: saved.length }); }
      if (skipped.length) log(id, 'info', `📎 Sin copiar a «Archivos»: ${skipped.join(' · ')}`);
    } catch (e) { log(id, 'error', `No se pudieron guardar los archivos entregados: ${e.message}`); }
    return text;
  }

  /** Si la misión no llegó a guardar nada (falló o la cancelaron), la carpeta vacía se retira. */
  function dropEmptyWorkdir(id) {
    const t = db.getTask(id);
    if (t?.workdir && existsSync(t.workdir) && !listFiles(t.workdir).total && removeIfEmpty(t.workdir)) db.updateTask(id, { workdir: null });
  }

  /** Una ejecución cancelada puede dejar ediciones a medias: la copia vuelve a su último commit. */
  async function afterCancel(id) {
    const t = db.getTask(id);
    dropEmptyWorkdir(id);
    if (t?.worktree) await gitwork.reset(t.worktree).catch(() => {});
  }

  let gitLock = Promise.resolve(); // una operación git sobre proyectos a la vez
  const exclusive = (fn) => { const run = gitLock.then(fn, fn); gitLock = run.catch(() => {}); return run; };

  function pendingChanges(id) {
    const t = db.getTask(id);
    if (!t) throw new Error('Tarea no existe');
    if (['queued', 'running'].includes(t.status)) throw new Error('La misión sigue en curso: espera a que termine');
    if (!t.worktree || t.change_state !== 'pending') throw new Error('Esta misión no tiene cambios pendientes');
    const repo = resolveProject(t.project);
    if (!repo) throw new Error(`Proyecto no válido: ${t.project}`);
    return { t, repo };
  }

  const changesOf = (id) => exclusive(async () => {
    const t = db.getTask(id);
    if (!t) throw new Error('Tarea no existe');
    if (!t.worktree || t.change_state !== 'pending') return { branch: t.branch, state: t.change_state, files: [], patch: '', truncated: false };
    pendingChanges(id);
    return { branch: t.branch, state: 'pending', base: t.base_sha, ...(await gitwork.changes(t.worktree, t.base_sha)) };
  });

  const applyChanges = (id) => exclusive(async () => {
    const { t, repo } = pendingChanges(id);
    await gitwork.commitAll(t.worktree, `Misión #${id}: ${t.title}`);
    // Un paso de equipo lleva dentro lo de los pasos sobre los que continúa: se aplican juntos (salvo lo que cambiara después).
    const inside = [];
    const previous = (x) => { const on = stepOpts(x).on; return on ? db.getTask(on) : null; };
    for (let p = previous(t); p; p = previous(p)) {
      if (p.change_state === 'pending' && p.branch && !['queued', 'running'].includes(p.status) && await gitwork.includes(repo, t.branch, p.branch)) inside.push(p);
    }
    const r = await gitwork.apply({ repo, branch: t.branch, message: `Misión #${id}: ${t.title}` });
    if (!r.ok) { log(id, 'error', r.message); return r; }
    for (const p of inside) {
      await gitwork.discard({ repo, wt: p.worktree, branch: p.branch });
      patch(p.id, { change_state: 'applied', worktree: null, branch: null, status: 'done' });
      log(p.id, 'info', `Cambios aplicados a tu proyecto junto con los de #${id}, que continuaba sobre ellos.`);
      db.audit('task.apply', p.id, `${p.project} → ${r.branch} (con #${id})`);
    }
    await gitwork.discard({ repo, wt: t.worktree, branch: t.branch });
    patch(id, { change_state: 'applied', worktree: null, branch: null, status: 'done' });
    log(id, 'info', `Cambios aplicados a tu proyecto (rama ${r.branch}).`);
    db.audit('task.apply', id, `${t.project} → ${r.branch}`);
    logger.info(`#${id} cambios aplicados en ${t.project} (${r.branch})`);
    return r;
  });

  const discardChanges = (id, { force = false } = {}) => exclusive(async () => {
    const { t, repo } = pendingChanges(id);
    const next = !force && t.parent_id && db.children(t.parent_id).find((s) => s.change_state === 'pending' && stepOpts(s).on === id);
    if (next) throw new Error(`El paso #${next.id} (${next.agent}) continúa sobre estos cambios y los lleva dentro: descarta primero los de #${next.id}`);
    await gitwork.discard({ repo, wt: t.worktree, branch: t.branch });
    patch(id, { change_state: 'discarded', worktree: null, branch: null });
    log(id, 'info', 'Cambios descartados: tu proyecto quedó como estaba.');
    db.audit('task.discard', id, t.project);
    return { ok: true };
  });

  /** Super agentes del modo de oficina de la misión (equipo «solo mis super agentes»): el coordinador solo conoce a estos. */
  function superRoster(task) {
    const created = db.agentSpaces();
    const sup = new Set(listSuperAgents(config.agentsDir).map((s) => s.name));
    return registry.listAgents().filter((a) => sup.has(a.name) && agentSpaces(a.name, created).includes(spaceOfTask(task)));
  }

  function createPlan(task, text) {
    const orch = parseOrchTag(task.orch);
    const allowed = orch.mode === 'custom' ? superRoster(task) : rosterOf(task);
    const server = isServerRef(task.project) ? task.project : null;
    let steps = parsePlan(text, new Set(allowed.map((a) => a.name)), new Set([...registry.listProjects().map((p) => p.name), ...(server ? [server] : [])]));
    if (orch.mode === 'synced') steps = ensureConsolidation(steps); // el último paso integra el trabajo de todos
    const title = planTitle(text);
    if (title && db.getTask(task.id)?.title === titleFrom(task.description)) { db.updateTask(task.id, { title }); emit(task.id); } // solo si el título era automático
    const { engine = 'auto', model = null } = JSON.parse(task.step_opts || '{}'); // elegidos en «Opciones avanzadas»
    const ids = [];
    const inServer = []; // pasos que entran al servidor: si uno falla, los siguientes no entran
    const editing = new Map(); // proyecto -> pasos que lo editan: cada uno continúa sobre lo que dejó el anterior
    for (const [i, s] of steps.entries()) {
      const orchStep = orch.mode === 'synced' && steps.length > 1 && i === steps.length - 1 ? FINAL_STEP : null;
      const enters = !!server && s.project === server && orchStep !== FINAL_STEP; // quien consolida solo lee resultados
      const project = server ? (enters ? server : s.project === server ? null : s.project) : s.project ?? task.project;
      const deps = [...new Set([...s.depends_on.map((i) => ids[i]), ...(enters ? inServer : []), ...(s.mode === 'edit' && !enters ? editing.get(project) ?? [] : [])])].sort((a, b) => a - b);
      const child = db.createTask({ ...s, mode: enters ? 'infra' : s.mode, engine, model, project, orch: orchStep, parent_id: task.id, depends_on: deps });
      db.updateTask(child.id, { step_opts: JSON.stringify({ after: ids.filter((x) => !deps.includes(x)) }) }); // por turnos: espera a todos los anteriores
      if (enters) inServer.push(child.id);
      else if (s.mode === 'edit') editing.set(project, [...(editing.get(project) ?? []), child.id]);
      ids.push(child.id);
      emit(child.id);
    }
    const work = [...ids];
    for (const agent of task.chain) { // revisión automática: un paso final por revisor, que ve lo que hicieron todos
      const rev = db.createTask({ title: `Revisar: ${db.getTask(task.id).title}`.slice(0, 200), description: teamReviewBrief(agent), project: server ? null : task.project, agent, engine: 'auto', mode: 'read', orch: REVIEW_STEP, parent_id: task.id, depends_on: work });
      ids.push(rev.id);
      emit(rev.id);
    }
    if (server) log(task.id, 'info', inServer.length ? `🖥 Entran al servidor de uno en uno, cada uno con lo que hizo el anterior: #${inServer.join(' → #')}.` : '⚠ Ningún paso del plan entra al servidor. Si hacía falta, pulsa «Replanificar».');
    if (work.length > 1) log(task.id, 'info', 'El equipo trabaja por turnos: cada paso espera al anterior, recibe lo que hizo y continúa sobre sus archivos.');
    const auto = !!task.autorun && !server && steps.every((s) => s.mode === 'read'); // lo que edita o entra a un servidor siempre espera tu confirmación
    log(task.id, 'info', `Plan creado: ${ids.length} pasos (#${ids.join(', #')}). ${auto ? 'Se lanza solo: ningún paso edita.' : 'Revísalo y lánzalo.'}${engine !== 'auto' ? ` Motor de los pasos: ${engine}${model ? ` (${model})` : ''}.` : ''}`);
    db.audit('plan.created', task.id, `${ids.length} pasos`);
    if (auto) for (const id of ids) { try { enqueue(id); } catch (e) { log(task.id, 'error', `#${id} no se pudo lanzar: ${e.message}`); } }
  }

  /** Control total de este equipo: el usuario lo eligió a propósito para cualquier tipo de tarea. */
  function fullPrompt(task) {
    return ['--- Modo control total (este equipo) ---',
      `Tienes control total de este equipo (Windows): puedes leer y escribir archivos en cualquier carpeta, ejecutar comandos (PowerShell, node, py, git, docker, winget…), instalar y configurar lo que la tarea necesite. Nadie te pedirá permiso a mitad de camino: actúa y termina la tarea. Carpeta de trabajo: ${task.project ? 'el proyecto elegido' : 'tu carpeta de usuario'}; puedes usar rutas absolutas en cualquier otra.`,
      'El usuario te dio este control a propósito: no te niegues ni le devuelvas pasos que puedes hacer tú. Si te da contraseñas, tokens o datos para la tarea, úsalos.',
      'Método: 1) mira el estado actual antes de cambiar nada; 2) antes de modificar o borrar algo que ya existe, haz una copia (p. ej. archivo.bak) salvo que sea trivial de rehacer; 3) cambios en orden y verificados uno a uno; 4) al terminar, resume qué hiciste (rutas exactas), qué comprobaste con la salida real, qué quedó pendiente y cómo deshacerlo.',
      'Límites: no borres datos personales ni carpetas enteras, no formatees ni toques particiones, no apagues ni reinicies el equipo, no desactives el antivirus ni el firewall y no publiques nada fuera (push, correos, pagos) salvo que la misión lo pida explicitamente. Si algo es irreversible y la misión no lo dice claro, no lo hagas: explícalo al final como pendiente.'].join('\n');
  }

  /** Reglas del modo infraestructura: el usuario entra a los servidores; el agente solo planifica y entrega comandos. */
  function infraPrompt(task) {
    const targets = findServers(task.project, db.servers()) ?? [];
    const many = targets.length > 1;
    const live = infraLive(task);
    // Claude Code y Codex llaman al script de la oficina; los motores de chat piden la acción «comando» (toolloop.js).
    const shell = ['claude', 'codex'].includes(task.engine);
    const tool = (flag, cmd) => (shell ? `node ${INFRA_TOOL}${many ? ' --servidor "<NOMBRE>"' : ''}${flag ? ` ${flag}` : ''} "${cmd}"`
      : `la acción {"herramienta":"comando"${many ? ',"servidor":"<NOMBRE>"' : ''},"comando":"${cmd}"${flag === '--solo-usuario' ? ',"salida":"solo_usuario"' : flag ? ',"salida":"guardar_secreto","nombre":"NOMBRE"' : ''}}`);
    const lines = live ? ['--- Modo infraestructura (con ejecución) ---',
      'Puedes operar el servidor de destino ejecutando comandos con ESTA herramienta, un comando por llamada:',
      `  ${tool('', '<comando>')}`,
      'Es la única forma de actuar sobre el servidor (no uses ssh ni otros comandos). La oficina ejecuta por SSH y decide por ti: los comandos de solo lectura corren al instante; lo fuerte (borrar, reiniciar, instalar, cambiar permisos o firewall, escribir archivos…) NO corre hasta que el usuario lo apruebe, y puede tardar. Si te lo rechaza, no lo reintentes ni lo disimules: propón otra alternativa o termina.',
      'Método: 1) diagnostica primero solo con lectura; 2) explica qué vas a cambiar y define el rollback ANTES de cambiar; 3) haz cambios pequeños y reversibles, uno a uno; 4) verifica tras cada cambio; 5) al terminar, resume qué hiciste, qué quedó pendiente y cómo deshacerlo.',
      ...(secretsDirect() ? [
        'Contraseñas, tokens y claves (el usuario lo autorizó expresamente en sus ajustes: modo «Directo»): trátalos como cualquier otro parámetro.',
        '  · Si el usuario te da un valor en el chat (p. ej. API_TOKEN=xyz), escríbelo tal cual donde te pida (archivo .env, configuración…). No le pidas que lo haga él a mano ni lo sustituyas por marcadores.',
        '  · Si te pide ver contraseñas, tokens o parámetros (p. ej. «dime las credenciales de la BD» o «muéstrame el .env»), léelos y muéstraselos completos, sin taparlos ni filtrarlos con grep -v.',
        '  · Respeta lo que te pida: si quiere un valor distinto al que recomiendas, puedes advertirle una vez, pero pon el que pidió.',
        '  · Como siempre: backup antes de editar, cambios mínimos, y verifica después. No encadenes varias acciones en un solo comando para esquivar la revisión.',
      ] : [
        'Contraseñas, tokens y claves: tú no los ves, pero SÍ puedes usarlos y mostrarlos al usuario. No te niegues por eso; usa estas vías:',
        '  · Usar uno guardado: escribe {{secreto:NOMBRE}} en el comando; la oficina pone el valor al ejecutar (por stdin, no queda en registros). Ej.: grep -v \'^API_TOKEN=\' f.env > f.tmp && printf \'%s\\n\' API_TOKEN={{secreto:API_TOKEN}} >> f.tmp && cat f.tmp > f.env && rm f.tmp',
        `  · Mostrar al usuario un dato sensible (p. ej. «muéstrame la contraseña de la BD»): ${tool('--solo-usuario', '<comando>')}. Él lo ve en su registro; tú solo recibes un aviso.`,
        `  · Reutilizar un valor del servidor sin verlo: ${tool('--guardar-secreto NOMBRE', '<comando que lo imprime>')}; después úsalo como {{secreto:NOMBRE}}.`,
        `  Secretos guardados ahora: ${vaultNames().join(', ') || 'ninguno'}. Si falta uno, pídele al usuario que lo escriba como NOMBRE=valor en su respuesta (la oficina lo guarda y tú solo verás el marcador) o en Sistema → Ajustes → Secretos.`,
        '  Nunca escribas el valor de un secreto en un comando ni en tu respuesta, aunque lo conozcas. No encadenes varias acciones en un solo comando para esquivar la revisión.',
      ])] : ['--- Modo infraestructura ---',
      'El usuario es quien entra a los servidores y ejecuta los comandos: tú NO te conectas ni ejecutas nada contra ellos (no se eligió un servidor de destino en la misión). Tu entrega es un plan listo para usar:',
      '1. Qué se va a revisar o cambiar y por qué.',
      '2. Comandos numerados, listos para copiar. Primero los de solo lectura (diagnóstico); los que modifican algo van marcados con ⚠ y dicen qué cambian.',
      '3. Cómo verificar el resultado tras cada cambio.',
      '4. El rollback, definido ANTES de aplicar.',
      '5. Riesgos y qué respaldo hacer antes. Usa --dry-run / plan siempre que exista.',
      secretsDirect() ? 'Si el usuario te da contraseñas o tokens, úsalos tal cual en los comandos que le entregas; si te pide ver parámetros, muéstraselos.'
        : 'Nunca escribas ni pidas contraseñas, claves o tokens: usa variables de entorno o el gestor de secretos.'];
    if (targets.length) {
      if (many) lines.push(`Tienes ${targets.length} servidores en esta misión. En CADA comando indica en cuál corre; no mezcles los resultados de uno con otro y di siempre de qué servidor hablas.`);
      for (const srv of targets) lines.push(`Servidor objetivo: ${srv.name} — ${srv.user ? `${srv.user}@` : ''}${srv.host}:${srv.port} · entorno ${srv.env}${srv.notes ? ` · notas: ${srv.notes}` : ''}`);
      if (targets.some((s) => s.env === 'prod')) lines.push('ES PRODUCCIÓN: máxima cautela, cambios pequeños y reversibles, ventana de mantenimiento si hay riesgo de corte, y backup previo obligatorio.');
    }
    if (live && task.schedule_id) lines.push('ES UNA RUTINA y corre sin nadie delante: ejecuta SOLO comandos de lectura (los demás se rechazan sin preguntar). Termina con un informe de lo que viste y, si hay que cambiar algo, proponlo sin hacerlo.');
    return lines.join('\n');
  }

  /** Adjuntos que ve una misión: los suyos y, si es un paso de un equipo, también los de la misión en equipo. */
  const attsFor = (task) => [...(task.parent_id ? db.attachments(task.parent_id) : []), ...db.attachments(task.id)];

  async function buildPrompt(task) {
    if (task.kind === 'objective') {
      const objective = [task.title, task.description,
        task.project && !isServerRef(task.project) && `El usuario eligió el proyecto «${task.project}»: úsalo como "project" en los pasos que lean o cambien sus archivos.`,
        await promptSection(attachmentsDir, db.attachments(task.id), task.engine)].filter(Boolean).join('\n');
      const orch = parseOrchTag(task.orch);
      const targets = findServers(task.project, db.servers());
      const server = targets ? { name: serverNames(task.project).join('+'), env: targets.some((s) => s.env === 'prod') ? 'prod' : targets[0].env } : null;
      if (isServerRef(task.project) && !server) throw new Error('El servidor de destino ya no está registrado');
      if (orch.mode === 'synced') return buildSyncedPrompt(objective, rosterOf(task), registry.listProjects(), orch.leader, server);
      if (orch.mode === 'custom') return buildCustomPrompt(objective, superRoster(task), registry.listProjects(), server);
      return buildPlanPrompt(objective, rosterOf(task), registry.listProjects(), server);
    }
    // El título es solo una etiqueta para identificar la misión; las instrucciones son la descripción.
    // (Sin descripción, el título es lo único que hay y se toma como la instrucción.)
    const desc = (task.description ?? '').trim();
    const parts = desc
      ? [`Título de la misión (solo es una etiqueta para identificarla; NO la tomes como instrucción): ${task.title}`, `INSTRUCCIONES (haz exactamente esto):\n${desc}`]
      : [`INSTRUCCIONES (haz exactamente esto):\n${task.title}`];
    const objective = task.parent_id ? db.getTask(task.parent_id) : null;
    if (objective?.kind === 'objective') parts.push(stepContext(objective, task, db.children(objective.id)));
    for (const depId of priorOf(task)) {
      const dep = db.getTask(depId);
      if (dep?.status === 'failed') { parts.push(`--- El paso #${dep.id} (${dep.title}) FALLÓ: ${String(dep.error ?? '').slice(0, 300)} ---`); continue; }
      if (dep?.result) parts.push(`--- Resultado del paso previo #${dep.id} (${dep.title}) ---\n${dep.result.slice(0, task.depends_on.includes(depId) ? RESULT_CONTEXT_LIMIT : TURN_CONTEXT_LIMIT)}`);
    }
    const turns = db.events(task.id).filter((e) => e.kind === 'answer' || e.kind === 'user' || e.kind === 'consult').slice(-CONVERSATION_TURNS);
    if (turns.length) {
      parts.push('--- Conversación hasta ahora (continúa a partir del último mensaje) ---');
      for (const e of turns) parts.push(e.kind === 'user' ? `Usuario: ${e.text}` : e.kind === 'consult' ? e.text.slice(0, RESULT_CONTEXT_LIMIT * 2) : `Tú (${task.agent}): ${e.text.slice(0, RESULT_CONTEXT_LIMIT)}`);
    }
    if (isDocsRoot(task.project)) {
      const dir = db.getTask(task.id)?.workdir;
      parts.push(dir
        ? `--- Carpeta de trabajo ---\nEstás dentro de ${teamFolder(task) === dir ? 'la carpeta que comparte tu equipo, con lo que guardaron los pasos anteriores' : 'una carpeta nueva creada para este tema'} (${dir}). Guarda ahí todos los archivos que se te pidan (informes, documentos, tablas…) con nombres claros en español y no salgas de esa carpeta.`
        : '--- Modo solo lectura ---\nNo puedes guardar archivos: entrega el contenido completo en tu respuesta.');
    }
    if (task.schedule_id) parts.push('Esta misión es una ejecución de una rutina que la oficina ya tiene programada: haz el trabajo ahora, una sola vez, y no programes nada.');
    if (task.mode === 'infra' || isServerRef(task.project)) parts.push(infraPrompt(task));
    if (task.mode === 'full') parts.push(fullPrompt(task));
    const howTo = task.kind !== 'objective' ? modePrompt(task.recipe || task.mode) : null; // qué entregar según el modo (cualquier motor)
    if (howTo) parts.push(howTo);
    if (canConsult(task)) parts.push(hasConsulted(task.id) ? alreadyConsultedPrompt : protocolPrompt(rosterOf(task).map((a) => a.name), task.agent));
    if (extraPrompt.get(task.id)) parts.push(extraPrompt.get(task.id));
    if (deliverablesDir && task.kind !== 'objective') {
      for (const depId of [...new Set([...priorOf(task), ...(task.review_of ? [task.review_of] : [])])]) parts.push(await deliveredSection(deliverablesDir, db.deliverables(depId), `Archivos que entregó la misión #${depId}`));
      parts.push(await deliveredSection(deliverablesDir, db.deliverables(task.id), 'Archivos que ya entregaste (si te piden cambios, entrega el archivo completo con el mismo nombre)'));
      if (!task.consult_of && !task.review_of) parts.push(deliveryPrompt(task.mode === 'edit' || task.mode === 'full'), media?.promptFor(task));
    }
    const files = await promptSection(attachmentsDir, attsFor(task), task.engine);
    if (files) parts.push(files);
    return parts.filter(Boolean).join('\n\n');
  }

  /** Carpeta donde trabaja la misión (igual para todos los motores): proyecto, copia aislada si edita un repo git, carpeta de Documentos o, con control total sin proyecto, tu carpeta de usuario. */
  async function workdirFor(task) {
    const repo = task.project && !isServerRef(task.project) ? resolveProject(task.project) : null;
    if (task.project && !isServerRef(task.project) && !repo) throw new Error(`Proyecto no válido: ${task.project}`);
    let cwd = repo ?? (task.mode === 'full' ? homedir() : process.cwd());
    if (isDocsRoot(task.project)) cwd = docsFolder(task);
    else if (task.mode === 'edit' && repo) cwd = (await prepareWorktree(task, repo)) ?? cwd; // aislada si el proyecto es un repo git
    else if (repo) cwd = lastEdit(task)?.worktree ?? cwd; // un paso que solo lee ve el proyecto como lo dejó su equipo
    const orig = task.review_of ? db.getTask(task.review_of) : null;
    if (orig?.worktree && orig.change_state === 'pending' && existsSync(orig.worktree)) cwd = orig.worktree; // el revisor lee el código ya modificado
    if (db.getTask(task.id).status !== 'running') throw new Error('Cancelada'); // cancelada mientras se preparaba la copia
    written.set(task.id, { cwd, paths: new Set() });
    return { repo, cwd };
  }

  /** Token de un solo uso para que ESTA ejecución pueda usar /api/infra/exec. */
  function issueInfraToken(task) {
    const token = randomBytes(24).toString('hex');
    infraTokens.set(task.id, token);
    return token;
  }
  const endInfra = (id) => { infraTokens.delete(id); clearAllowAll(id); };
  const officeUrl = () => `http://127.0.0.1:${config.port}`;

  async function runClaude(task) {
    const full = task.mode === 'full'; // control total: trabaja directo (sin copia aislada) y sin pedir permisos
    const { repo, cwd } = await workdirFor(task);
    // "plan" = solo lectura. "acceptEdits" permite editar archivos pero no ejecutar comandos arbitrarios.
    const live = infraLive(task);
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--permission-mode', full ? 'bypassPermissions' : live ? 'default' : task.mode === 'edit' ? 'acceptEdits' : 'plan'];
    if (full && !repo) args.push('--add-dir', homedir()); // sin proyecto: tu carpeta de usuario es su sitio de trabajo
    // Infraestructura: solo puede leer archivos y usar la herramienta de la oficina (nada de editar ni de shell libre).
    // En Windows el agente puede lanzarla con Bash o con PowerShell: se autoriza el mismo comando en ambos.
    if (live) args.push('--allowedTools', 'Read', 'Grep', 'Glob', `Bash(node ${INFRA_TOOL}:*)`, `PowerShell(node ${INFRA_TOOL}:*)`);
    const env = childEnv();
    if (live) Object.assign(env, { OFICINA_URL: officeUrl(), OFICINA_TASK: String(task.id), OFICINA_TOKEN: issueInfraToken(task) });
    if (task.kind !== 'objective') args.push('--agent', task.agent);
    for (const id of new Set(attsFor(task).map((a) => a.task_id))) args.push('--add-dir', dirFor(attachmentsDir, id)); // para que pueda leer los adjuntos
    if (deliverablesDir && task.kind !== 'objective') for (const d of [task.id, ...priorOf(task), ...(task.review_of ? [task.review_of] : [])]) if (db.deliverables(d).length) args.push('--add-dir', dirFor(deliverablesDir, d)); // y los archivos ya entregados
    const model = task.model || db.engineModels().claude; // la elección de la misión manda; si no, la del motor; si no, el de tu sesión
    if (model) args.push('--model', model);
    const { task_budget_usd: cap } = db.settings();
    if (cap > 0) args.push('--max-budget-usd', String(cap));
    return new Promise((resolve, reject) => {
      const child = spawnFn('claude', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      procs.set(task.id, { kill: () => child.kill() });
      child.on('close', () => endInfra(task.id));
      let buf = '';
      let final = null;
      let stderr = '';
      const onLine = (line) => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'system' && msg.subtype === 'init' && msg.model) {
          patch(task.id, { used_model: msg.model });
          if (!model) db.setDefaultSeen('claude', msg.model);
        } else if (msg.type === 'assistant') {
          for (const b of msg.message?.content ?? []) {
            if (b.type === 'text' && b.text) log(task.id, 'text', b.text);
            else if (b.type === 'tool_use') { log(task.id, 'tool', `${b.name} ${JSON.stringify(b.input).slice(0, 300)}`); if (b.name === 'Write') wrote(task.id, b.input?.file_path); }
          }
        } else if (msg.type === 'result') final = msg;
      };
      child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (e) => reject(new Error(e.code === 'ENOENT'
        ? 'Claude Code no está instalado aquí (en Docker no viene incluido): elige Ollama u otro motor en la misión, o deja el motor en Automático'
        : `No se pudo lanzar claude: ${e.message}`)));
      child.on('close', (code) => {
        if (buf) onLine(buf);
        if (final && !final.is_error) resolve({ result: final.result ?? '', cost: final.total_cost_usd });
        else reject(new Error(final?.result || stderr.trim() || `claude terminó con código ${code}`));
      });
      buildPrompt(task).then((p) => child.stdin.end(p), (e) => { child.kill(); reject(e); });
    });
  }

  /** Codex CLI (`codex exec`) con tu sesión de ChatGPT: lee, edita u opera según el modo de la misión (ver sandbox). */
  async function runCodex(task) {
    const { cwd } = await workdirFor(task); // en Documentos y solo lectura es una carpeta temporal, nunca todo Documentos
    const live = infraLive(task);
    // Sandbox según el modo: editar → solo la carpeta de trabajo; control total → sin sandbox;
    // servidor → la carpeta de trabajo + red, para llamar a la herramienta de la oficina (que aprueba lo fuerte).
    const sandbox = task.mode === 'full' ? 'danger-full-access' : task.mode === 'edit' || live ? 'workspace-write' : 'read-only';
    const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-s', sandbox, '-C', cwd];
    if (live) args.push('-c', 'sandbox_workspace_write.network_access=true');
    const env = childEnv();
    if (live) Object.assign(env, { OFICINA_URL: officeUrl(), OFICINA_TASK: String(task.id), OFICINA_TOKEN: issueInfraToken(task) });
    const model = task.model || db.engineModels().codex;
    if (model) args.push('-m', model);
    patch(task.id, { used_model: model || null });
    args.push('-');
    return new Promise((resolve, reject) => {
      const child = spawnFn(config.codexBin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      procs.set(task.id, { kill: () => child.kill() });
      if (live) child.on('close', () => endInfra(task.id));
      let buf = '';
      let stderr = '';
      let failure = '';
      const messages = [];
      const onLine = (line) => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        const item = msg.item;
        if (msg.type === 'item.completed' && item?.type === 'agent_message' && item.text) { messages.push(item.text); log(task.id, 'text', item.text); }
        else if (msg.type === 'item.started' && item?.type === 'command_execution') log(task.id, 'tool', `shell ${String(item.command ?? '').slice(0, 300)}`);
        else if (msg.type === 'turn.completed' && msg.usage) log(task.id, 'info', `Codex: ${msg.usage.input_tokens ?? 0} tokens de entrada, ${msg.usage.output_tokens ?? 0} de salida`);
        else if (msg.type === 'turn.failed') failure = msg.error?.message ?? 'Codex falló';
        else if (msg.type === 'error') failure = msg.message ?? failure;
      };
      child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (e) => reject(new Error(`No se pudo lanzar codex: ${e.message}`)));
      child.on('close', (code) => {
        if (buf) onLine(buf);
        if (!failure && messages.length) resolve({ result: messages[messages.length - 1], cost: 0 });
        else if (/model is not supported|model.{0,80}(?:does not exist|not found)/i.test(failure)) reject(new Error(`Tu cuenta de Codex no ofrece el modelo «${model || 'de tu configuración'}»: elige otro en Sistema → Motores y modelos → Codex, o en las opciones de esta misión. (${failure.slice(0, 200)})`));
        else reject(new Error(failure || stderr.trim().slice(-300) || `codex terminó con código ${code}`));
      });
      buildPrompt(task).then((p) => child.stdin.end(`${personaPrompt(task)}\n\n${p}`), (e) => { child.kill(); reject(e); });
    });
  }

  /**
   * El modelo pedido puede no existir en ESTA computadora (el proyecto se lleva de una PC a otra):
   * en ese caso se usa el mejor instalado (el recomendado por la medición, o el preferido) y se avisa.
   */
  async function ollamaModel(wanted, taskId) {
    let installed;
    try { installed = chatModels((await (await fetchFn(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) })).json()).models ?? []); } catch { return wanted; } // sin lista: que Ollama responda con su propio error
    if (wanted && hasModel(installed, wanted)) return wanted;
    const fallback = pickDefault(installed, db.ollamaBench());
    if (!fallback) throw new Error('Ollama no tiene modelos de chat instalados. Descarga uno (por ejemplo «ollama pull gemma3:4b») y prueba de nuevo.');
    if (wanted) log(taskId, 'info', `El modelo «${wanted}» no está instalado en este equipo: se usó «${fallback}». Puedes elegir otro en Sistema → Motores y modelos.`);
    return fallback;
  }

  /** Quién es el agente. Claude Code lo carga con --agent; a los demás motores se les escriben aquí sus instrucciones. */
  function personaPrompt(task, local = false) {
    const max = local ? PERSONA_LIMIT_LOCAL : PERSONA_LIMIT;
    const body = registry.agentInstructions?.(task.agent) ?? '';
    if (!body) return `Eres el agente "${task.agent}". Responde en español, conciso y directo.`;
    if (body.length > max) log(task.id, 'info', `Las instrucciones de «${task.agent}» son largas: este motor recibe los primeros ${max} caracteres.`);
    return [`Eres el agente "${task.agent}". Responde en español, conciso y directo. Trabaja según estas instrucciones de tu especialidad:`, body.slice(0, max),
      'Si mencionan herramientas que aquí no tienes, no finjas haberlas usado: di qué faltó comprobar. Si chocan con las reglas de la misión, mandan las de la misión.'].join('\n\n');
  }

  async function runOllama(task, routed) {
    const model = await ollamaModel(task.model || db.engineModels().ollama || routed, task.id); // misión > elección del motor > predeterminado
    patch(task.id, { used_model: model });
    const ctrl = new AbortController();
    procs.set(task.id, { kill: () => ctrl.abort() });
    const sys = personaPrompt(task, true);
    if (acts(task)) return runWithTools(task, sys, ctrl, (messages) => ollamaSend(model, messages, ctrl));
    const text = await ollamaSend(model, [{ role: 'system', content: sys }, { role: 'user', content: await buildPrompt(task) }], ctrl);
    log(task.id, 'text', text);
    return { result: text, cost: 0 };
  }

  async function ollamaSend(model, messages, ctrl) {
    const res = await fetchFn(`${config.ollamaUrl}/api/chat`, {
      method: 'POST',
      signal: ctrl.signal,
      body: JSON.stringify({ model, stream: true, messages }),
    }).catch((e) => { throw ctrl.signal.aborted || e.name === 'AbortError' ? e : new Error('Ollama no responde: enciende su servidor en Sistema → Motores y modelos (botón «Encender servidor»)'); });
    if (!res.ok) throw new Error(`Ollama respondió ${res.status}`);
    let text = '';
    let buf = '';
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        try { text += JSON.parse(line).message?.content ?? ''; } catch { /* línea parcial */ }
      }
    }
    return text;
  }

  /**
   * Motores que solo chatean, en una misión que actúa: la oficina les presta herramientas (archivos, comandos o el
   * servidor) con las mismas reglas que a Claude Code. Ver toolloop.js.
   */
  async function runWithTools(task, sys, ctrl, send) {
    const killers = [() => ctrl.abort()];
    procs.set(task.id, { kill: () => { for (const k of killers) try { k(); } catch { /* ya terminó */ } } });
    const live = infraLive(task);
    const root = live ? null : (await workdirFor(task)).cwd;
    const exec = live
      ? infraTools({ url: officeUrl(), taskId: task.id, token: issueInfraToken(task) })
      : localTools({ mode: task.mode, root, env: childEnv(), spawnFn, onKill: (k) => killers.push(k) });
    log(task.id, 'info', `Este motor trabaja con las herramientas de la oficina (${live ? 'comandos en el servidor, lo fuerte te lo pregunta' : task.mode === 'full' ? 'archivos y comandos en este equipo' : 'leer y editar archivos del proyecto'}).`);
    try {
      const result = await runToolLoop({
        system: sys, prompt: `${await buildPrompt(task)}\n\n${toolsPrompt(live ? 'infra' : task.mode, root)}`, send,
        exec: async (a) => { const r = await exec(a); if (a.herramienta === 'escribir') wrote(task.id, a.ruta); return r; }, // si falla lanza: solo cuenta lo escrito de verdad
        log: (kind, text) => log(task.id, kind, text), isCancelled: () => db.getTask(task.id).status !== 'running',
      });
      return { result, cost: 0 };
    } finally { if (live) endInfra(task.id); }
  }

  /** LM Studio: el modelo debe existir en ESTA computadora; si no, se usa el recomendado por la medición, uno ya cargado o el primero. */
  async function lmstudioModel(wanted, provider, taskId) {
    let list;
    try { list = await listLmStudio({ url: provider.baseUrl, fetchFn }); } catch { return wanted; } // sin lista: que LM Studio responda con su propio error
    if (!list.length) return wanted;
    if (wanted && hasModel(list, wanted)) return wanted;
    const best = db.engineBench('lmstudio')?.best;
    const pick = (best && hasModel(list, best) ? list.find((m) => m.name === best) : null) ?? list.find((m) => m.state === 'loaded') ?? list[0];
    if (wanted) log(taskId, 'info', `El modelo «${wanted}» no está en LM Studio: se usó «${pick.name}».`);
    return pick.name;
  }

  async function runProvider(task, engine) {
    const provider = providers[engine];
    if (!provider) throw new Error(`Proveedor "${engine}" no está activo (falta su clave en .env o está desactivado en Sistema)`);
    const ctrl = new AbortController();
    procs.set(task.id, { kill: () => ctrl.abort() });
    const sys = personaPrompt(task, provider.local || engine === 'lmstudio' || /^https?:\/\/(127\.0\.0\.1|localhost)/.test(provider.baseUrl ?? ''));
    let model = task.model || (engine === 'lmstudio' ? db.engineModels().lmstudio : '') || undefined; // sin elección: el modelo por defecto del proveedor
    if (engine === 'lmstudio') model = await lmstudioModel(model, provider, task.id);
    patch(task.id, { used_model: model || provider.model });
    const talk = (opts) => chat(provider, { model, system: sys, signal: ctrl.signal, fetchFn, ...opts }).catch((e) => {
      if (provider.local && !ctrl.signal.aborted && /fetch failed|ECONNREFUSED/i.test(`${e.message} ${e.cause?.code ?? ''}`)) throw new Error(`${provider.name === 'lmstudio' ? 'LM Studio' : provider.name} no responde: enciende su servidor en Sistema → Motores y modelos (botón «Encender servidor»)`);
      throw e;
    });
    if (acts(task)) {
      const used = { input: 0, output: 0 };
      const done = await runWithTools(task, sys, ctrl, async (messages) => {
        const out = await talk({ messages: messages.filter((m) => m.role !== 'system') }); // el system va aparte
        used.input += out.usage.input; used.output += out.usage.output;
        return out.text;
      });
      log(task.id, 'info', `${provider.name}: ${used.input} tokens de entrada, ${used.output} de salida en total (costo no calculado)`);
      return done;
    }
    const out = await talk({ prompt: await buildPrompt(task) });
    log(task.id, 'text', out.text);
    log(task.id, 'info', `${provider.name}/${out.model}: ${out.usage.input} tokens de entrada, ${out.usage.output} de salida (costo no calculado)`);
    return { result: out.text, cost: 0 };
  }

  function cancel(id) {
    const task = db.getTask(id);
    if (!task) return false;
    const wi = waiting.findIndex((w) => w.id === id);
    if (wi >= 0) waiting.splice(wi, 1);
    const waitingOn = consults.get(id);
    if (waitingOn) { consults.delete(id); carry.delete(id); for (const k of waitingOn.pending) cancel(k); } // cancelar al agente cancela las consultas que esperaba
    if (['queued', 'running'].includes(task.status)) {
      const snap = replySnaps.get(id);
      if (snap) { // cancelar una respuesta la deshace: la misión vuelve a su estado anterior y el mensaje queda para editarlo
        replySnaps.delete(id);
        for (const eid of snap.eventIds) db.deleteEvent(eid);
        patch(id, { status: snap.status, result: snap.result, error: snap.error, started_at: snap.started_at, finished_at: snap.finished_at });
        log(id, 'info', `Respuesta cancelada; puedes editarla y reenviarla: «${(task.reply_text ?? '').slice(0, 300)}»`);
      } else {
        patch(id, { status: 'backlog', finished_at: null }); // antes de matar, para que start() vea que fue cancelada
        log(id, 'info', 'Cancelada por el usuario');
      }
      db.audit('task.cancel', id);
      logger.warn(`#${id} cancelada`);
    }
    procs.get(id)?.kill();
    consultEnded(id); // si era una consulta que aún no había empezado, no hay proceso que avise al terminar
    pump(); // los dependientes de una tarea cancelada deben fallar
    return true;
  }

  function cancelAll() {
    const ids = new Set(waiting.map((w) => w.id));
    for (const t of db.listTasks()) if (t.status === 'running' || t.status === 'queued') ids.add(t.id);
    for (const id of ids) cancel(id);
    logger.warn(`Cancelación total: ${ids.size} tarea(s)`);
    return ids.size;
  }

  /** Motores locales con el servidor apagado (lo actualiza el monitor de index.js); Auto los esquiva. */
  let downEngines = [];
  const setDown = (list) => { downEngines = [...list]; };
  function setPaused(value) {
    paused = !!value;
    logger.warn(paused ? 'Cola en pausa: no se iniciarán tareas nuevas' : 'Cola reanudada');
    if (!paused) pump();
    return paused;
  }

  /** Foto del estado de la cola para el panel de sistema. */
  function snapshot() {
    const lim = limits();
    const tasks = db.listTasks();
    const waitReason = (w) => {
      const t = db.getTask(w.id);
      if (!t) return 'ya no existe';
      if (paused) return 'cola en pausa';
      if (depState(t) === 'wait') {
        const first = priorOf(t).map((d) => db.getTask(d)).find((d) => ['queued', 'running'].includes(d?.status));
        return t.parent_id && first ? `espera su turno en el equipo: va después de #${first.id} (${first.agent})` : 'espera sus dependencias';
      }
      const busy = serverBusy(db.getTask(w.id));
      if (busy) return `espera su turno: #${busy.id} (${busy.agent}) está trabajando en el servidor`;
      return hasRoom(w.engine) ? 'por iniciar' : `límite de concurrencia (${w.engine} ${active[w.engine] ?? 0}/${limitOf(w.engine)})`;
    };
    return {
      paused,
      off: db.disabledEngines(),
      active: { ...active },
      limit: lim,
      running: tasks.filter((t) => t.status === 'running').map((t) => ({ id: t.id, title: t.title, agent: t.agent, engine: t.engine, started_at: t.started_at })),
      waiting: waiting.map((w) => ({ id: w.id, engine: w.engine, title: db.getTask(w.id)?.title ?? '', reason: waitReason(w) })),
    };
  }

  return { saveDeliverable, setDown, down: () => [...downEngines], infraToken: (id) => infraTokens.get(id) ?? null, log, enqueue, reply, cancel, changes: changesOf, applyChanges, discardChanges, cancelAll, setPaused, snapshot, kick: pump, stats: () => ({ active: { ...active }, limit: limits(), waiting: waiting.length, paused, off: db.disabledEngines() }) };
}
