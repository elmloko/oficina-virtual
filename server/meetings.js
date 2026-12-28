// Reuniones: recibe el audio del micrófono, lo guarda, lo pasa al proceso de voz y anota quién dijo qué. Con el texto se hacen las
// notas (resumen, tareas…). Todo queda en este equipo (audio, texto y huella numérica de cada frase) y se borra con la reunión.
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { serverDir } from './office-ctl.js';
import { assignLive, lineSource, namedVoices, recognize, regroup, sources } from './voices.js';
import { cleanTasks, KINDS, makeNotes } from './meeting-notes.js';
import { answer, searchMeetings } from './meeting-chat.js';

export const RATE = 16000;
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024; // ~2 minutos por envío (lo normal es 1 segundo)
export const MAX_SPEAKERS = 12;
const IDLE_MS = 2 * 60_000;

const fail = (status, message) => Object.assign(new Error(message), { status });
const AUTO_TITLE = /^Reunión del \d/; // el que se pone solo: las notas pueden cambiarlo por uno que diga de qué trató
const cleanText = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** En Linux (Docker) las bibliotecas nativas se buscan por LD_LIBRARY_PATH; en Windows las encuentra solo. */
function workerEnv() {
  if (process.platform !== 'linux') return process.env;
  try {
    const lib = dirname(createRequire(import.meta.url).resolve(`sherpa-onnx-linux-${process.arch}/package.json`));
    return { ...process.env, LD_LIBRARY_PATH: [lib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter) };
  } catch { return process.env; }
}
const forkWorker = (dir) => fork(join(serverDir, 'voice-worker.js'), [dir], { serialization: 'advanced', env: workerEnv(), stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });

