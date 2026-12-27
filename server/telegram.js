// Bot de Telegram para mandar y seguir misiones desde el celular (long polling: el PC solo hace conexiones de salida,
// no hay que abrir puertos ni exponer la oficina a internet).
// Seguridad: el token se guarda en .env (TELEGRAM_BOT_TOKEN); solo responde a chats privados vinculados con un código de un
// solo uso que muestra la oficina (o listados en TELEGRAM_ALLOWED_CHATS). Editar proyectos, aplicar y descartar cambios piden
// siempre un botón de confirmación, y se pueden apagar en Ajustes. Operar servidores y el control total no se hacen desde aquí.
import { randomInt, createHash } from 'node:crypto';
import { attentionItems, transition, KIND_LABEL } from '../public/attention.js';
import { latest } from './deliverables.js';
import { setEnvVar } from './envfile.js';
import { canIsolate } from './gitwork.js';

const API = 'https://api.telegram.org';
const MAX_TEXT = 3800; // el límite de Telegram es 4096; se deja margen
const MAX_FILE = 50_000_000; // tope de Telegram para los archivos que sube un bot
const NEW_LIMIT = { max: 5, windowMs: 10 * 60 * 1000 }; // misiones nuevas por ventana: si algo se desboca, no llena la cola
const MAX_DRAFTS = 20;
const PAIR_MS = 10 * 60_000;
const PAIR_TRIES = 5; // códigos equivocados antes de anular el vigente
export const TOKEN_RE = /^\d{5,20}:[\w-]{20,100}$/;

export const HELP = [
  'Escríbeme lo que necesitas y te propongo quién lo hace. Para contestarle a un agente, responde a su mensaje (desliza sobre él).',
  '',
  'Comandos:',
  '/estado — cola, modo y costo de hoy',
  '/pendientes — lo que espera tu atención',
  '/modo — cambia entre Sistemas y Marketing',
  '/agentes — agentes del modo actual',
  '/nueva [agente] [@proyecto]: título — lanza una misión de solo lectura',
  '/editar [agente] [@proyecto]: título — misión que cambia archivos (pide confirmar)',
  '/cambios 12 — lo que editó la misión, para aplicarlo o descartarlo',
  '/ver 12 — estado y resultado de la misión #12',
  '/archivos [12] — archivos entregados (los últimos, o los de la misión)',
  '/responder 12 texto — responde al agente y sigue trabajando',
  '/aprobar 12 — marca la misión como completada',
  '/cancelar 12 — detiene la misión',
  '',
  'Operar servidores, el control total del equipo y borrar misiones solo se hace desde la oficina.',
].join('\n');
/** Menú «/» de Telegram. */
const MENU = [['estado', 'Cola, modo y costo de hoy'], ['pendientes', 'Lo que espera tu atención'], ['modo', 'Cambiar entre Sistemas y Marketing'], ['archivos', 'Archivos entregados'], ['agentes', 'Agentes del modo actual'], ['nueva', 'Lanzar una misión de solo lectura'], ['editar', 'Lanzar una misión que cambia archivos'], ['cambios', 'Revisar, aplicar o descartar cambios'], ['ayuda', 'Todos los comandos']];

