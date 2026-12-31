import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';
import { meetingStore } from './meetings.js';
import { DEFAULT_SPACE, SPACES, SPACE_IDS } from '../public/spaces.js';

export const STATUSES = ['backlog', 'queued', 'running', 'review', 'done', 'failed'];

export const DEFAULT_SETTINGS = {
  daily_budget_usd: 10, // 0 = sin límite. Con suscripción el costo es referencial, pero sirve de freno.
  task_budget_usd: 2, // tope por tarea (--max-budget-usd)
  task_timeout_min: 20,
  collab: 1, // 1 = los agentes pueden pedirse ayuda entre sí (cada consulta es una misión de solo lectura que gasta)
  // 1 = Directo: los agentes leen, escriben y te muestran contraseñas/tokens como cualquier texto (llegan al modelo y al registro).
  // 0 = Protegido: van a la bóveda y el agente los usa sin verlos ({{secreto:NOMBRE}}).
  secrets_direct: 1,
  max_claude: config.maxClaude, // concurrencia por motor (editable desde la web)
  max_ollama: config.maxOllama,
  max_api: config.maxApi,
  max_codex: 1,
  max_lmstudio: 1,
};
const LIMIT_KEYS = new Set(['max_claude', 'max_ollama', 'max_api', 'max_codex', 'max_lmstudio']);

const TASK_COLUMNS = ['title', 'description', 'project', 'agent', 'engine', 'mode', 'status', 'result', 'error',
  'cost_usd', 'started_at', 'finished_at', 'parent_id', 'depends_on', 'kind', 'schedule_id', 'model', 'reply_text', 'branch', 'worktree', 'base_sha', 'change_state', 'chain_fired', 'workdir', 'used_model', 'allow_all', 'recipe', 'chain', 'deleted_at', 'orch', 'autorun', 'step_opts'];