export function createMeetings({ store, models, modelsDir, audio: files, engines = () => [], askFor, broadcast = () => {}, logger, workerFn = forkWorker, idleMs = IDLE_MS }) {
  let worker = null; let idle = null;
  const live = new Map(); // reunión → { next: muestras recibidas, marks: origen del sonido cada 100 ms }
  const flushing = new Map(); // reunión → { promise, resolve }
  const noting = new Map(); // reunión → { running, error } de las notas
  const feeding = new Map(); // reunión importándose → avisa cuando el proceso de voz terminó el trozo
  const known = new Map(); // reunión → personas con nombre y su huella (se calcula al pedirla y se olvida al cambiar)
  const chats = new Map(); // alcance → { running, error, failed } de la pregunta en curso

  const info = (m) => m && { ...m, audio_bytes: files.bytes(m.id), noting: !!noting.get(m.id)?.running, notes_error: noting.get(m.id)?.error ?? null };
  const view = (id) => {
    const m = info(store.get(id));
    if (!m) return m;
    const lines = store.lines(id);
    return { ...m, suggest: suggest(m, lines), lines: lines.map(({ emb, ...l }) => l) };
  };
  /** Nombres que se proponen para las voces sin nombre: { hablante: { name, by: 'voz' | 'texto' } }. Nunca se ponen solos. */
  function suggest(m, lines) {
    const others = store.list().filter((x) => x.id !== m.id && Object.keys(x.names).length).flatMap((x) => {
      if (!known.has(x.id)) known.set(x.id, namedVoices(x.names, store.lines(x.id)));
      return known.get(x.id);
    });
    const out = {}; const taken = new Set(Object.values(m.names)); const there = new Set(lines.map((l) => l.speaker));
    const add = (names, by) => { for (const [n, name] of Object.entries(names ?? {})) if (there.has(Number(n)) && !m.names[n] && !out[n] && !taken.has(name)) { out[n] = { name, by }; taken.add(name); } };
    add(recognize(m.names, lines, others), 'voz');
    add(m.digest?.nombres, 'texto');
    return out;
  }
  const need = (id) => store.get(id) ?? (() => { throw fail(404, 'No existe esa reunión'); })();
  const changed = (id) => { known.delete(id); broadcast({ type: 'meeting', meeting: info(store.get(id)) }); };

  function rest() { // sin reuniones en curso se cierra el proceso y se libera la memoria
    clearTimeout(idle);
    idle = setTimeout(() => { worker?.kill(); }, idleMs);
    idle.unref?.();
  }
  function getWorker() {
    if (worker) return worker;
    if (!models.status().ready) throw fail(409, 'Faltan los modelos de voz: descárgalos primero');
    const w = workerFn(modelsDir);
    worker = w;
    let tail = '';
    w.stderr?.on('data', (d) => { tail = (tail + d).slice(-1000); });
    w.on('message', (m) => {
      if (m.type === 'lines') return addLines(m.id, m.lines);
      if (m.type === 'partial') return live.has(m.id) ? broadcast({ type: 'meeting-partial', id: m.id, text: m.text }) : undefined;
      if (m.type === 'fed') return feeding.get(m.id)?.();
      if (m.type === 'flushed') return flushing.get(m.id)?.resolve();
      if (m.type === 'error') logger?.warn(`Reunión: ${m.error}`);
    });
    const gone = (why) => {
      if (worker !== w) return;
      worker = null; clearTimeout(idle);
      if (live.size || flushing.size) { logger?.warn(`Reunión: el proceso de voz se cerró (${why}) ${tail.trim()}`); broadcast({ type: 'meeting-error', error: 'El proceso de voz se cerró; se vuelve a abrir solo con el siguiente audio' }); }
      for (const f of flushing.values()) f.resolve();
      for (const ok of feeding.values()) ok(fail(503, 'El proceso de voz se cerró mientras leía el archivo'));
    };
    w.on('error', (e) => gone(e.message));
    w.on('exit', (code) => gone(`código ${code}`));
    return w;
  }

  function addLines(id, lines) {
    if (!store.get(id)) return; // borrada mientras se transcribía
    const known = store.lines(id);
    for (const raw of lines) {
      const l = { ...raw, src: lineSource(live.get(id)?.marks, raw.start, raw.end) };
      const { emb, ...line } = store.addLine(id, { ...l, speaker: assignLive(l, known, store.get(id).expected) });
      known.push({ ...line, emb });
      broadcast({ type: 'meeting-line', id, line });
    }
  }

  /** Vuelve a separar las voces de toda la reunión; `count` = cuántas personas había (opcional). */
  function recount(id, count = null) {
    need(id);
    if (count != null && (!Number.isInteger(count) || count < 1 || count > MAX_SPEAKERS)) throw fail(400, `Indica entre 1 y ${MAX_SPEAKERS} personas`);
    const lines = store.lines(id);
    const speakers = regroup(lines, { count });
    lines.forEach((l, i) => { if (l.speaker !== speakers[i]) store.updateLine(l.id, { speaker: speakers[i] }); });
    changed(id);
    return view(id);
  }

  /** Reuniones de un alcance: 'all', 'm:<id>' o 'f:<carpeta>'. */
  function inScope(scope) {
    const s = String(scope ?? '');
    const found = store.list().filter((m) => m.line_count && (s === 'all' || s === `m:${m.id}` || (m.folder && s === `f:${m.folder}`)));
    if (!found.length) throw fail(404, 'No hay reuniones con texto ahí');
    return found.map((m) => ({ ...m, lines: store.textLines(m.id) }));
  }
  const chatView = (scope) => { const c = chats.get(scope); return { scope, messages: store.chat(scope), asking: c?.running ? c.question : null, error: c?.error ?? null, failed: c?.failed ?? null }; };

  return {
    list: () => store.list(),
    /** ¿Entra audio ahora mismo? (una reunión abandonada sin terminar deja de contar al minuto) */
    recording: () => [...live.values()].some((s) => Date.now() - s.at < 60_000),
    search: (q) => searchMeetings(store.list().map((m) => ({ ...m, lines: store.textLines(m.id) })), cleanText(q, 200)),
    chat: (scope) => chatView(String(scope ?? '')),
    clearChat(scope) {
      if (chats.get(scope)?.running) throw fail(409, 'Espera a que termine la respuesta');
      store.clearChat(scope); chats.delete(scope);
      return chatView(scope);
    },
    /** Pregunta en segundo plano; al terminar se avisa por WebSocket. Si falla no queda guardada (se devuelve para reintentar). */
    ask(scope, question, engine) {
      const q = String(question ?? '').trim();
      if (!q) throw fail(400, 'Escribe una pregunta');
      if (q.length > 2000) throw fail(400, 'La pregunta es demasiado larga (máx. 2000 caracteres)');
      const e = engines().find((x) => x.id === engine);
      if (!e) throw fail(400, 'Ese motor no está disponible');
      if (chats.get(scope)?.running) throw fail(409, 'Espera a que termine la respuesta anterior');
      const meetings = inScope(scope);
      const job = { running: true, question: q, error: null, failed: null };
      chats.set(scope, job);
      job.promise = answer({ meetings, question: q, history: store.chat(scope), ask: askFor(engine), kind: e.kind })
        .then(({ text, partial }) => {
          if (scope.startsWith('m:') && !store.get(Number(scope.slice(2)))) return; // borrada mientras tanto
          store.addChat(scope, 'user', q);
          store.addChat(scope, 'answer', partial ? `${text}\n\n_No cabía todo: se usaron las notas y los fragmentos más relacionados._` : text);
        })
        .catch((err) => { job.error = err.message; job.failed = q; logger?.warn(`Reunión: no se pudo responder: ${err.message}`); })
        .finally(() => { job.running = false; broadcast({ type: 'meeting-chat', scope }); });
      return chatView(scope);
    },
    get(id) { need(id); return view(id); },
    create(title) {
      const m = store.create(cleanText(title, 120) || `Reunión del ${new Date().toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })}`);
      changed(m.id);
      return view(m.id);
    },
    /** Abre el proceso de voz por adelantado, para que la primera frase no espere a que cargue. */
    warm() { getWorker(); if (!live.size) rest(); },

    /** Un trozo de un archivo importado: responde cuando ya está transcrito, para que quien envía no se adelante. */
    async feed(id, offset, buf) {
      if (feeding.has(id)) throw fail(409, 'Ya se está importando');
      let done;
      const wait = new Promise((ok, no) => { done = (e) => (e ? no(e) : ok()); });
      feeding.set(id, done);
      try { const r = this.audio(id, offset, buf, '', true); if (!r.repeated) await wait; return { next: r.next }; } finally { feeding.delete(id); }
    },
    /** Audio PCM de 16 bits, 16 kHz, mono. `offset` = muestra en la que empieza: así un reenvío no se transcribe dos veces. */
    audio(id, offset, buf, src = '', file = false) {
      need(id);
      if (!Number.isSafeInteger(offset) || offset < 0 || !buf.length || buf.length % 2 || !/^[012]*$/.test(src)) throw fail(400, 'Audio inválido');
      if (flushing.has(id)) throw fail(409, 'La reunión se está cerrando');
      const w = getWorker();
      clearTimeout(idle);
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
      const next = live.get(id)?.next ?? offset;
      const skip = Math.max(0, next - offset);
      if (skip >= pcm.length) return file ? { next, repeated: true } : { next };
      if (offset > next) w.send({ type: 'cut', id }); // hueco: se cierra lo anterior y sigue con la hora correcta
      const end = offset + pcm.length;
      files.write(id, offset + skip, buf.subarray(skip * 2));
      const marks = live.get(id)?.marks ?? [];
      [...src].forEach((c, i) => { marks[Math.floor(offset / (RATE / 10)) + i] = Number(c); });
      live.set(id, { next: end, marks, at: Date.now() });
      w.send({ type: 'audio', id, offset: offset + skip, pcm: pcm.slice(skip), file });
      store.update(id, { status: 'live', duration: end / RATE });
      return { next: end };
    },

    /** Termina: transcribe lo que falte y repasa las voces con toda la reunión a la vista. */
    async stop(id, count = null) {
      count ??= need(id).expected || null; // las personas que se dijo que habría
      if (!flushing.has(id)) {
        const f = {}; f.promise = new Promise((ok) => { f.resolve = ok; });
        flushing.set(id, f);
        if (worker && live.has(id)) worker.send({ type: 'flush', id }); else f.resolve();
      }
      await flushing.get(id).promise;
      flushing.delete(id); live.delete(id);
      if (!live.size) rest();
      need(id);
      store.update(id, { status: 'done' });
      const out = recount(id, count);
      // Con el audio de la PC, si por el micrófono habló una sola persona, eres tú.
      const from = sources(out.lines); const mics = [...from].filter(([, s]) => s === 'mic').map(([n]) => n);
      if (mics.length !== 1 || ![...from.values()].includes('pc') || out.names[mics[0]] || Object.values(out.names).includes('Yo')) return out;
      store.update(id, { names: { ...out.names, [mics[0]]: 'Yo' } }); changed(id);
      return view(id);
    },
    recount,

    update(id, body) {
      const m = need(id); const patch = {};
      if ('title' in body) { patch.title = cleanText(body.title, 120); if (!patch.title) throw fail(400, 'Falta el título'); }
      if ('folder' in body) patch.folder = cleanText(body.folder, 60);
      if ('names' in body) {
        patch.names = { ...m.names };
        for (const [k, v] of Object.entries(body.names ?? {})) {
          if (!/^\d{1,3}$/.test(k)) throw fail(400, 'Hablante inválido');
          const name = cleanText(v, 60);
          if (name) patch.names[k] = name; else delete patch.names[k];
        }
      }
      if ('expected' in body) {
        if (!Number.isInteger(body.expected) || body.expected < 0 || body.expected > MAX_SPEAKERS) throw fail(400, `Indica entre 1 y ${MAX_SPEAKERS} personas, o 0 para detectarlas solo`);
        patch.expected = body.expected;
      }
      if ('notes' in body) patch.notes = String(body.notes ?? '').slice(0, 50_000);
      if ('tareas' in body) {
        const tareas = cleanTasks(body.tareas);
        if (!tareas) throw fail(400, 'Lista de tareas inválida');
        patch.tasks = tareas;
      }
      store.update(id, patch); changed(id);
      return view(id);
    },

    /** Crea las notas en segundo plano; al terminar se avisa por WebSocket. Conserva las tareas hechas o escritas por el usuario. */
    summarize(id, engine, { type = 'general', focus = '' } = {}) {
      const m = need(id);
      const e = engines().find((x) => x.id === engine);
      if (!e) throw fail(400, 'Ese motor no está disponible');
      const template = KINDS.find((k) => k.id === type);
      if (!template) throw fail(400, 'Ese tipo de reunión no existe');
      const wanted = cleanText(focus, 500);
      if (noting.get(id)?.running) throw fail(409, 'Las notas ya se están creando');
      const lines = store.lines(id);
      if (!lines.length) throw fail(409, 'Todavía no hay nada transcrito');
      const keep = (list) => list.filter((t) => t.hecha || t.propia);
      const job = { running: true, error: null };
      noting.set(id, job);
      job.promise = makeNotes({ ...m, lines }, { ask: askFor(engine), kind: e.kind, keep: keep(m.tasks), type: template, focus: wanted })
        .then(({ tareas, titulo, ...digest }) => {
          const now = store.get(id);
          if (!now) return; // borrada mientras tanto
          store.update(id, { ...(titulo && AUTO_TITLE.test(now.title) ? { title: titulo } : {}), digest: { ...digest, type, focus: wanted, engine: e.label, at: new Date().toISOString() }, tasks: [...keep(now.tasks), ...cleanTasks(tareas)] });
        })
        .catch((err) => { job.error = err.message; logger?.warn(`Reunión: no se pudieron crear las notas: ${err.message}`); })
        .finally(() => { job.running = false; if (store.get(id)) changed(id); });
      changed(id);
      return view(id);
    },
    /** Borra solo la grabación; el texto y las notas se quedan. */
    removeAudio(id) {
      need(id);
      if (live.has(id)) throw fail(409, 'Termina la reunión antes de borrar el audio');
      files.remove(id); changed(id);
      return view(id);
    },
    serveAudio(req, res, id) {
      const m = need(id);
      if (!files.bytes(id)) throw fail(404, 'Esta reunión no tiene audio guardado');
      files.serve(req, res, id, m.title.replace(/[\\/:*?"<>|]/g, '-'));
    },
    /** Corrige una frase: el texto o quién la dijo (lo corregido a mano ya no cambia al volver a separar las voces). */
    updateLine(id, lineId, body) {
      need(id);
      if (!store.lines(id).some((l) => l.id === lineId)) throw fail(404, 'No existe esa frase');
      const patch = {};
      if ('text' in body) { patch.text = cleanText(body.text, 4000); if (!patch.text) throw fail(400, 'La frase no puede quedar vacía'); patch.lang = patch.tr = ''; /* se traduce de nuevo */ }
      if ('speaker' in body) {
        if (!Number.isInteger(body.speaker) || body.speaker < 1 || body.speaker > 999) throw fail(400, 'Hablante inválido');
        patch.speaker = body.speaker; patch.pinned = 1;
      }
      store.updateLine(lineId, patch); changed(id);
      return view(id);
    },
    /** Idioma y traducción de cada frase (los calcula el navegador). Se ignoran si el texto cambió mientras se traducía. */
    translated(id, items) {
      need(id);
      if (!Array.isArray(items) || items.length > 200 || items.some((x) => !/^[a-z]{2,3}$/.test(x?.lang))) throw fail(400, 'Traducción inválida');
      const lines = new Map(store.textLines(id).map((l) => [l.id, l]));
      const saved = items.filter((x) => lines.get(x.id)?.text === x.text).map((x) => ({ id: x.id, lang: x.lang, tr: cleanText(x.tr, 8000) }));
      for (const { id: line, ...patch } of saved) store.updateLine(line, patch);
      if (saved.length) broadcast({ type: 'meeting-translated', id, items: saved });
      return { saved: saved.length };
    },
    remove(id) {
      need(id);
      worker?.send({ type: 'drop', id }); live.delete(id);
      store.remove(id); files.remove(id); noting.delete(id); known.delete(id); store.clearChat(`m:${id}`); chats.delete(`m:${id}`);
      broadcast({ type: 'meeting-deleted', id });
      if (worker && !live.size) rest();
    },
    close() { clearTimeout(idle); worker?.kill(); },
  };
}

/** Tablas y consultas de reuniones sobre la base de datos de la oficina. */
export function meetingStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live',
      duration REAL NOT NULL DEFAULT 0,
      names TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS meeting_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      start REAL NOT NULL,
      end REAL NOT NULL,
      text TEXT NOT NULL,
      speaker INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      emb BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meeting_chat (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_meeting_lines ON meeting_lines(meeting_id, start);
  `);
  // Columnas añadidas después de la primera versión: apuntes propios, notas de la IA, tareas, carpeta; y de cada frase, su origen (mic | pc), idioma y traducción.
  for (const [table, c, ddl] of [['meetings', 'notes', "TEXT NOT NULL DEFAULT ''"], ['meetings', 'digest', "TEXT NOT NULL DEFAULT 'null'"], ['meetings', 'tasks', "TEXT NOT NULL DEFAULT '[]'"], ['meetings', 'folder', "TEXT NOT NULL DEFAULT ''"], ['meeting_lines', 'src', "TEXT NOT NULL DEFAULT ''"], ['meetings', 'expected', 'INTEGER NOT NULL DEFAULT 0'],
    ['meeting_lines', 'lang', "TEXT NOT NULL DEFAULT ''"], ['meeting_lines', 'tr', "TEXT NOT NULL DEFAULT ''"]]) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${ddl}`);
  }
  const JSON_COLUMNS = ['names', 'digest', 'tasks'];
  const row = (m) => (m ? { ...m, ...Object.fromEntries(JSON_COLUMNS.map((k) => [k, JSON.parse(m[k])])) } : null);
  const vec = (b) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const q = {
    get: db.prepare('SELECT * FROM meetings WHERE id = ?'),
    list: db.prepare('SELECT m.*, (SELECT COUNT(*) FROM meeting_lines l WHERE l.meeting_id = m.id) AS line_count, (SELECT COUNT(DISTINCT speaker) FROM meeting_lines l WHERE l.meeting_id = m.id) AS people FROM meetings m ORDER BY id DESC'),
    create: db.prepare('INSERT INTO meetings (title) VALUES (?) RETURNING *'),
    lines: db.prepare('SELECT * FROM meeting_lines WHERE meeting_id = ? ORDER BY start, id'),
    addLine: db.prepare('INSERT INTO meeting_lines (meeting_id, start, end, text, speaker, src, emb) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id'),
    textLines: db.prepare('SELECT id, start, end, text, speaker, src, lang, tr FROM meeting_lines WHERE meeting_id = ? ORDER BY start, id'),
    chat: db.prepare('SELECT id, role, text, created_at FROM meeting_chat WHERE scope = ? ORDER BY id'),
    addChat: db.prepare('INSERT INTO meeting_chat (scope, role, text) VALUES (?, ?, ?)'),
    clearChat: db.prepare('DELETE FROM meeting_chat WHERE scope = ?'),
    delLines: db.prepare('DELETE FROM meeting_lines WHERE meeting_id = ?'),
    del: db.prepare('DELETE FROM meetings WHERE id = ?'),
  };
  const update = (table, columns) => (id, patch) => {
    const keys = columns.filter((k) => k in patch);
    if (keys.length) db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => (JSON_COLUMNS.includes(k) ? JSON.stringify(patch[k]) : patch[k])), id);
  };
  return {
    get: (id) => row(q.get.get(id)),
    list: () => q.list.all().map(row),
    create: (title) => row(q.create.get(title)),
    update: update('meetings', ['title', 'status', 'duration', 'names', 'notes', 'digest', 'tasks', 'folder', 'expected']),
    lines: (id) => q.lines.all(id).map((l) => ({ ...l, emb: vec(l.emb) })),
    textLines: (id) => q.textLines.all(id),
    chat: (scope) => q.chat.all(scope),
    addChat: (scope, role, text) => { q.addChat.run(scope, role, text); },
    clearChat: (scope) => { q.clearChat.run(scope); },
    addLine: (id, l) => ({ id: q.addLine.get(id, l.start, l.end, l.text, l.speaker, l.src ?? '', new Uint8Array(l.emb.buffer, l.emb.byteOffset, l.emb.byteLength)).id, meeting_id: id, start: l.start, end: l.end, text: l.text, speaker: l.speaker, src: l.src ?? '', lang: '', tr: '', pinned: 0, emb: l.emb }),
    updateLine: update('meeting_lines', ['text', 'speaker', 'pinned', 'lang', 'tr']),
    remove: (id) => { q.delLines.run(id); q.del.run(id); },
  };
}