const clip = (s, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}\n…(recortado: ábrelo en la oficina para ver todo)` : s);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const baseName = (s) => String(s).split('/').pop();
const STATUS = { backlog: 'pendiente', queued: 'en cola', running: 'en misión', review: 'por revisar', done: 'completada', failed: 'fallida' };
const btn = (text, data) => ({ text: text.length > 40 ? `${text.slice(0, 39)}…` : text, callback_data: data });

/** Lista de ids de chat permitidos a partir de "123, 456". Descarta todo lo que no sea numérico. */
export function parseAllowed(raw) {
  return new Set(String(raw ?? '').split(/[,\s;]+/).filter((x) => /^-?\d+$/.test(x)));
}

/**
 * `allowed`: Set de chats vinculados (puede cambiar en marcha). `pair(chat, texto)`: intenta vincular un chat desconocido y
 * devuelve true si el código era correcto. `download(id)`: contenido (Buffer) de un archivo entregado.
 * `canEdit()`: ¿se permite editar y aplicar desde el celular? `isolates(ruta)`: ¿el proyecto se edita en una copia aislada?
 */
export function createTelegramBot({ token, allowed, api, download, pair = () => false, canEdit = () => false, isolates = canIsolate, mediaPollMs = 5000, onStatus = () => {}, fetchFn = fetch, logger = { info() {}, warn() {}, error() {} }, now = Date.now, pollSeconds = 25 }) {
  if (!token) throw new Error('Falta el token del bot');
  const redact = (s) => String(s).split(token).join('***');
  let running = false;
  let offset = 0;
  let abort = null;
  let timer = null;
  let draftSeq = 0;
  const prev = new Map(); // id de misión -> último estado visto
  const notified = new Set();
  const newTimes = [];
  const drafts = new Map(); // id -> { chat, kind: new|reply|apply|discard, … }: lo que espera tu confirmación

  async function tg(method, params = {}, signal) {
    const form = params instanceof FormData; // subir archivos va en multipart; el resto en JSON
    const res = await fetchFn(`${API}/bot${token}/${method}`, { method: 'POST', ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }), body: form ? params : JSON.stringify(params), signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(redact(`Telegram ${method}: ${data.description ?? res.status}`));
    return data.result;
  }
  const say = (chatId, text, buttons) => tg('sendMessage', { chat_id: chatId, text: clip(text), disable_web_page_preview: true, ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons } } : {}) })
    .catch((e) => logger.warn(`No se pudo enviar a Telegram: ${redact(e.message)}`));

  const idOf = (arg) => { const m = /^#?(\d+)\b/.exec(arg ?? ''); return m ? Number(m[1]) : null; };
  const failMsg = (r) => `✖ ${r.body?.error ?? `Error ${r.status}`}`;
  /** Archivos de una misión, solo la última versión de cada uno. */
  const filesOf = async (id) => { const r = await api('GET', `/api/tasks/${id}/files`); return Array.isArray(r.body) ? latest(r.body) : []; };
  const fileRows = (files) => files.slice(0, 10).map((f) => [btn(`📎 ${baseName(f.name)}`, `file:${f.id}`)]);

  /** Imágenes y videos que el agente pidió y esperan tu permiso (cada uno cuesta dinero). */
  const mediaOf = async (id) => { const r = await api('GET', `/api/tasks/${id}/media`); return Array.isArray(r.body) ? r.body.filter((m) => ['pending', 'failed'].includes(m.status)) : []; };
  const mediaRows = (list) => list.slice(0, 8).map((m) => [btn(`${m.kind === 'video' ? '🎬' : '🎨'} Generar ~$${m.est_usd.toFixed(m.est_usd < 0.1 ? 3 : 2)} · ${m.name}`, `gen:${m.id}`)]);
  /** Espera la pieza sin frenar al bot y la envía. */
  async function sendWhenReady(m, chat) {
    for (const end = Date.now() + 35 * 60_000; Date.now() < end;) {
      await new Promise((r) => { setTimeout(r, mediaPollMs).unref?.(); });
      const list = (await api('GET', `/api/tasks/${m.task_id}/media`).catch(() => null))?.body;
      if (!Array.isArray(list)) continue;
      const cur = list.find((x) => x.id === m.id);
      if (cur?.status === 'running') continue;
      if (cur?.status === 'done' && cur.file_id) { const err = await taps.file(String(cur.file_id), chat); if (err) await say(chat, err); return; }
      return say(chat, cur?.status === 'failed' ? `✖ No se generó «${m.name}»: ${cur.error}` : `«${m.name}» está en la oficina.`, cur?.status === 'failed' ? mediaRows([cur]) : []);
    }
  }

  async function sendBuffer(chatId, name, buf, caption) {
    if (buf.length > MAX_FILE) return `✖ «${name}» pesa más de 50 MB, el tope de Telegram: ábrelo en la oficina.`;
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('caption', caption.slice(0, 900));
    form.set('document', new Blob([buf]), name);
    try { await tg('sendDocument', form); return null; } catch (e) { logger.warn(`No se pudo enviar el archivo a Telegram: ${redact(e.message)}`); return `✖ No se pudo enviar «${name}».`; }
  }

  const EDIT_OFF = '✖ Editar desde el celular está apagado: enciéndelo en la oficina, en Sistema → Ajustes → Telegram.';
  function keep(chat, draft) {
    const key = ++draftSeq;
    drafts.set(key, { chat: String(chat), ...draft });
    if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
    return key;
  }
  /** Propuesta guardada, solo para el chat que la hizo. `take`: la retira antes de actuar, así un doble toque no actúa dos veces. */
  function draftOf(v, chat, kinds, take = true) {
    const d = drafts.get(Number(v));
    if (d?.chat !== String(chat) || !kinds.includes(d.kind)) return null;
    if (take) drafts.delete(Number(v));
    return d;
  }
  const GONE = 'Esa propuesta ya no está: pídelo otra vez.';
  const taskOf = async (id) => (await api('GET', '/api/state')).body?.tasks?.find((x) => x.id === Number(id));
  /** «agente @proyecto: título», con agente y proyecto opcionales. */
  const parseNew = (arg) => {
    const m = /^([\w-]+)(?:\s+@(\S+?))?\s*:\s+([\s\S]+)$/.exec(arg) ?? /^()@(\S+?)\s*:\s+([\s\S]+)$/.exec(arg);
    return m ? { text: m[3].trim(), agent: m[1] || 'auto', project: m[2] ?? '' } : { text: arg, agent: 'auto', project: '' };
  };

  /** Pide el proyecto (si falta) y la confirmación de una misión que edita. Todavía no crea nada. */
  async function proposeEdit(chat, d) {
    if (!canEdit()) return EDIT_OFF;
    const r = await api('GET', '/api/state');
    if (r.status !== 200) return failMsg(r);
    const projects = (r.body.projects ?? []).filter((p) => !p.extra);
    if (!d.project) {
      const names = projects.slice(0, 20).map((p) => p.name);
      if (!names.length) return 'No hay proyectos que se puedan editar.';
      const key = keep(chat, { ...d, kind: 'new', names });
      return { text: `¿En qué proyecto?${projects.length > names.length ? '\nSi no está en la lista: /editar @proyecto: título' : ''}`, buttons: [...names.map((n, i) => [btn(`📁 ${n}`, `proj:${key}-${i}`)]), [btn('No', `drop:${key}`)]] };
    }
    const p = projects.find((x) => x.name.toLowerCase() === d.project.toLowerCase());
    if (!p) return `✖ No encuentro el proyecto «${d.project}» entre los que se pueden editar.`;
    const key = keep(chat, { kind: 'new', text: d.text, agent: d.agent, project: p.name });
    const how = p.docs ? 'Guardará los archivos en una carpeta nueva de tus documentos.'
      : await isolates(p.path) ? 'Trabajará en una copia: tu proyecto no cambia hasta que pulses «Aplicar».'
        : '⚠ Este proyecto no tiene git con commits: se edita DIRECTAMENTE y no se podrá revertir.';
    return { text: `¿Lanzo esta misión con permiso para EDITAR?\n«${oneLine(d.text).slice(0, 200)}»\nProyecto: ${p.name}${d.agent !== 'auto' ? ` · ${d.agent}` : ''}\n${how}`, buttons: [[btn('✏️ Lanzar edición', `goedit:${key}`), btn('No', `drop:${key}`)]] };
  }

  /** Huella de los cambios que viste: si cambian antes de confirmar, no se aplica a ciegas. */
  const changesSig = (c) => createHash('sha256').update(JSON.stringify([c.files, c.patch])).digest('hex');
  async function readChanges(id) {
    const r = await api('GET', `/api/tasks/${id}/changes`);
    if (r.status !== 200) return { error: failMsg(r) };
    if (r.body.state && r.body.state !== 'pending') return { error: `Los cambios de #${id} ya se ${r.body.state === 'applied' ? 'aplicaron' : 'descartaron'}.` };
    return r.body.files?.length ? r.body : { error: `La misión #${id} no tiene cambios por aplicar.` };
  }
  /** Segundo paso de «Aplicar» y «Descartar»: dice qué va a pasar y espera el «Sí». */
  async function proposeChange(kind, id, chat, sig) {
    if (!canEdit()) return EDIT_OFF;
    const [c, t] = [await readChanges(id), await taskOf(id)];
    if (c.error) return c.error;
    if (sig && !changesSig(c).startsWith(sig)) return { text: `Los cambios de #${id} son distintos de los que viste: revísalos otra vez.`, buttons: [[btn('Ver cambios', `cambios:${id}`)]] };
    const key = keep(chat, { kind, id: Number(id), sig: changesSig(c) });
    const n = c.files.length;
    return kind === 'apply'
      ? { text: `¿Aplico los cambios de #${id} (${n} archivo(s)) a tu proyecto ${t?.project ?? ''}?\nSe unen a la rama en la que esté ahora.`, buttons: [[btn('✔ Sí, aplicar', `yes:${key}`), btn('No', `drop:${key}`)]] }
      : { text: `¿Descarto los cambios de #${id} (${n} archivo(s))?\nSe pierde lo que editó el agente y no se puede deshacer.`, buttons: [[btn('🗑 Sí, descartar', `yes:${key}`), btn('No', `drop:${key}`)]] };
  }

  /** Crea y lanza una misión: de solo lectura, o de edición si ya la confirmaste con su botón. */
  async function launch({ text, agent = 'auto', project = '' }, mode = 'read') {
    const t = now();
    while (newTimes.length && t - newTimes[0] > NEW_LIMIT.windowMs) newTimes.shift();
    if (newTimes.length >= NEW_LIMIT.max) return `Límite alcanzado: máximo ${NEW_LIMIT.max} misiones nuevas cada ${NEW_LIMIT.windowMs / 60000} min desde Telegram.`;
    const created = await api('POST', '/api/tasks', { title: text.slice(0, 200), description: text.length > 200 ? text : '', agent, project, mode, engine: 'auto' });
    if (created.status !== 201) return failMsg(created);
    newTimes.push(t);
    const id = created.body.id;
    const run = await api('POST', `/api/tasks/${id}/run`, mode === 'edit' ? { confirm: true } : {});
    if (run.status !== 202) return `Misión #${id} creada, pero no se pudo lanzar: ${run.body?.error ?? run.status}`;
    prev.set(id, 'queued'); // si termina antes de la próxima revisión, también se avisa
    return { text: `✔ Misión #${id} lanzada (${created.body.agent ?? agent}${project ? ` · ${project}` : ''}, ${mode === 'edit' ? 'puede editar' : 'solo lectura'}). Te aviso cuando termine.`, buttons: [[btn('✖ Cancelar', `cancel:${id}`)]] };
  }

  async function reply(id, text, chat, confirmed = false) {
    const r = await api('POST', `/api/tasks/${id}/reply`, confirmed ? { text, confirm: true } : { text });
    if (r.status === 409 && r.body?.needsConfirm) {
      if ((await taskOf(id))?.mode !== 'edit') return `✖ La misión #${id} opera un servidor o tiene control total: eso hay que confirmarlo en la oficina.`;
      if (!canEdit()) return EDIT_OFF;
      const key = keep(chat, { kind: 'reply', id: Number(id), text });
      return { text: `La misión #${id} puede EDITAR archivos. ¿Le envío esto?\n«${oneLine(text).slice(0, 200)}»`, buttons: [[btn('✏️ Enviar', `yes:${key}`), btn('No', `drop:${key}`)]] };
    }
    if (r.status === 202) prev.set(Number(id), 'queued');
    return r.status === 202 ? `✔ Respuesta enviada a #${id}: el agente sigue trabajando.` : failMsg(r);
  }

  const commands = {
    async ayuda() { return HELP; },
    async start() { return `Hola, soy tu oficina virtual.\n\n${HELP}`; },
    async estado() {
      const r = await api('GET', '/api/state');
      if (r.status !== 200) return failMsg(r);
      const { stats: s, costs: c, tasks, spaces } = r.body;
      const attn = attentionItems(tasks).length;
      const mode = spaces?.list?.find((x) => x.id === spaces.active);
      return [
        ...(mode ? [`Modo: ${mode.icon} ${mode.label}`] : []),
        `Claude ${s.active.claude}/${s.limit?.claude ?? '?'} · Ollama ${s.active.ollama}/${s.limit?.ollama ?? '?'} · ${s.waiting} en espera${s.paused ? ' · COLA EN PAUSA' : ''}`,
        `Hoy: $${(c?.today ?? 0).toFixed(2)}${c?.daily_budget_usd ? ` de $${c.daily_budget_usd}` : ''}`,
        attn ? `${attn} misión(es) esperan tu atención (/pendientes)` : 'Nada espera tu atención',
      ].join('\n');
    },
    async pendientes() {
      const r = await api('GET', '/api/state');
      if (r.status !== 200) return failMsg(r);
      const items = attentionItems(r.body.tasks);
      if (!items.length) return 'Nada espera tu atención ✔';
      return {
        text: items.slice(0, 12).map((i) => `#${i.task.id} · ${KIND_LABEL[i.kind]} · ${i.task.agent}\n   ${oneLine(i.task.title).slice(0, 90)}`).join('\n')
          + (items.length > 12 ? `\n…y ${items.length - 12} más` : ''),
        buttons: items.slice(0, 6).map((i) => [btn(`#${i.task.id} ${oneLine(i.task.title)}`, `ver:${i.task.id}`)]),
      };
    },
    async modo(arg) {
      const cur = await api('GET', '/api/spaces');
      if (cur.status !== 200) return failMsg(cur);
      const list = cur.body.list;
      if (!arg) {
        const on = list.filter((x) => x.enabled);
        return { text: `Modo actual: ${list.find((x) => x.id === cur.body.active)?.label}\nAl cambiarlo aquí también cambia en la pantalla del PC.`, buttons: [on.map((x) => btn(`${x.id === cur.body.active ? '✔ ' : ''}${x.icon} ${x.label}`, `modo:${x.id}`))] };
      }
      const want = list.find((x) => x.id === arg.toLowerCase());
      if (!want) return `Uso: /modo ${list.map((x) => x.id).join(' o /modo ')}`;
      const r = await api('PUT', '/api/spaces', { active: want.id });
      return r.status === 200 ? `✔ Oficina en modo ${want.icon} ${want.label}. Las misiones nuevas irán a sus agentes.` : failMsg(r);
    },
    async agentes() {
      const r = await api('GET', '/api/state');
      if (r.status !== 200) return failMsg(r);
      const active = r.body.spaces?.active;
      const names = (r.body.agents ?? []).filter((a) => !active || !a.spaces || a.spaces.includes(active)).map((a) => a.name);
      return `${names.length} agentes en este modo:\n${names.join(', ')}\n\nEj.: /nueva ${names[0] ?? 'auto'}: lo que necesitas`;
    },
    async nueva(arg) {
      if (!arg) return 'Uso: /nueva [agente] [@proyecto]: título\nEj.: /nueva reviewer @syspaqueteria: revisar el módulo de guías\nSin agente, lo elige la oficina: /nueva 5 ideas de reels para una cafetería';
      return launch(parseNew(arg));
    },
    async editar(arg, chat) {
      if (!arg) return 'Uso: /editar [agente] [@proyecto]: título\nEj.: /editar laravel @bolipost: agrega un filtro por fecha\nSin proyecto, te muestro la lista.';
      return proposeEdit(chat, parseNew(arg));
    },
    async cambios(arg) {
      const id = idOf(arg);
      if (!id) return 'Uso: /cambios 12';
      const c = await readChanges(id);
      if (c.error) return c.error;
      const sig = changesSig(c).slice(0, 16);
      const MARK = { A: '＋', D: '－' };
      return {
        text: `Cambios de #${id} · ${c.files.length} archivo(s)\n\n${c.files.slice(0, 30).map((f) => `${MARK[f.status] ?? '✎'} ${f.path} ${f.binary ? '(binario)' : `+${f.additions} −${f.deletions}`}`).join('\n')}${c.files.length > 30 ? `\n…y ${c.files.length - 30} más` : ''}`,
        buttons: [[btn('📄 Recibir el detalle (diff)', `diff:${id}`)], ...(canEdit() ? [[btn('✔ Aplicar', `apply:${id}-${sig}`), btn('🗑 Descartar', `discard:${id}-${sig}`)]] : [])],
      };
    },
    async ver(arg) {
      const id = idOf(arg);
      if (!id) return 'Uso: /ver 12';
      const state = await api('GET', '/api/state');
      const t = state.body?.tasks?.find((x) => x.id === id);
      if (!t) return `No existe la misión #${id}`;
      const result = t.result?.trim() ?? '';
      const text = [`#${t.id} ${oneLine(t.title)}`, `${t.kind === 'objective' ? 'coordinador' : t.agent}${t.project ? ` · ${t.project}` : ''} · ${STATUS[t.status] ?? t.status}${t.cost_usd ? ` · $${t.cost_usd.toFixed(3)}` : ''}`,
        ...(t.error ? [`Error: ${t.error}`] : []), '', result || '(sin resultado todavía)'].join('\n');
      return { text, buttons: [
        ...mediaRows(await mediaOf(id)),
        ...fileRows(await filesOf(id)),
        ...(text.length > MAX_TEXT ? [[btn('📄 Recibir el texto completo', `full:${id}`)]] : []),
        ...(t.change_state === 'pending' && t.status !== 'running' ? [[btn('✎ Ver cambios por aplicar', `cambios:${id}`)]]
          : t.status === 'review' && t.kind !== 'objective' ? [[btn('✔ Aprobar', `ok:${id}`)]] : []),
        ...(['queued', 'running'].includes(t.status) ? [[btn('✖ Cancelar', `cancel:${id}`)]] : []),
      ] };
    },
    async archivos(arg) {
      const id = idOf(arg);
      if (arg && !id) return 'Uso: /archivos o /archivos 12';
      let files;
      if (id) files = await filesOf(id);
      else { const r = await api('GET', '/api/files'); if (r.status !== 200) return failMsg(r); files = latest(r.body); }
      if (!files.length) return id ? `La misión #${id} no entregó archivos.` : 'Todavía no hay archivos entregados.';
      return { text: `${id ? `Archivos de #${id}` : 'Últimos archivos entregados'}${files.length > 10 ? ` (10 de ${files.length})` : ''}. Toca uno para recibirlo:`, buttons: fileRows(files) };
    },
    async responder(arg, chat) {
      const m = /^#?(\d+)\s+([\s\S]+)$/.exec(arg ?? '');
      return m ? reply(m[1], m[2].trim(), chat) : 'Uso: /responder 12 tu mensaje';
    },
    async aprobar(arg) {
      const id = idOf(arg);
      if (!id) return 'Uso: /aprobar 12';
      const r = await api('PATCH', `/api/tasks/${id}`, { status: 'done' });
      return r.status === 200 ? `✔ Misión #${id} marcada como completada.` : failMsg(r);
    },
    async cancelar(arg) {
      const id = idOf(arg);
      if (!id) return 'Uso: /cancelar 12';
      const r = await api('POST', `/api/tasks/${id}/cancel`, {});
      return r.status === 200 ? `✔ Misión #${id} cancelada.` : failMsg(r);
    },
  };

  /** Texto suelto: si respondes a un mensaje de una misión va a su agente; si no, se propone una misión y tú la lanzas. */
  async function freeText(msg) {
    const text = msg.text.trim();
    const quoted = msg.reply_to_message?.from?.is_bot ? msg.reply_to_message.text ?? msg.reply_to_message.caption ?? '' : '';
    if ((quoted.match(/^#\d+ · /gm) ?? []).length > 1) return '¿A cuál de esas misiones? Usa /responder 12 tu mensaje.'; // respondió a la lista de pendientes
    const id = /^(?:✔ )?(?:Misión |La misión |Archivos de |Cambios de |Respuesta enviada a |[\p{L} ]+ · )?#(\d+)/u.exec(quoted)?.[1]; // solo el número con el que empieza el mensaje
    if (id) return reply(id, text, msg.chat.id);
    const r = await api('POST', '/api/dispatch/preview', { title: text.slice(0, 200), description: text.length > 200 ? text : '', mode: 'read' });
    const who = r.status === 200 && r.body?.agent ? r.body.agent : null;
    const key = keep(msg.chat.id, { kind: 'new', text, agent: 'auto', project: '' });
    return { text: `¿Lanzo esto como misión nueva?\n«${oneLine(text).slice(0, 200)}»\n${who ? `Lo haría: ${who}` : 'La oficina elegirá al agente.'}`, buttons: [[btn('🚀 Lanzar (solo lectura)', `go:${key}`)], [...(canEdit() ? [btn('✏️ Que edite archivos', `edit:${key}`)] : []), btn('No', `drop:${key}`)]] };
  }

  /** Botones. Devuelven lo mismo que un comando, o null si ya enviaron algo. */
  const taps = {
    ver: (v) => commands.ver(v),
    ok: (v) => commands.aprobar(v),
    cancel: (v) => commands.cancelar(v),
    modo: (v) => commands.modo(v),
    cambios: (v) => commands.cambios(v),
    async go(v, chat) { const d = draftOf(v, chat, ['new']); return d ? launch({ text: d.text }) : GONE; },
    async edit(v, chat) { const d = draftOf(v, chat, ['new']); return d ? proposeEdit(chat, d) : GONE; },
    async proj(v, chat) {
      const [key, i] = v.split('-');
      const d = draftOf(key, chat, ['new']);
      return d?.names?.[Number(i)] ? proposeEdit(chat, { ...d, project: d.names[Number(i)] }) : GONE;
    },
    async goedit(v, chat) {
      if (!canEdit()) return EDIT_OFF;
      const d = draftOf(v, chat, ['new']);
      return d?.project ? launch(d, 'edit') : GONE;
    },
    apply: (v, chat) => proposeChange('apply', v.split('-')[0], chat, v.split('-')[1]),
    discard: (v, chat) => proposeChange('discard', v.split('-')[0], chat, v.split('-')[1]),
    async yes(v, chat) {
      if (!canEdit()) return EDIT_OFF;
      const d = draftOf(v, chat, ['reply', 'apply', 'discard']);
      if (!d) return GONE;
      if (d.kind === 'reply') return reply(d.id, d.text, chat, true);
      const c = await readChanges(d.id);
      if (c.error) return c.error;
      if (changesSig(c) !== d.sig) return { text: `Los cambios de #${d.id} son distintos de los que viste: no hice nada.`, buttons: [[btn('Ver cambios', `cambios:${d.id}`)]] };
      const r = await api('POST', `/api/tasks/${d.id}/${d.kind}`, { confirm: true });
      if (r.status !== 200) return failMsg(r);
      return d.kind === 'apply' ? `✔ Cambios de #${d.id} aplicados a tu proyecto.` : `✔ Cambios de #${d.id} descartados.`;
    },
    async diff(v, chat) {
      const c = await readChanges(v);
      if (c.error) return c.error;
      return sendBuffer(chat, `mision-${v}.diff`, Buffer.from(c.patch), `Cambios de #${v}${c.truncated ? ' (recortado: el resto, en la oficina)' : ''}`);
    },
    async drop(v, chat) { return draftOf(v, chat, ['new', 'reply', 'apply', 'discard']) ? 'De acuerdo, no hago nada.' : GONE; },
    async gen(v, chat) {
      const r = await api('POST', `/api/media/${v}/generate`, {});
      if (r.status !== 202) return failMsg(r);
      sendWhenReady(r.body, chat).catch((e) => logger.warn(`Telegram: ${redact(e.message)}`));
      return `Generando «${r.body.name}» (~$${r.body.est_usd.toFixed(3)})… te ${r.body.kind === 'video' ? 'lo envío en unos minutos' : 'la envío en cuanto esté'}.`;
    },
    async full(v, chat) {
      const r = await api('GET', '/api/state');
      const t = r.body?.tasks?.find((x) => x.id === Number(v));
      if (!t?.result) return `La misión #${v} no tiene resultado.`;
      return sendBuffer(chat, `mision-${t.id}.md`, Buffer.from(t.result), `#${t.id} ${oneLine(t.title)}`);
    },
    async file(v, chat) {
      const r = await api('GET', '/api/files');
      const f = Array.isArray(r.body) && r.body.find((x) => x.id === Number(v));
      if (!f) return 'Ese archivo ya no existe.';
      if (f.size > MAX_FILE) return `✖ «${baseName(f.name)}» pesa más de 50 MB, el tope de Telegram: ábrelo en la oficina.`;
      return sendBuffer(chat, baseName(f.name), await download(f.id), `#${f.task_id} ${oneLine(f.title)}`);
    },
  };

  async function answer(chatId, label, fn) {
    let out;
    try { out = await fn(); } catch (e) { logger.error(`Telegram ${label}: ${redact(e.message)}`); out = '✖ Error interno al procesar el comando.'; }
    if (out == null) return null;
    const { text, buttons } = typeof out === 'string' ? { text: out } : out;
    await say(chatId, text, buttons);
    return text;
  }

  /** Procesa una actualización de Telegram. Devuelve la respuesta enviada (o null si se ignoró). */
  async function handleUpdate(u) {
    const cq = u.callback_query;
    if (cq) {
      const chat = cq.message?.chat;
      if (chat?.type !== 'private' || !allowed.has(String(chat.id))) return null;
      await tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {}); // quita el reloj del botón
      const m = /^(\w+):([\w-]+)$/.exec(cq.data ?? '');
      if (!m || !Object.hasOwn(taps, m[1])) return null;
      return answer(chat.id, `botón ${m[1]}`, () => taps[m[1]](m[2], chat.id));
    }
    const msg = u.message;
    if (!msg?.text || !msg.chat) return null;
    if (msg.chat.type !== 'private' || !allowed.has(String(msg.chat.id))) {
      if (msg.chat.type === 'private' && pair(msg.chat, msg.text)) {
        const text = `✔ Celular vinculado con tu oficina.\n\n${HELP}`;
        await say(msg.chat.id, text);
        return text;
      }
      logger.warn(`Telegram: mensaje ignorado de un chat no autorizado (id ${msg.chat.id}). Para autorizarlo, vincúlalo en Sistema → Ajustes → Telegram.`);
      return null;
    }
    const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(msg.text.trim());
    if (!m) return answer(msg.chat.id, 'texto', () => freeText(msg));
    const name = m[1].toLowerCase();
    return answer(msg.chat.id, `/${name}`, () => (Object.hasOwn(commands, name) ? commands[name](m[2]?.trim(), msg.chat.id) : 'No conozco ese comando. Escribe /ayuda para verlos.'));
  }

  /** Avisa cuando una misión termina, falla o pregunta. Los textos largos no salen del PC salvo que los pidas. */
  async function notifyOnce() {
    const r = await api('GET', '/api/state');
    if (r.status !== 200) return;
    for (const t of r.body.tasks) {
      const ev = transition(prev.get(t.id), t); // la primera lectura solo toma nota: sin estado anterior no hay aviso
      prev.set(t.id, t.status);
      if (!ev || !allowed.size) continue;
      const key = `${t.id}:${t.status}:${t.finished_at}`;
      if (notified.has(key)) continue;
      notified.add(key);
      const files = ev.kind === 'failed' ? [] : await filesOf(t.id).catch(() => []);
      const asked = ev.kind === 'failed' ? [] : await mediaOf(t.id).catch(() => []);
      const body = ev.kind === 'question' ? `\n\n${(t.result ?? '').trim().slice(-500)}\n\nContesta respondiendo a este mensaje (o con /responder ${t.id} …)`
        : `${t.change_state === 'pending' ? '\n✎ Tiene cambios por aplicar' : ''}${files.length ? `\n📎 ${files.length} archivo(s)` : ''}${asked.length ? `\n🎨 ${asked.length} pieza(s) por generar` : ''}\n\n/ver ${t.id} para leer el resultado`;
      const buttons = [[btn('Ver resultado', `ver:${t.id}`), ...(t.change_state === 'pending' ? [btn('✎ Ver cambios', `cambios:${t.id}`)] : ev.kind === 'done' && t.status === 'review' ? [btn('✔ Aprobar', `ok:${t.id}`)] : [])], ...mediaRows(asked)];
      for (const chat of allowed) await say(chat, `${KIND_LABEL[ev.kind]} · #${t.id} ${oneLine(t.title).slice(0, 100)}${body}`, buttons);
    }
  }

  async function pollOnce(timeout = pollSeconds) {
    abort = new AbortController();
    const updates = await tg('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] }, abort.signal);
    for (const u of updates) { if (!running && timeout) break; offset = Math.max(offset, u.update_id + 1); await handleUpdate(u); }
    return updates.length;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function start() {
    if (running) return;
    running = true;
    timer = setInterval(() => notifyOnce().catch((e) => logger.warn(`Telegram aviso: ${redact(e.message)}`)), 8000);
    timer.unref?.();
    try { // lo que se escribió con el PC apagado no se ejecuta al volver: podría estar desactualizado
      const old = await tg('getUpdates', { offset: -1, timeout: 0 });
      if (old.length) { offset = old.at(-1).update_id + 1; logger.info('Telegram: se omitieron los mensajes anteriores al arranque'); }
      onStatus({ ok: true });
    } catch (e) { onStatus({ ok: false, error: redact(e.message) }); logger.warn(`Telegram: no se pudo conectar (${redact(e.message)}). Reintentando…`); }
    if (!running) return;
    await tg('setMyCommands', { commands: MENU.map(([command, description]) => ({ command, description })) }).catch(() => {}); // solo es el menú: sin él los comandos funcionan igual
    if (!running) return;
    logger.info(`Bot de Telegram activo para ${allowed.size} chat(s)`);
    (async () => {
      let wait = 2000;
      while (running) {
        const t0 = Date.now();
        try {
          const n = await pollOnce();
          onStatus({ ok: true });
          if (!n && Date.now() - t0 < 1000) await sleep(1000 - (Date.now() - t0)); // sin mensajes y sin espera: pausa mínima para no girar en vacío
          wait = 2000;
        } catch (e) {
          if (!running) break;
          onStatus({ ok: false, error: redact(e.message) });
          logger.warn(`Telegram: ${redact(e.message)}`);
          await sleep(wait); wait = Math.min(wait * 2, 60_000);
        }
      }
    })();
  }
  function stop() { running = false; abort?.abort(); clearInterval(timer); }

  return { start, stop, handleUpdate, notifyOnce, pollOnce };
}

/**
 * El bot dentro de la oficina: guarda el token, vincula celulares y lo enciende o apaga sin reiniciar.
 * `db.telegramChats()` guarda los vinculados; los de TELEGRAM_ALLOWED_CHATS también valen, pero solo se quitan editando .env.
 */
export function createTelegram({ db, envFile, api, download, logger, fetchFn = fetch, env = process.env, now = Date.now, onChange = () => {}, pollSeconds }) {
  const tokenOf = () => env.TELEGRAM_BOT_TOKEN?.trim() || null;
  const allowed = new Set();
  let bot = null;
  let me = null; // { username }
  let link = { ok: null, error: null };
  let code = null; // { code, expires, tries }

  const reloadChats = () => { allowed.clear(); for (const id of [...parseAllowed(env.TELEGRAM_ALLOWED_CHATS), ...db.telegramChats().map((c) => c.id)]) allowed.add(id); };
  const pairing = () => { if (code && now() >= code.expires) code = null; return code; };

  /** Mensaje de un chat desconocido: solo entra con el código vigente (un uso, 10 minutos, 5 intentos). */
  function pair(chat, text) {
    const sent = /^(?:\/(?:start|vincular)\s+)?(\d{6})$/.exec(text.trim())?.[1];
    const cur = pairing();
    if (!sent || !cur) return false;
    if (sent !== cur.code) {
      if (++cur.tries >= PAIR_TRIES) { code = null; logger.warn('Telegram: demasiados códigos equivocados; se anuló el código de vinculación'); onChange(); }
      return false;
    }
    code = null;
    const name = oneLine([chat.first_name, chat.last_name].filter(Boolean).join(' ')).slice(0, 60) || 'Celular';
    db.setTelegramChats([...db.telegramChats().filter((c) => c.id !== String(chat.id)), { id: String(chat.id), name, at: new Date(now()).toISOString() }]);
    db.audit('telegram.paired', null, name);
    reloadChats();
    onChange();
    return true;
  }

  async function getMe(token) {
    const res = await fetchFn(`${API}/bot${token}/getMe`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return data.result;
    throw Object.assign(new Error('rechazado'), { status: res.status });
  }

  function stop() { bot?.stop(); bot = null; }
  /** Enciende el bot si hay token. No espera a que Telegram conteste. */
  function start() {
    stop();
    reloadChats();
    const token = tokenOf();
    if (!token) return;
    link = { ok: null, error: null };
    const mine = createTelegramBot({ token, allowed, api, download, pair, canEdit: () => db.telegramEdit(), logger, fetchFn, pollSeconds, onStatus: (s) => {
      if (bot !== mine) return; // un bot ya reemplazado no opina
      const changed = link.ok !== s.ok;
      link = { ok: s.ok, error: s.error ?? null };
      if (s.ok && !me) getMe(token).then((x) => { if (bot === mine) { me = x; onChange(); } }).catch(() => {});
      if (changed) onChange();
    } });
    bot = mine;
    mine.start().catch((e) => logger.error(`Telegram: ${String(e.message).split(token).join('***')}`));
  }

  async function setToken(token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token.trim())) throw new Error('Ese no parece un token de @BotFather (se ve así: 123456789:ABC…)');
    token = token.trim();
    let who;
    try { who = await getMe(token); } catch (e) {
      throw new Error([401, 404].includes(e.status) ? 'Telegram no reconoce ese token: cópialo completo desde @BotFather' : 'No se pudo hablar con Telegram: revisa tu conexión a internet');
    }
    setEnvVar(envFile, 'TELEGRAM_BOT_TOKEN', token);
    env.TELEGRAM_BOT_TOKEN = token;
    me = who; code = null;
    db.audit('telegram.token_set', null, `@${who.username}`); // jamás se registra el token
    start();
  }
  function removeToken() {
    stop();
    setEnvVar(envFile, 'TELEGRAM_BOT_TOKEN', null);
    delete env.TELEGRAM_BOT_TOKEN;
    db.setTelegramChats([]);
    me = null; code = null; link = { ok: null, error: null };
    reloadChats();
    db.audit('telegram.token_removed', null, '');
  }
  function newCode() {
    if (!bot) throw new Error('Primero conecta el bot');
    code = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: now() + PAIR_MS, tries: 0 };
  }
  function unpair(id) {
    const c = db.telegramChats().find((x) => x.id === String(id));
    if (!c) return false;
    db.setTelegramChats(db.telegramChats().filter((x) => x !== c && x.id !== c.id));
    db.audit('telegram.unpaired', null, c.name);
    reloadChats();
    return true;
  }
  /** Lo que ve la web: nunca el token. */
  function status() {
    const p = pairing();
    const own = db.telegramChats();
    const fixed = [...parseAllowed(env.TELEGRAM_ALLOWED_CHATS)].filter((id) => !own.some((c) => c.id === id));
    return {
      edit: db.telegramEdit(), configured: !!tokenOf(), running: !!bot, username: me?.username ?? null, ...link,
      chats: [...own.map((c) => ({ ...c, fixed: false })), ...fixed.map((id) => ({ id, name: `Chat ${id}`, at: null, fixed: true }))],
      pairing: p ? { code: p.code, expires_at: new Date(p.expires).toISOString(), link: me?.username ? `https://t.me/${me.username}?start=${p.code}` : null } : null,
    };
  }
  return { start, stop, setToken, removeToken, newCode, unpair, status, bot: () => bot };
}