function addColumnIfMissing(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export function openDb(file = config.dbFile) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      project TEXT,
      agent TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'auto',
      mode TEXT NOT NULL DEFAULT 'read',
      status TEXT NOT NULL DEFAULT 'backlog',
      result TEXT,
      error TEXT,
      cost_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      ts TEXT NOT NULL DEFAULT (datetime('now')),
      kind TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, id);
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_att_task ON attachments(task_id, id);
    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha TEXT NOT NULL,
      turn INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_deliv_task ON deliverables(task_id, id);
    CREATE TABLE IF NOT EXISTS media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      ratio TEXT,
      seconds INTEGER,
      turn INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      model TEXT,
      est_usd REAL,
      cost_usd REAL,
      spent_before REAL NOT NULL DEFAULT 0,
      job_url TEXT,
      file_id INTEGER,
      error TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_media_task ON media(task_id, id);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      child_id INTEGER,
      from_agent TEXT NOT NULL,
      to_agent TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_msg_task ON messages(task_id, id);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL DEFAULT (datetime('now')),
      action TEXT NOT NULL,
      task_id INTEGER,
      detail TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      server TEXT NOT NULL,
      command TEXT NOT NULL,
      tier TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      critical INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT
    );
    CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      spec TEXT NOT NULL,
      project TEXT,
      agent TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'auto',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Migraciones aditivas sobre la versión de la Fase 1.
  addColumnIfMissing(db, 'tasks', 'parent_id', 'INTEGER');
  addColumnIfMissing(db, 'tasks', 'depends_on', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(db, 'tasks', 'kind', "TEXT NOT NULL DEFAULT 'task'");
  addColumnIfMissing(db, 'tasks', 'schedule_id', 'INTEGER');
  addColumnIfMissing(db, 'tasks', 'model', 'TEXT');
  addColumnIfMissing(db, 'tasks', 'branch', 'TEXT'); // misión que edita: rama y copia aislada donde trabaja
  addColumnIfMissing(db, 'tasks', 'worktree', 'TEXT');
  addColumnIfMissing(db, 'tasks', 'base_sha', 'TEXT');
  addColumnIfMissing(db, 'tasks', 'change_state', 'TEXT'); // pending | applied | discarded
  addColumnIfMissing(db, 'tasks', 'chain', "TEXT NOT NULL DEFAULT '[]'"); // agentes que revisan la misión al terminar
  addColumnIfMissing(db, 'tasks', 'chain_fired', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'tasks', 'review_of', 'INTEGER'); // esta misión revisa a la #review_of
  addColumnIfMissing(db, 'tasks', 'used_model', 'TEXT'); // modelo con el que corrió de verdad la última ejecución
  addColumnIfMissing(db, 'tasks', 'workdir', 'TEXT'); // carpeta nueva creada en Documentos para esta misión
  addColumnIfMissing(db, 'tasks', 'allow_all', 'INTEGER NOT NULL DEFAULT 0'); // «Permitir todo»: el agente ya no te pregunta en esta misión
  addColumnIfMissing(db, 'tasks', 'consult_of', 'INTEGER'); // misión creada porque la #consult_of pidió ayuda a este agente
  addColumnIfMissing(db, 'tasks', 'deleted_at', 'TEXT'); // papelera: la misión (con su chat) se puede restaurar hasta que se vacíe
  addColumnIfMissing(db, 'tasks', 'autorun', 'INTEGER'); // objetivo: lanzar el plan solo si ningún paso edita
  addColumnIfMissing(db, 'tasks', 'step_opts', 'TEXT'); // misión en equipo: motor y modelo de sus pasos, {engine, model}; en un paso: {after: pasos a los que espera, on: paso sobre cuyos cambios continúa}
  addColumnIfMissing(db, 'tasks', 'orch', 'TEXT'); // orquestación del objetivo: «synced:<skin>» (líder del mapa) o «custom» (super agentes); vacío = individual
  addColumnIfMissing(db, 'tasks', 'recipe', 'TEXT'); // modo de trabajo que actúa (fix, laravel, srv_pull…): «mode» guarda su permiso
  addColumnIfMissing(db, 'tasks', 'space', `TEXT NOT NULL DEFAULT '${DEFAULT_SPACE}'`); // modo de la oficina al que pertenece: sistemas | marketing
  addColumnIfMissing(db, 'schedules', 'space', `TEXT NOT NULL DEFAULT '${DEFAULT_SPACE}'`);
  addColumnIfMissing(db, 'schedules', 'mode', 'TEXT'); // rutina que era una misión: su modo y su modelo, para no perderlos al volver a misión
  addColumnIfMissing(db, 'schedules', 'model', 'TEXT');
  addColumnIfMissing(db, 'tasks', 'forked_from', 'INTEGER'); // copia de un chat: de qué misión salió
  addColumnIfMissing(db, 'tasks', 'reply_text', 'TEXT'); // respuesta del usuario en vuelo (o cancelada, lista para editar)

  db.exec("UPDATE approvals SET status='expired', decided_at=datetime('now') WHERE status='pending'"); // al reiniciar nadie sigue esperando
  // Una tarea que quedó "running"/"queued" en un reinicio ya no tiene proceso: se marca fallida.
  db.exec(`UPDATE tasks SET status='failed', error='Interrumpida por reinicio del servidor',
           finished_at=datetime('now') WHERE status IN ('running','queued')`);

  const q = {
    get: db.prepare('SELECT * FROM tasks WHERE id = ?'),
    list: db.prepare('SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY id DESC'),
    children: db.prepare('SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY id'),
    allChildren: db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY id'),
    trash: db.prepare(`SELECT t.id, t.title, t.agent, t.project, t.status, t.kind, t.deleted_at, t.created_at,
                          (SELECT COUNT(*) FROM tasks k WHERE k.parent_id = t.id AND k.deleted_at = t.deleted_at) AS steps,
                          (SELECT COUNT(*) FROM events e WHERE e.task_id = t.id AND e.kind = 'user') AS replies
                        FROM tasks t WHERE t.deleted_at IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = t.parent_id AND p.deleted_at = t.deleted_at)
                        ORDER BY t.deleted_at DESC, t.id DESC`),
    trashOlder: db.prepare("SELECT id FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', ?) ORDER BY id DESC"),
    setDeleted: db.prepare('UPDATE tasks SET deleted_at = ? WHERE id = ?'),
    restoreBatch: db.prepare('UPDATE tasks SET deleted_at = NULL WHERE deleted_at = ? AND (id = ? OR parent_id = ?) RETURNING id'),
    del: db.prepare('DELETE FROM tasks WHERE id = ?'),
    addMsg: db.prepare('INSERT INTO messages (task_id, child_id, from_agent, to_agent, kind, text) VALUES (?, ?, ?, ?, ?, ?) RETURNING *'),
    msgs: db.prepare('SELECT * FROM (SELECT * FROM messages WHERE task_id NOT IN (SELECT id FROM tasks WHERE deleted_at IS NOT NULL) ORDER BY id DESC LIMIT ?) ORDER BY id'),
    taskMsgs: db.prepare('SELECT * FROM messages WHERE task_id = ? OR child_id = ? ORDER BY id'),
    linkMsg: db.prepare('UPDATE messages SET child_id = ? WHERE id = ? RETURNING *'),
    delMsgs: db.prepare('DELETE FROM messages WHERE task_id = ? OR child_id = ?'),
    atts: db.prepare('SELECT * FROM attachments WHERE task_id = ? ORDER BY id'),
    att: db.prepare('SELECT * FROM attachments WHERE id = ?'),
    addAtt: db.prepare('INSERT INTO attachments (task_id, name, mime, size) VALUES (?, ?, ?, ?) RETURNING *'),
    delAtt: db.prepare('DELETE FROM attachments WHERE id = ?'),
    delivs: db.prepare('SELECT * FROM deliverables WHERE task_id = ? ORDER BY id'),
    deliv: db.prepare('SELECT * FROM deliverables WHERE id = ?'),
    lastDeliv: db.prepare('SELECT * FROM deliverables WHERE task_id = ? AND name = ? ORDER BY id DESC LIMIT 1'),
    addDeliv: db.prepare('INSERT INTO deliverables (task_id, name, mime, size, sha, turn, version) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *'),
    delDeliv: db.prepare('DELETE FROM deliverables WHERE id = ?'),
    library: db.prepare(`SELECT d.id, d.task_id, d.name, d.mime, d.size, d.turn, d.version, d.created_at, t.title, t.agent, t.space, t.project
                          FROM deliverables d JOIN tasks t ON t.id = d.task_id WHERE t.deleted_at IS NULL ORDER BY d.id DESC LIMIT ?`),
    addEvent: db.prepare('INSERT INTO events (task_id, kind, text) VALUES (?, ?, ?) RETURNING *'),
    events: db.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id'),
    userHistory: db.prepare(`SELECT text, MAX(id) AS last FROM events WHERE kind = 'user' GROUP BY text ORDER BY last DESC LIMIT ?`),
    delEvent: db.prepare('DELETE FROM events WHERE id = ?'),
    costToday: db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS c FROM tasks WHERE date(finished_at, 'localtime') = date('now', 'localtime')`),
    costByAgent: db.prepare(`SELECT agent, COUNT(*) AS tasks, ROUND(SUM(cost_usd), 4) AS cost_usd FROM tasks
                             WHERE finished_at IS NOT NULL GROUP BY agent ORDER BY cost_usd DESC, tasks DESC`),
    costByDay: db.prepare(`SELECT date(finished_at, 'localtime') AS day, ROUND(SUM(cost_usd), 4) AS cost_usd, COUNT(*) AS tasks
                           FROM tasks WHERE finished_at IS NOT NULL GROUP BY day ORDER BY day DESC LIMIT 14`),
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    finishedToday: db.prepare(`SELECT engine, status, COUNT(*) AS n, ROUND(SUM(cost_usd), 4) AS cost,
                               AVG((julianday(finished_at) - julianday(started_at)) * 86400) AS avg_s
                               FROM tasks WHERE finished_at IS NOT NULL AND date(finished_at, 'localtime') = date('now', 'localtime')
                               GROUP BY engine, status`),
    recentFailures: db.prepare(`SELECT id, title, agent, engine, error, finished_at FROM tasks WHERE status = 'failed' AND deleted_at IS NULL ORDER BY id DESC LIMIT ?`),
    byStatus: db.prepare('SELECT status, COUNT(*) AS n FROM tasks WHERE deleted_at IS NULL GROUP BY status'),
    setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    addAudit: db.prepare('INSERT INTO audit (action, task_id, detail) VALUES (?, ?, ?)'),
    audit: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?'),
    schedules: db.prepare('SELECT * FROM schedules ORDER BY id'),
    schedule: db.prepare('SELECT * FROM schedules WHERE id = ?'),
    delSchedule: db.prepare('DELETE FROM schedules WHERE id = ?'),
  };

  const parseTask = (t) => (t ? { ...t, depends_on: JSON.parse(t.depends_on || '[]'), chain: JSON.parse(t.chain || '[]') } : t);

  return {
    raw: db,
    createTask(t) {
      const origin = t.parent_id ?? t.review_of ?? t.consult_of; // pasos, revisiones y consultas siguen en el modo de su misión
      const space = t.space ?? (origin ? q.get.get(origin)?.space : null) ?? this.spaces().active;
      const row = db.prepare(`INSERT INTO tasks (title, description, project, agent, engine, mode, parent_id, depends_on, kind, schedule_id, model, chain, review_of, consult_of, recipe, orch, space)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
        .get(t.title, t.description ?? '', t.project ?? null, t.agent, t.engine ?? 'auto', t.mode ?? 'read',
          t.parent_id ?? null, JSON.stringify(t.depends_on ?? []), t.kind ?? 'task', t.schedule_id ?? null, t.model ?? null,
          JSON.stringify(t.chain ?? []), t.review_of ?? null, t.consult_of ?? null, t.recipe ?? null, t.orch ?? null, space);
      return parseTask(row);
    },
    /** Permisos que pide el agente en modo infraestructura (comandos fuertes). */
    createApproval: (a) => db.prepare('INSERT INTO approvals (task_id, server, command, tier, reason, critical) VALUES (?, ?, ?, ?, ?, ?) RETURNING *')
      .get(a.task_id, a.server, String(a.command).slice(0, 2000), a.tier, a.reason ?? '', a.critical ? 1 : 0),
    getApproval: (id) => db.prepare('SELECT * FROM approvals WHERE id = ?').get(id),
    pendingApprovals: () => db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY id").all(),
    approvalsOf: (taskId) => db.prepare('SELECT * FROM approvals WHERE task_id = ? ORDER BY id').all(taskId),
    decideApproval: (id, status) => db.prepare("UPDATE approvals SET status = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending' RETURNING *").get(status, id),
    getTask: (id) => parseTask(q.get.get(id)),
    listTasks: () => q.list.all().map(parseTask),
    children: (id) => q.children.all(id).map(parseTask),
    deleteTask: (id) => { q.delMsgs.run(id, id); return q.del.run(id).changes > 0; },
    allChildren: (id) => q.allChildren.all(id).map(parseTask),
    /** Papelera: marca la misión y sus pasos con la misma hora (así se restauran juntos). */
    trashTask: (id, ids = [id]) => { const at = new Date().toISOString().replace('T', ' ').slice(0, 19); for (const x of ids) q.setDeleted.run(at, x); return at; },
    trashList: () => q.trash.all(),
    /** Devuelve la misión y los pasos que se borraron con ella; los ids restaurados. */
    restoreTask: (id) => { const t = q.get.get(id); return t?.deleted_at ? q.restoreBatch.all(t.deleted_at, id, id).map((r) => r.id) : []; },
    /** Misiones en la papelera desde hace más de `days` días (para vaciarla sola). */
    trashOlderThan: (days) => q.trashOlder.all(`-${Math.max(0, Number(days) || 0)} days`).map((r) => r.id),
    /** Mensajes entre agentes (consultas y respuestas). */
    addMessage: (m) => q.addMsg.get(m.task_id, m.child_id ?? null, m.from_agent, m.to_agent, m.kind, String(m.text ?? '').slice(0, 6000)),
    linkMessage: (id, childId) => q.linkMsg.get(childId, id),
    messages: (limit = 100) => q.msgs.all(limit),
    taskMessages: (id) => q.taskMsgs.all(id, id),
    attachments: (taskId) => q.atts.all(taskId),
    getAttachment: (id) => q.att.get(id),
    addAttachment: (taskId, name, mime, size) => q.addAtt.get(taskId, name, mime, size),
    deleteAttachment: (id) => q.delAtt.run(id).changes > 0,
    /** Archivos que entregó el agente (cada versión es una fila; `turn` = número de respuesta a la que pertenece). */
    deliverables: (taskId) => q.delivs.all(taskId),
    getDeliverable: (id) => q.deliv.get(id),
    lastDeliverable: (taskId, name) => q.lastDeliv.get(taskId, name) ?? null,
    addDeliverable: (d) => q.addDeliv.get(d.task_id, d.name, d.mime, d.size, d.sha, d.turn ?? 0, d.version ?? 1),
    deleteDeliverable: (id) => q.delDeliv.run(id).changes > 0,
    library: (limit = 1000) => q.library.all(limit),
    /** Imágenes y videos pedidos por los agentes (pending | running | done | failed). */
    media: {
      get: (id) => db.prepare('SELECT * FROM media WHERE id = ?').get(id) ?? null,
      ofTask: (id) => db.prepare('SELECT * FROM media WHERE task_id = ? ORDER BY id').all(id),
      running: () => db.prepare("SELECT * FROM media WHERE status = 'running'").all(),
      add: (m) => db.prepare('INSERT INTO media (task_id, kind, name, prompt, ratio, seconds, turn) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *').get(m.task_id, m.kind, m.name, m.prompt, m.ratio, m.seconds, m.turn),
      dropPending: (taskId, name) => db.prepare("UPDATE media SET hidden = 1 WHERE task_id = ? AND name = ? AND status IN ('pending', 'failed')").run(taskId, name),
      update(id, patch) { const k = Object.keys(patch); db.prepare(`UPDATE media SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(patch), id); }, // las columnas las pone server/media.js, nunca el cliente
      /** Gastado hoy, contando lo que está en curso por su precio aproximado. */
      spentToday: () => db.prepare("SELECT COALESCE(SUM(spent_before + CASE WHEN status = 'running' THEN COALESCE(est_usd, 0) ELSE COALESCE(cost_usd, 0) END), 0) AS c FROM media WHERE date(started_at, 'localtime') = date('now', 'localtime')").get().c,
    },
    jsonSetting(key) { try { const v = JSON.parse(q.getSetting.get(key)?.value ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } },
    mediaSettings() { return this.jsonSetting('media'); },
    setMediaSettings(v) { q.setSetting.run('media', JSON.stringify(v)); },
    backupSettings() { return this.jsonSetting('backup'); },
    setBackupSettings(v) { q.setSetting.run('backup', JSON.stringify(v)); },
    events: (id) => q.events.all(id),
    /** Lo que escribiste a los agentes (de todas las misiones), el más reciente primero y sin repetidos: para recuperarlo con ↑. */
    userHistory: (limit = 100) => q.userHistory.all(limit).map((r) => r.text),
    deleteEvent: (id) => q.delEvent.run(id).changes > 0,
    /** Borra un secreto de todo lo guardado (registro, misiones, mensajes, auditoría, aprobaciones): queda su marcador. */
    scrubSecret(value, replacement) {
      if (typeof value !== 'string' || value.length < 4) return 0;
      let n = 0;
      const cols = { events: ['text'], tasks: ['title', 'description', 'result', 'error', ...(TASK_COLUMNS.includes('reply_text') ? ['reply_text'] : [])], messages: ['text'], audit: ['detail'], approvals: ['command'] };
      for (const [table, list] of Object.entries(cols)) {
        for (const c of list) n += db.prepare(`UPDATE ${table} SET ${c} = replace(${c}, ?, ?) WHERE instr(${c}, ?) > 0`).run(value, replacement, value).changes;
      }
      return n;
    },
    addEvent: (id, kind, text) => q.addEvent.get(id, kind, String(text).slice(0, 20000)),
    /** Otra misión con la misma conversación, para seguir por otro camino sin tocar la original. */
    forkTask(id) {
      const src = q.get.get(id);
      const base = `${src.title.replace(/ \(copia( \d+)?\)$/, '')} (copia`;
      let title = `${base})`;
      for (let i = 2; db.prepare('SELECT 1 FROM tasks WHERE title = ? AND deleted_at IS NULL').get(title); i++) title = `${base} ${i})`;
      const row = db.prepare(`INSERT INTO tasks (title, description, project, agent, engine, mode, recipe, model, used_model, chain, space, result, workdir, created_at, finished_at, status, forked_from)
        SELECT ?, description, project, agent, engine, mode, recipe, model, used_model, chain, space, result, workdir, created_at, finished_at,
               CASE WHEN result IS NULL OR result = '' THEN 'backlog' ELSE 'review' END, id FROM tasks WHERE id = ? RETURNING id`).get(title, id);
      const cols = db.prepare('PRAGMA table_info(events)').all().map((c) => c.name).filter((c) => c !== 'id' && c !== 'task_id').join(', ');
      db.prepare(`INSERT INTO events (task_id, ${cols}) SELECT ?, ${cols} FROM events WHERE task_id = ? ORDER BY id`).run(row.id, id);
      return parseTask(q.get.get(row.id));
    },
    /** Actualiza solo columnas conocidas; evita SQL dinámico con claves externas. */
    updateTask(id, patch) {
      const keys = Object.keys(patch).filter((k) => TASK_COLUMNS.includes(k));
      if (!keys.length) return parseTask(q.get.get(id));
      const sets = keys.map((k) => `${k} = ?`).join(', ');
      const vals = keys.map((k) => (k === 'depends_on' || k === 'chain' ? JSON.stringify(patch[k]) : patch[k]));
      return parseTask(db.prepare(`UPDATE tasks SET ${sets}, updated_at = datetime('now') WHERE id = ? RETURNING *`).get(...vals, id));
    },

    costToday: () => q.costToday.get().c,
    /** Resumen de hoy: totales, tasa de éxito, duración media y desglose por motor. */
    activityToday() {
      const rows = q.finishedToday.all();
      const ok = rows.filter((r) => r.status !== 'failed');
      const total = rows.reduce((a, r) => a + r.n, 0);
      const done = ok.reduce((a, r) => a + r.n, 0);
      const timed = rows.filter((r) => r.avg_s != null && r.avg_s >= 0);
      const timedN = timed.reduce((a, r) => a + r.n, 0);
      const avg = timedN ? timed.reduce((a, r) => a + r.avg_s * r.n, 0) / timedN : null;
      const byEngine = {};
      for (const r of rows) {
        const e = (byEngine[r.engine] ??= { engine: r.engine, ok: 0, failed: 0, cost_usd: 0 });
        if (r.status === 'failed') e.failed += r.n; else e.ok += r.n;
        e.cost_usd += r.cost ?? 0;
      }
      return { total, ok: done, failed: total - done, successRate: total ? done / total : null, avgSeconds: avg, byEngine: Object.values(byEngine) };
    },
    recentFailures: (limit = 10) => q.recentFailures.all(limit),
    countsByStatus: () => Object.fromEntries(q.byStatus.all().map((r) => [r.status, r.n])),
    costByAgent: () => q.costByAgent.all(),
    costByDay: () => q.costByDay.all(),

    settings() {
      const out = { ...DEFAULT_SETTINGS };
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        const row = q.getSetting.get(k);
        if (row) out[k] = Number(row.value);
      }
      return out;
    },
    setSettings(patch) {
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in DEFAULT_SETTINGS)) continue;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new Error(`Valor inválido para ${k}`);
        if (LIMIT_KEYS.has(k) && !(Number.isInteger(n) && n >= 1 && n <= 16)) throw new Error(`${k} debe ser un entero entre 1 y 16`);
        if (k === 'secrets_direct' && n !== 0 && n !== 1) throw new Error('secrets_direct debe ser 0 o 1');
        if (k === 'task_timeout_min' && n <= 0) throw new Error('El tiempo máximo por tarea debe ser mayor que 0'); // 0 mataría cada misión al empezar
        q.setSetting.run(k, String(n));
      }
      return this.settings();
    },

    /** Proveedores en internet que el usuario apagó (la clave se conserva en .env). */
    disabledProviders() {
      try { const v = JSON.parse(q.getSetting.get('providers_off')?.value ?? '[]'); return Array.isArray(v) ? v.filter((n) => typeof n === 'string') : []; } catch { return []; }
    },
    /** Modelo predeterminado que el usuario eligió por motor ('' = el predeterminado de ese motor): claude, codex, ollama, lmstudio. */
    engineModels() {
      let v = {};
      try { v = JSON.parse(q.getSetting.get('engine_models')?.value ?? '{}'); } catch { /* ajuste dañado: todo predeterminado */ }
      return { claude: String(v.claude ?? ''), codex: String(v.codex ?? ''), ollama: String(v.ollama ?? ''), lmstudio: String(v.lmstudio ?? '') };
    },
    setEngineModel(engine, model) {
      const cur = this.engineModels();
      cur[engine] = model;
      q.setSetting.run('engine_models', JSON.stringify(cur));
      return cur;
    },
    /** Modos de la oficina: { enabled: [ids], active }. Siempre hay al menos uno encendido y el activo es uno de ellos. */
    spaces() {
      let v = {};
      try { v = JSON.parse(q.getSetting.get('spaces')?.value ?? '{}') ?? {}; } catch { /* ajuste dañado: ambos encendidos */ }
      const list = Array.isArray(v.enabled) ? SPACE_IDS.filter((s) => v.enabled.includes(s)) : [];
      const enabled = list.length ? list : [...SPACE_IDS];
      return { enabled, active: enabled.includes(v.active) ? v.active : enabled[0] };
    },
    /** Cambia el modo activo y/o enciende o apaga modos: { active?, enabled?: { [modo]: boolean } }. */
    setSpaces({ active, enabled = {} } = {}) {
      const cur = this.spaces();
      const on = new Set(cur.enabled);
      for (const [s, v] of Object.entries(enabled ?? {})) {
        if (!Object.hasOwn(SPACES, s) || typeof v !== 'boolean') throw new Error('Modo de oficina inválido');
        if (v) on.add(s); else on.delete(s);
      }
      if (!on.size) throw new Error('Debe quedar al menos un modo encendido');
      if (active !== undefined && !Object.hasOwn(SPACES, active)) throw new Error('Modo de oficina inválido');
      if (active !== undefined && !on.has(active)) throw new Error(`El modo ${SPACES[active].label} está apagado: enciéndelo primero`);
      const next = { enabled: SPACE_IDS.filter((s) => on.has(s)), active: active ?? cur.active };
      if (!on.has(next.active)) next.active = next.enabled[0];
      q.setSetting.run('spaces', JSON.stringify(next));
      return next;
    },
    /** Agentes que la oficina creó sobre la marcha en un modo distinto de sistemas: { nombre: modo }. */
    agentSpaces() {
      try { const v = JSON.parse(q.getSetting.get('agent_spaces')?.value ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
    },
    setAgentSpace(name, space) { q.setSetting.run('agent_spaces', JSON.stringify({ ...this.agentSpaces(), [name]: space })); },
    /** Celulares vinculados al bot de Telegram: [{ id, name, at }]. */
    telegramChats() {
      try { const v = JSON.parse(q.getSetting.get('telegram_chats')?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    },
    setTelegramChats(chats) { q.setSetting.run('telegram_chats', JSON.stringify(chats)); },
    /** ¿Se puede editar y aplicar cambios desde Telegram? Encendido salvo que lo apagues. */
    telegramEdit: () => q.getSetting.get('telegram_edit')?.value !== '0',
    setTelegramEdit(on) { q.setSetting.run('telegram_edit', on ? '1' : '0'); },
    /** Agentes de marketing ya creados alguna vez: si borras uno, no vuelve a aparecer solo. */
    installedAgents() {
      try { const v = JSON.parse(q.getSetting.get('space_agents_installed')?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    },
    setInstalledAgents(names) { q.setSetting.run('space_agents_installed', JSON.stringify([...new Set([...this.installedAgents(), ...names])])); },
    /** Modo de orquestación elegido: individual (por defecto), synced o custom. */
    orchestration() {
      const v = q.getSetting.get('orchestration')?.value;
      return v === 'synced' || v === 'custom' ? v : 'individual';
    },
    setOrchestration(mode) { q.setSetting.run('orchestration', mode); return mode; },
    /** Última medición de modelos de Ollama en ESTA computadora: { at, results, best, free_gb } o null. */
    ollamaBench() { return this.engineBench('ollama'); },
    setOllamaBench(bench) { this.setEngineBench('ollama', bench); },
    /** Última medición de un motor local con lista de modelos: 'ollama' o 'lmstudio'. */
    engineBench(engine) {
      try { return JSON.parse(q.getSetting.get(`${engine}_bench`)?.value ?? 'null'); } catch { return null; }
    },
    /** Servidores de infraestructura (sin contraseñas ni claves): nombre, host, usuario, puerto, entorno y notas. */
    servers() {
      try { const v = JSON.parse(q.getSetting.get('servers')?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    },
    setServers(list) { q.setSetting.run('servers', JSON.stringify(list)); },
    folders() {
      try { const v = JSON.parse(q.getSetting.get('folders')?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
    },
    setFolders(list) { q.setSetting.run('folders', JSON.stringify(list)); },
    setEngineBench(engine, bench) { q.setSetting.run(`${engine}_bench`, JSON.stringify(bench)); },
    /** Modelo que usó la última ejecución sin elección manual: así se sabe cuál es «el predeterminado» de la sesión. */
    defaultSeen() {
      try { const v = JSON.parse(q.getSetting.get('default_seen')?.value ?? '{}'); return { claude: v.claude ?? null, codex: v.codex ?? null }; } catch { return { claude: null, codex: null }; }
    },
    setDefaultSeen(engine, model) {
      q.setSetting.run('default_seen', JSON.stringify({ ...this.defaultSeen(), [engine]: model }));
    },
    /** Motores locales que el usuario apagó: 'claude', 'ollama' y/o 'codex'. */
    disabledEngines() {
      try { const v = JSON.parse(q.getSetting.get('engines_off')?.value ?? '[]'); return Array.isArray(v) ? v.filter((n) => n === 'claude' || n === 'ollama' || n === 'codex') : []; } catch { return []; }
    },
    setEngineEnabled(name, enabled) {
      const off = new Set(this.disabledEngines());
      if (enabled) off.delete(name); else off.add(name);
      q.setSetting.run('engines_off', JSON.stringify([...off].sort()));
      return [...off];
    },
    setProviderEnabled(name, enabled) {
      const off = new Set(this.disabledProviders());
      if (enabled) off.delete(name); else off.add(name);
      q.setSetting.run('providers_off', JSON.stringify([...off].sort()));
      return [...off];
    },

    audit: (action, taskId = null, detail = '') => { q.addAudit.run(action, taskId, String(detail).slice(0, 2000)); },
    auditLog: (limit = 100) => q.audit.all(limit),

    schedules: () => q.schedules.all().map((s) => ({ ...s, spec: JSON.parse(s.spec), enabled: !!s.enabled })),
    getSchedule: (id) => { const s = q.schedule.get(id); return s ? { ...s, spec: JSON.parse(s.spec), enabled: !!s.enabled } : null; },
    createSchedule(s) {
      const row = db.prepare(`INSERT INTO schedules (name, spec, project, agent, engine, title, description, last_run, space, mode, model)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .get(s.name, JSON.stringify(s.spec), s.project ?? null, s.agent, s.engine ?? 'auto', s.title, s.description ?? '', s.last_run ?? new Date().toISOString(), s.space ?? this.spaces().active, s.mode ?? null, s.model ?? null);
      return this.getSchedule(row.id);
    },
    updateSchedule(id, patch) {
      const sets = [];
      const vals = [];
      for (const k of ['name', 'enabled', 'last_run', 'project', 'agent', 'title', 'description']) {
        if (k in patch) { sets.push(`${k} = ?`); vals.push(k === 'enabled' ? (patch[k] ? 1 : 0) : patch[k]); }
      }
      if ('spec' in patch) { sets.push('spec = ?'); vals.push(JSON.stringify(patch.spec)); }
      if (sets.length) db.prepare(`UPDATE schedules SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
      return this.getSchedule(id);
    },
    deleteSchedule: (id) => q.delSchedule.run(id).changes > 0,

    meetings: meetingStore(db),
  };
}
