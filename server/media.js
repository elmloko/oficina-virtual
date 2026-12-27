// Imágenes y videos reales. El agente los pide dentro de su respuesta y la oficina los genera con OpenRouter (de pago), con la clave
// OPENROUTER_API_KEY que nunca ve el agente. Nada se paga sin que pulses «Generar», salvo que enciendas las imágenes automáticas,
// y hay un tope diario. El resultado entra como un archivo entregado más. Documentación: openrouter.ai/docs (Image / Video Generation).
import { cleanName, extOf } from './attachments.js';
import { agentSpaces } from '../public/spaces.js';

const API = 'https://openrouter.ai/api/v1';
const VIDEO_URL_RE = /^https:\/\/(?:(?:eu|us)\.)?openrouter\.ai\/api\/v1\/videos\//; // la clave solo viaja a estas direcciones
const MAX_PER_ANSWER = 8;
const MAX_PROMPT = 4000;
const MAX_BYTES = 50 * 1024 * 1024;
const VIDEO_TIMEOUT_MS = 30 * 60_000;
export const RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '5:4', '4:3', '3:2', '16:9', '21:9'];

/** Precios de referencia de diciembre de 2026: sirven para avisarte y para el tope; lo cobrado de verdad lo dice OpenRouter. */
export const IMAGE_MODELS = [
  { id: 'meta/muse-image-2', label: 'Muse Image 2 · económico', usd: 0.01 },
  { id: 'bytedance-seed/seedream-5-5', label: 'Seedream 5.5 · equilibrado', usd: 0.035 },
  { id: 'qwen/qwen-image-2.1-pro', label: 'Qwen Image 2.1 Pro · mejor calidad', usd: 0.046 },
];
const VEO = { seconds: [4, 6, 8], ratios: ['16:9', '9:16'], resolution: '720p' };
export const VIDEO_MODELS = [
  { id: 'google/veo-3.1-lite', label: 'Veo 3.1 Lite · económico', perSecond: 0.05, ...VEO },
  { id: 'google/veo-3.1-fast', label: 'Veo 3.1 Fast · equilibrado', perSecond: 0.10, ...VEO },
  { id: 'alibaba/wan-3.0', label: 'Wan 3.0 · también cuadrado', perSecond: 0.10, seconds: [4, 5, 6, 8, 10], ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'], resolution: '720p' },
  { id: 'google/veo-3.1', label: 'Veo 3.1 · máxima calidad', perSecond: 0.40, ...VEO },
];
export const DEFAULTS = { enabled: true, auto_images: false, daily_usd: 2, image_model: IMAGE_MODELS[1].id, video_model: VIDEO_MODELS[0].id };

const BLOCK_RE = /^[ \t]*<<<[ \t]*(IMAGEN|VIDEO):?[ \t]+([^\r\n]+)\r?\n([\s\S]*?)\r?\n?[ \t]*\1>>>[ \t]*$/gm;
/** Separa los pedidos de la respuesta. Devuelve { text, items: [{ kind, name, prompt, ratio, seconds }] }. */
export function parseMedia(raw) {
  const items = [];
  const text = String(raw ?? '').replace(BLOCK_RE, (whole, word, head, body) => {
    const kind = word === 'VIDEO' ? 'video' : 'image';
    const ratio = /(?:^|\s)(\d{1,2}:\d{1,2})(?=\s|$)/.exec(head)?.[1] ?? null;
    const seconds = kind === 'video' ? Number(/(?:^|\s)(\d{1,2})\s*s(?=\s|$)/i.exec(head)?.[1]) || null : null;
    const base = cleanName(head.replace(/(?:^|\s)\d{1,2}:\d{1,2}(?=\s|$)/g, ' ').replace(/(?:^|\s)\d{1,2}\s*s(?=\s|$)/gi, ' ').replace(/[`*"«»]+/g, '')).replace(/\.[a-z0-9]{1,5}$/i, '').trim();
    const prompt = body.trim().slice(0, MAX_PROMPT);
    if (!base || !prompt || items.length >= MAX_PER_ANSWER) return whole;
    const name = `${base}.${kind === 'video' ? 'mp4' : 'png'}`;
    items.push({ kind, name, prompt, ratio: RATIOS.includes(ratio) ? ratio : null, seconds });
    return `${kind === 'video' ? '🎬' : '🎨'} **${name}** (${kind === 'video' ? 'video' : 'imagen'} por generar)`;
  });
  return { text: items.length ? text.trim() : String(raw ?? ''), items };
}

/** Instrucciones para el agente. */
export const mediaPrompt = (video) => [
  '--- Imágenes y videos ---',
  'Esta oficina SÍ genera imágenes y videos reales con IA; vale por encima de cualquier indicación de que no puedes hacerlo. Cuando el encargo necesite una fotografía, una ilustración o un clip, pídelo con este formato exacto, sin bloque de código, un bloque por pieza:',
  '<<<IMAGEN nombre-claro.png 4:5', '(prompt completo: sujeto, escena, encuadre, luz, estilo, colores y espacio para el texto)', 'IMAGEN>>>',
  `<<<VIDEO nombre-claro.mp4 9:16 ${video.seconds.at(-1)}s`, '(prompt de UNA toma: sujeto, acción, cámara, luz, estilo y sonido)', 'VIDEO>>>',
  `Proporciones de imagen: ${RATIOS.join(', ')}. De video: ${video.ratios.join(', ')}, de ${video.seconds.join(', ')} segundos; un video más largo son varias tomas, un bloque cada una. Cada pieza cuesta dinero y el usuario la aprueba: pide solo las necesarias (máximo ${MAX_PER_ANSWER}) y di que quedan por generar, no que ya están hechas.`,
  'Los textos largos, precios y logotipos salen mal en una imagen generada: para eso entrega un SVG o HTML. No pidas la imagen de personas reales ni marcas ajenas. Para corregir una pieza, vuelve a pedirla con el mismo nombre.',
].join('\n');

const nearest = (list, n) => list.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
const ratioNum = (r) => { const [a, b] = r.split(':').map(Number); return Math.log(a / b); };
/** Comprueba por su contenido qué es lo que llegó. Devuelve la extensión, o null. */
export function sniff(buf) {
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  return null;
}

/** `save(taskId, nombre, Buffer, turno)` guarda el archivo entregado y devuelve su fila (o null si es idéntico al anterior). */
export function createMedia({ db, save, env = process.env, fetchFn = fetch, logger, onChange = () => {}, pollMs = 10_000 }) {
  const key = () => env.OPENROUTER_API_KEY?.trim() || null;
  const redact = (s) => { const k = key(); return k ? String(s).split(k).join('***') : String(s); };
  const settings = () => {
    const s = { ...DEFAULTS, ...db.mediaSettings() };
    if (!IMAGE_MODELS.some((m) => m.id === s.image_model)) s.image_model = DEFAULTS.image_model;
    if (!VIDEO_MODELS.some((m) => m.id === s.video_model)) s.video_model = DEFAULTS.video_model;
    return s;
  };
  const modelFor = (kind) => { const s = settings(); return kind === 'video' ? VIDEO_MODELS.find((m) => m.id === s.video_model) : IMAGE_MODELS.find((m) => m.id === s.image_model); };
  const on = () => !!key() && settings().enabled;
  /** Solo se ofrece a los agentes que trabajan en marketing: al resto no le sirve y le llenaría el encargo. */
  const offered = (task) => on() && task.kind !== 'objective' && !task.consult_of && !task.review_of && (task.space === 'marketing' || agentSpaces(task.agent, db.agentSpaces()).includes('marketing'));
  const alive = new Set(); // en curso en este proceso

  /** Lo que se pedirá de verdad, ajustado a lo que admite el modelo elegido ahora, y su costo aproximado. */
  function plan(row) {
    const m = modelFor(row.kind);
    if (row.kind === 'image') return { model: m.id, ratio: row.ratio ?? '1:1', seconds: null, usd: m.usd };
    const seconds = nearest(m.seconds, row.seconds ?? 8);
    const want = row.ratio ?? '9:16';
    const ratio = m.ratios.includes(want) ? want : m.ratios.reduce((a, b) => (Math.abs(ratioNum(b) - ratioNum(want)) < Math.abs(ratioNum(a) - ratioNum(want)) ? b : a));
    return { model: m.id, ratio, seconds, resolution: m.resolution, usd: Math.round(m.perSecond * seconds * 1000) / 1000 };
  }
  const view = (r) => { const p = ['pending', 'failed'].includes(r.status) ? plan(r) : { model: r.model, ratio: r.ratio, seconds: r.seconds, usd: r.est_usd };
    return { id: r.id, task_id: r.task_id, kind: r.kind, name: r.name, prompt: r.prompt, turn: r.turn, status: r.status, error: r.error, model: p.model, ratio: p.ratio, seconds: p.seconds, est_usd: p.usd, cost_usd: r.cost_usd, file_id: r.file_id, created_at: r.created_at }; };

  /** Saca los pedidos de una respuesta y los deja por generar. Devuelve el texto sin los bloques. */
  function collect(task, result, turn) {
    if (!offered(task)) return result;
    const { text, items } = parseMedia(result);
    for (const it of items) {
      db.media.dropPending(task.id, it.name); // si lo vuelve a pedir con el mismo nombre, manda el último
      const row = db.media.add({ ...it, task_id: task.id, turn });
      if (it.kind === 'image' && settings().auto_images) { try { generate(row.id); } catch (e) { logger.warn(`Imagen «${it.name}» sin generar: ${e.message}`); } }
    }
    if (items.length) onChange(task.id);
    return text;
  }
  const history = (taskId) => {
    const rows = db.media.ofTask(taskId);
    return rows.length ? ['--- Imágenes y videos que ya pediste (para corregir uno, pídelo otra vez con el mismo nombre) ---', ...rows.slice(-12).map((r) => `- «${r.name}» (${{ pending: 'por generar', running: 'generándose', done: 'generado', failed: `falló: ${r.error}` }[r.status]}): ${r.prompt.slice(0, 600)}`)].join('\n') : '';
  };
  const promptFor = (task) => (offered(task) ? [history(task.id), mediaPrompt(modelFor('video'))].filter(Boolean).join('\n\n') : '');

  // ---------- OpenRouter ----------
  function explain(status, data) {
    const msg = String(data?.error?.message ?? data?.error ?? '').slice(0, 300);
    if (status === 402) return data?.error?.metadata?.limit_source === 'openrouter_in_flight_budget' ? 'OpenRouter está ocupado con tus otros pedidos: espera un momento y reintenta' : 'Tu cuenta de OpenRouter no tiene saldo suficiente: recárgala en openrouter.ai/credits';
    if (status === 401) return 'OpenRouter no acepta la clave: revísala en Sistema → Motores y modelos';
    if (status === 403) return `OpenRouter no lo permite (límite de la clave o contenido rechazado)${msg ? `: ${msg}` : ''}`;
    if (status === 429) return 'Demasiados pedidos seguidos a OpenRouter: espera un momento y reintenta';
    return msg || `OpenRouter respondió ${status}`;
  }
  async function call(url, { body, timeout = 60_000 } = {}) {
    const res = await fetchFn(url, { method: body ? 'POST' : 'GET', redirect: 'error', headers: { Authorization: `Bearer ${key()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    if (res.ok) return res;
    throw Object.assign(new Error(explain(res.status, await res.json().catch(() => ({})))), { status: res.status });
  }

  async function finish(row, buf, cost) {
    const ext = buf.length && buf.length <= MAX_BYTES ? sniff(buf) : null;
    if (!ext || (ext === 'mp4') !== (row.kind === 'video')) throw Object.assign(new Error('Lo que llegó no es una pieza válida'), { cost });
    if (!db.getTask(row.task_id)) return; // borraste la misión mientras se generaba
    const name = `${row.name.slice(0, -(extOf(row.name).length + 1))}.${ext}`;
    const f = await save(row.task_id, name, buf, row.turn);
    db.media.update(row.id, { status: 'done', cost_usd: cost ?? row.est_usd, file_id: f?.id ?? null, error: null });
    logger.info(`Misión #${row.task_id}: ${name} generado con ${row.model}${cost != null ? ` ($${cost.toFixed(3)})` : ''}`);
  }
  async function makeImage(row) {
    const data = await (await call(`${API}/images`, { body: { model: row.model, prompt: row.prompt, aspect_ratio: row.ratio }, timeout: 5 * 60_000 })).json();
    const b64 = data.data?.[0]?.b64_json;
    if (!b64) throw Object.assign(new Error('OpenRouter no devolvió ninguna imagen'), { cost: data.usage?.cost });
    await finish(row, Buffer.from(b64, 'base64'), data.usage?.cost);
  }
  async function makeVideo(row) {
    let url = row.job_url;
    if (!url) {
      const job = await (await call(`${API}/videos`, { body: { model: row.model, prompt: row.prompt, aspect_ratio: row.ratio, duration: row.seconds, resolution: plan(row).resolution ?? '720p' } })).json();
      url = new URL(job.polling_url ?? `${API}/videos/${encodeURIComponent(job.id)}`, API).href;
      if (!VIDEO_URL_RE.test(url)) throw new Error('OpenRouter devolvió una dirección inesperada');
      db.media.update(row.id, { job_url: url }); // si se reinicia la oficina, se retoma sin volver a pagar
    }
    const end = Date.now() + VIDEO_TIMEOUT_MS;
    for (;;) {
      await new Promise((r) => { setTimeout(r, pollMs).unref?.(); });
      let st;
      try { st = await (await call(url)).json(); } catch (e) { if ((e.status && e.status < 500 && e.status !== 429) || Date.now() > end) throw e; continue; } // un corte de red no pierde el video
      if (st.status === 'completed') {
        const file = st.unsigned_urls?.[0];
        if (!VIDEO_URL_RE.test(file ?? '')) throw Object.assign(new Error('OpenRouter devolvió una dirección inesperada'), { cost: st.usage?.cost });
        const res = await call(file, { timeout: 5 * 60_000 });
        if (Number(res.headers.get('content-length')) > MAX_BYTES) throw Object.assign(new Error('El video pesa más de 50 MB'), { cost: st.usage?.cost });
        return finish(row, Buffer.from(await res.arrayBuffer()), st.usage?.cost);
      }
      if (['failed', 'cancelled', 'expired'].includes(st.status)) throw Object.assign(new Error(String(st.error?.message ?? st.error ?? 'OpenRouter no pudo generar el video').slice(0, 300)), { cost: st.usage?.cost ?? 0 });
      if (Date.now() > end) throw new Error('El video tardó más de 30 minutos');
    }
  }
  async function work(row) {
    alive.add(row.id);
    try { await (row.kind === 'video' ? makeVideo(row) : makeImage(row)); } catch (e) {
      const msg = e.name === 'TimeoutError' ? 'OpenRouter tardó demasiado en responder' : /fetch failed/i.test(e.message) ? 'No se pudo conectar con OpenRouter: revisa tu internet' : redact(e.message);
      // sin respuesta de OpenRouter no se sabe si cobró: se cuenta para el tope, por prudencia
      db.media.update(row.id, { status: 'failed', error: msg, cost_usd: e.cost ?? (e.status ? 0 : db.media.get(row.id)?.est_usd ?? 0) });
      logger.warn(`Misión #${row.task_id}: no se generó «${row.name}»: ${msg}`);
    } finally { alive.delete(row.id); onChange(row.task_id); }
  }

  /** Empieza a generar (no espera). Lanza un error si no se puede. */
  function generate(id) {
    const row = db.media.get(id);
    if (!row) throw Object.assign(new Error('Ese pedido ya no existe'), { status: 404 });
    if (!key()) throw new Error('Falta la clave de OpenRouter: ponla en Sistema → Motores y modelos');
    if (!settings().enabled) throw new Error('La generación está apagada en Sistema → Ajustes → Imágenes y videos');
    if (!['pending', 'failed'].includes(row.status)) throw new Error(row.status === 'done' ? 'Esa pieza ya está generada' : 'Esa pieza ya se está generando');
    const p = plan(row);
    const spent = db.media.spentToday();
    if (spent + p.usd > settings().daily_usd + 1e-9) throw new Error(`Llegarías al tope de hoy: llevas $${spent.toFixed(2)} de $${settings().daily_usd.toFixed(2)} y esta pieza cuesta unos $${p.usd.toFixed(2)}. Súbelo en Sistema → Ajustes → Imágenes y videos`);
    db.media.update(id, { status: 'running', error: null, model: p.model, ratio: p.ratio, seconds: p.seconds, est_usd: p.usd, spent_before: row.spent_before + (row.cost_usd ?? 0), cost_usd: null, job_url: null, started_at: new Date().toISOString() });
    db.audit('media.generate', row.task_id, `${row.name} · ${p.model} · ~$${p.usd}`);
    const now = db.media.get(id);
    work(now);
    onChange(row.task_id);
    return view(now);
  }
  /** Al arrancar: retoma los videos que quedaron a medias; una imagen interrumpida no se puede recuperar. */
  function resume() {
    for (const r of db.media.running()) {
      if (alive.has(r.id)) continue;
      if (r.job_url && VIDEO_URL_RE.test(r.job_url) && key()) work(r);
      else db.media.update(r.id, { status: 'failed', error: 'La oficina se cerró mientras se generaba. Puede que se haya cobrado.', cost_usd: r.est_usd });
    }
  }
  function remove(id) {
    const r = db.media.get(id);
    if (!r) throw Object.assign(new Error('Ese pedido ya no existe'), { status: 404 });
    if (!['pending', 'failed'].includes(r.status)) throw new Error('Solo se puede quitar lo que no se ha generado');
    db.media.update(id, { hidden: 1 }); // se oculta: lo gastado sigue contando para el tope
    onChange(r.task_id);
  }

  function setSettings(patch) {
    const next = { ...settings() };
    for (const k of ['enabled', 'auto_images']) if (patch[k] !== undefined) { if (typeof patch[k] !== 'boolean') throw new Error(`${k} debe ser true o false`); next[k] = patch[k]; }
    if (patch.daily_usd !== undefined) { const n = Number(patch.daily_usd); if (patch.daily_usd === '' || !Number.isFinite(n) || n < 0 || n > 500) throw new Error('El tope diario debe estar entre 0 y 500 USD'); next.daily_usd = n; }
    if (patch.image_model !== undefined) { if (!IMAGE_MODELS.some((m) => m.id === patch.image_model)) throw new Error('Modelo de imagen desconocido'); next.image_model = patch.image_model; }
    if (patch.video_model !== undefined) { if (!VIDEO_MODELS.some((m) => m.id === patch.video_model)) throw new Error('Modelo de video desconocido'); next.video_model = patch.video_model; }
    db.setMediaSettings(next);
    db.audit('media.settings', null, `${next.enabled ? 'encendido' : 'apagado'} · tope $${next.daily_usd}`);
  }
  const status = () => ({ ...settings(), configured: !!key(), spent_today: db.media.spentToday(), image_models: IMAGE_MODELS, video_models: VIDEO_MODELS });
  /** Saldo de la cuenta de OpenRouter, en USD. */
  async function balance() {
    if (!key()) throw new Error('Falta la clave de OpenRouter');
    let d;
    try { d = (await (await call(`${API}/credits`, { timeout: 15_000 })).json()).data; } catch (e) { throw new Error(redact(e.message)); }
    return { usd: Math.max(0, (d?.total_credits ?? 0) - (d?.total_usage ?? 0)) };
  }
  return { collect, promptFor, generate, remove, resume, setSettings, status, balance, ofTask: (id) => db.media.ofTask(id).filter((r) => !r.hidden).map(view) };
}
