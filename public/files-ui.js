// Archivos que entregan los agentes: tarjetas en el chat, visor y biblioteca (vista «Archivos»).
// Las funciones de arriba son puras (sin DOM) para poder probarlas. Todo texto entra por textContent.
export const KINDS = [
  ['image', '🖼', 'Imágenes', 'png jpg jpeg gif webp avif svg'],
  ['video', '🎬', 'Videos', 'mp4 webm mov'],
  ['audio', '🎵', 'Audio', 'mp3 wav ogg m4a'],
  ['web', '🌐', 'Páginas web', 'html htm'],
  ['doc', '📄', 'Documentos', 'pdf md txt docx pptx srt vtt'],
  ['data', '📊', 'Tablas y datos', 'csv json xlsx xml'],
  ['other', '📦', 'Código y otros', ''],
];
const KIND_BY_EXT = new Map(KINDS.flatMap(([k, , , exts]) => exts.split(' ').filter(Boolean).map((e) => [e, k])));
const TEXT = new Set('md txt srt vtt csv json xml css js ts php py sql yml yaml sh ps1 bat ini log jsx tsx vue java cs'.split(' '));
export const extOf = (name) => (/\.([a-z0-9]{1,12})$/i.exec(name)?.[1] ?? '').toLowerCase();
export const kindOf = (name) => KIND_BY_EXT.get(extOf(name)) ?? 'other';
export const iconOf = (name) => KINDS.find(([k]) => k === kindOf(name))[1];
export const baseName = (name) => String(name).split('/').pop();

/** Clips de una misión en el orden en que se unirían: por nombre («toma 2» antes que «toma 10»), sin el video ya unido. */
export const JOINED = 'video-unido.mp4';
export const clipsOf = (files) => files.filter((f) => !f.media && /\.(mp4|mov|webm)$/i.test(f.name) && f.name !== JOINED)
  .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' }));

/** Solo la última versión de cada archivo de cada misión (la lista viene de la más reciente a la más antigua). */
export function latestFiles(list) {
  const seen = new Set();
  return [...list].sort((a, b) => b.id - a.id).filter((f) => { const k = f.media ? `pedido ${f.id}` : `${f.task_id}/${f.name}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function filterFiles(list, { q = '', kind = '', space = '', agent = '' } = {}) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((f) => (!kind || kindOf(f.name) === kind) && (!space || f.space === space) && (!agent || f.agent === agent)
    && words.every((w) => `${f.name} ${f.title} ${f.agent} #${f.task_id}`.toLowerCase().includes(w)));
}

/** Reparte los archivos entre las `answers` respuestas del agente: cada uno va en la burbuja en la que lo entregó. */
export function filesByAnswer(files, answers) {
  const out = Array.from({ length: Math.max(1, answers) }, () => []);
  for (const f of files) out[Math.min(f.turn, out.length - 1)].push(f);
  return out;
}

/** CSV → filas (comillas dobles, separador «,» «;» o tabulador según la primera línea). */
export function parseCsv(text, max = 500) {
  const first = text.split('\n', 1)[0];
  const sep = [';', '\t', ','].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); if (row.some((x) => x.trim())) rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (rows.length < max) { row.push(cell); if (row.some((x) => x.trim())) rows.push(row); }
  return rows;
}

const url = (f) => `/api/files/${f.id}`;
const NO_SUPPORT = 'El servidor en marcha es anterior a esta función: reinicia la oficina (Sistema → Resumen → Reiniciar).';

/** deps: { el, $, api, toast, guard, confirmDialog, fmtSize, when, agentPortrait, renderResult, openTask(id), spaces() } */
export function createFilesUi(deps) {
  const { el, $, api } = deps;
  const byTask = new Map(); // `${id}:${terminó}` → promesa con sus archivos
  const filter = { q: '', kind: '', space: '', agent: '' };
  let library = null; let error = ''; let sig = '';

  const filesOf = (t) => {
    const key = `${t.id}:${t.finished_at ?? ''}:${t.status}`;
    if (!byTask.has(key)) byTask.set(key, Promise.all([
      api(`/api/tasks/${t.id}/files`).catch(() => { byTask.delete(key); return []; }),
      api(`/api/tasks/${t.id}/media`).catch(() => []), // imágenes y videos pedidos que aún no son un archivo
    ]).then(([files, asked]) => [...files, ...asked.filter((m) => m.status !== 'done').map((m) => ({ ...m, media: true }))]));
    return byTask.get(key);
  };
  const button = (text, title, fn, cls = '') => el('button', { type: 'button', className: cls, textContent: text, title, onclick: deps.guard(fn) });
  const downloadLink = (f) => { const a = el('a', { className: 'btn', href: `${url(f)}?download=1`, textContent: '⬇', title: `Descargar ${baseName(f.name)}` }); a.setAttribute('download', baseName(f.name)); a.setAttribute('aria-label', `Descargar ${baseName(f.name)}`); return a; };

  /** Miniatura: la imagen, el primer cuadro del video o un icono. */
  function thumb(f) {
    const kind = kindOf(f.name);
    if (kind === 'image') return el('img', { src: url(f), alt: '', loading: 'lazy' });
    if (kind === 'video') { const v = el('video', { src: `${url(f)}#t=0.5`, preload: 'metadata', muted: true }); v.tabIndex = -1; return v; }
    return el('span', { className: 'fi-icon' }, el('span', { textContent: iconOf(f.name) }), el('small', { textContent: extOf(f.name).toUpperCase() || '—' }));
  }

  /** Imagen o video que el agente pidió y todavía no está generado. */
  function mediaCard(m) {
    const price = `~$${m.est_usd.toFixed(m.est_usd < 0.1 ? 3 : 2)}`;
    const state = m.status === 'running' ? (m.kind === 'video' ? 'Generándose… un video tarda varios minutos' : 'Generándose…') : m.status === 'failed' ? `No se generó: ${m.error}` : `Por generar · ${price}`;
    return el('div', { className: `file-card media ${m.status}` }, el('span', { className: 'fi-icon', textContent: m.kind === 'video' ? '🎬' : '🎨' }),
      el('div', { className: 'fi-info' }, el('b', { textContent: m.name }), el('span', { className: 'muted', textContent: [m.ratio, m.seconds && `${m.seconds} s`].filter(Boolean).join(' · ') }), el('span', { textContent: state })),
      ...(m.status === 'running' ? [] : [el('div', { className: 'fi-act' },
        button(`${m.status === 'failed' ? 'Reintentar' : 'Generar'} (${price})`, `Se cobra en tu cuenta de OpenRouter. Modelo: ${m.model}`, async () => { await api(`/api/media/${m.id}/generate`, { method: 'POST', body: '{}' }); deps.toast('Generando… aparecerá aquí al terminar', false); }, 'primary'),
        button('✖', 'Quitar este pedido', () => api(`/api/media/${m.id}`, { method: 'DELETE' })))]),
      el('details', {}, el('summary', { textContent: 'Ver el prompt' }), el('p', { textContent: m.prompt })));
  }

  function card(f, { full = false } = {}) {
    if (f.media) return mediaCard(f);
    const open = el('button', { type: 'button', className: 'fi-open', title: `Ver ${f.name}`, onclick: () => view(f) }, thumb(f));
    open.setAttribute('aria-label', `Ver ${f.name}`);
    const meta = [deps.fmtSize(f.size), f.version > 1 && `versión ${f.version}`].filter(Boolean).join(' · ');
    return el('div', { className: `file-card${full ? ' full' : ''}` }, open,
      el('div', { className: 'fi-info' },
        el('b', { textContent: baseName(f.name), title: f.name }),
        el('span', { className: 'muted', textContent: full ? `${meta} · ${deps.when(f.created_at)}` : meta }),
        ...(full ? [el('span', { className: 'fi-who' }, deps.agentPortrait(f.agent), el('span', { textContent: f.agent })), button(`#${f.task_id} ${f.title}`, 'Abrir la misión y su chat', () => deps.openTask(f.task_id), 'mini-link')] : [])),
      el('div', { className: 'fi-act' }, button('Ver', `Ver ${f.name}`, () => view(f)), downloadLink(f),
        ...(full ? [button('🗑', 'Quitar de la biblioteca', () => remove(f), 'danger')] : [])));
  }

  const strip = (files) => el('div', { className: 'chat-files' }, ...files.map((f) => card(f)));

  /** Bloque «Archivos» de una misión para los paneles: aparece solo si entregó algo. */
  function block(t) {
    const box = el('div', { className: 'files-block', hidden: true });
    filesOf(t).then((all) => { const files = latestFiles(all); if (files.length) { box.hidden = false; box.replaceChildren(el('h3', { textContent: `Archivos entregados (${files.filter((f) => !f.media).length})` }), strip(files));
      const clips = clipsOf(files);
      if (clips.length > 1) box.append(button(`🎬 Unir ${clips.length} videos en uno`, 'Elige el orden y crea un solo MP4', () => joinDialog(t, clips)));
    } });
    return box;
  }

  /** Orden de los clips y unión. El servidor avisa por WebSocket cuando el archivo nuevo está listo. */
  function joinDialog(t, clips) {
    const d = $('#join-dialog'); const err = d.querySelector('.form-error'); const go = $('#join-go');
    let list = [...clips];
    const draw = () => {
      const move = (i, to) => { list.splice(to, 0, ...list.splice(i, 1)); draw(); };
      const small = (text, title, fn, disabled) => { const b = button(text, title, fn); b.disabled = disabled; b.setAttribute('aria-label', title); return b; };
      $('#join-list').replaceChildren(...list.map((f, i) => el('li', {}, el('div', {}, el('span', { textContent: f.name }),
        small('↑', `Subir ${f.name}`, () => move(i, i - 1), i === 0), small('↓', `Bajar ${f.name}`, () => move(i, i + 1), i === list.length - 1),
        small('✕', `No incluir ${f.name}`, () => { list = list.filter((x) => x !== f); draw(); }, false)))));
      go.disabled = list.length < 2;
      go.textContent = `Unir ${list.length} videos`;
    };
    err.textContent = '';
    for (const b of d.querySelectorAll('[data-close]')) b.onclick = () => d.close();
    go.onclick = async () => {
      err.textContent = ''; go.disabled = true; go.textContent = 'Uniendo…';
      try {
        const f = await api(`/api/tasks/${t.id}/join-videos`, { method: 'POST', body: JSON.stringify({ files: list.map((x) => x.id) }) });
        d.close(); deps.toast('Videos unidos', false); view(f);
      } catch (e) { err.textContent = e.message; draw(); }
    };
    draw();
    d.showModal();
  }

  async function remove(f) {
    if (!(await deps.confirmDialog('Quitar archivo', `Se borrará la copia de «${f.name}» guardada en la oficina. Si el agente lo dejó en una carpeta tuya, ese archivo no se toca.`))) return;
    await api(url(f), { method: 'DELETE' });
    deps.toast('Archivo quitado', false);
    await refresh();
  }

  // ---------- visor ----------
  async function content(f) {
    const kind = kindOf(f.name);
    if (kind === 'image') return el('img', { src: url(f), alt: f.name });
    if (kind === 'video') return el('video', { src: url(f), controls: true });
    if (kind === 'audio') return el('audio', { src: url(f), controls: true });
    if (kind === 'web' || extOf(f.name) === 'pdf') {
      const frame = el('iframe', { src: url(f), title: f.name });
      if (kind === 'web') frame.setAttribute('sandbox', ''); // la página se ve, pero sus scripts no se ejecutan
      return frame;
    }
    if (!TEXT.has(extOf(f.name))) return el('p', { className: 'empty', textContent: 'Este tipo de archivo no se puede ver aquí: descárgalo para abrirlo.' });
    const res = await fetch(url(f));
    if (!res.ok) throw new Error('El archivo ya no está disponible');
    const text = await res.text();
    if (extOf(f.name) === 'md') return deps.renderResult(el('div', { className: 'fv-text' }), text, '(vacío)');
    if (extOf(f.name) === 'csv') {
      const [head = [], ...rows] = parseCsv(text);
      return el('div', { className: 'fv-table' }, el('table', {}, el('thead', {}, el('tr', {}, ...head.map((c) => el('th', { textContent: c })))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', { textContent: c })))))));
    }
    return el('pre', { className: 'fv-text', textContent: text });
  }

  async function view(f) {
    const d = $('#file-view'); const box = $('#fv-body');
    $('#fv-title').textContent = baseName(f.name);
    $('#fv-meta').textContent = [f.agent, deps.fmtSize(f.size), f.version > 1 && `versión ${f.version}`, kindOf(f.name) === 'web' && 'vista segura, sin scripts: descárgala para verla completa'].filter(Boolean).join(' · ');
    $('#fv-actions').replaceChildren(downloadLink(f), el('a', { className: 'btn', href: url(f), target: '_blank', rel: 'noopener', textContent: '↗ Pestaña nueva' }));
    box.replaceChildren(el('p', { className: 'empty', textContent: 'Cargando…' }));
    d.dataset.file = String(f.id);
    if (!d.open) d.showModal();
    let node;
    try { node = await content(f); } catch (e) { node = el('p', { className: 'empty', textContent: e.message }); }
    if (d.dataset.file === String(f.id)) box.replaceChildren(node); // pudiste abrir otro mientras cargaba
  }

  // ---------- biblioteca ----------
  async function refresh() {
    byTask.clear();
    try { library = await api('/api/files'); error = ''; } catch (e) { library = []; error = e.status === 404 ? NO_SUPPORT : e.message; }
    render();
  }

  function render() {
    if (!library) return;
    const all = latestFiles(library);
    const inSpace = filterFiles(all, { space: filter.space });
    const agents = [...new Set(inSpace.map((f) => f.agent))].sort();
    if (filter.agent && !agents.includes(filter.agent)) filter.agent = '';
    const shown = filterFiles(all, filter);
    const next = JSON.stringify([filter, error, all.length, shown.map((f) => f.id)]);
    if (next === sig) return;
    sig = next;
    $('#fl-agent').replaceChildren(el('option', { value: '', textContent: 'Todos los agentes' }), ...agents.map((a) => el('option', { value: a, textContent: a })));
    $('#fl-agent').value = filter.agent;
    $('#fl-space').value = filter.space;
    $('#fl-kinds').replaceChildren(...[['', '', 'Todo'], ...KINDS].map(([k, icon, label]) => {
      const n = k ? inSpace.filter((f) => kindOf(f.name) === k).length : inSpace.length;
      if (k && !n && filter.kind !== k) return null;
      const b = el('button', { type: 'button', textContent: `${icon} ${label} (${n})`.trim(), onclick: () => { filter.kind = k; render(); } });
      b.setAttribute('aria-pressed', String(filter.kind === k));
      return b;
    }).filter(Boolean));
    $('#fl-count').textContent = shown.length === inSpace.length ? '' : `${shown.length} de ${inSpace.length}`;
    $('#fl-list').replaceChildren(...(shown.length ? shown.map((f) => card(f, { full: true })) : [el('p', { className: 'empty', textContent: error || (inSpace.length ? 'Nada coincide con el filtro.' : 'Aún no hay archivos. Cuando un agente te entregue uno (una imagen, un guion, una tabla…) aparecerá en su chat y también aquí.') })]));
  }

  function setup() {
    const sel = $('#fl-space');
    sel.replaceChildren(el('option', { value: '', textContent: 'Todos los modos' }), ...deps.spaces().map((s) => el('option', { value: s.id, textContent: `${s.icon} ${s.label}` })));
    $('#fl-q').addEventListener('input', (e) => { filter.q = e.target.value; render(); });
    sel.onchange = () => { filter.space = sel.value; render(); };
    $('#fl-agent').onchange = (e) => { filter.agent = e.target.value; render(); };
    const d = $('#file-view');
    for (const b of d.querySelectorAll('[data-close]')) b.onclick = () => d.close();
    d.addEventListener('close', () => { if (d.open) return; delete d.dataset.file; $('#fv-body').replaceChildren(); }); // detiene el video; si ya abriste otro archivo, no lo toca
  }

  return { filesOf, strip, block, refresh, render, setup, view, forget: () => byTask.clear(), setSpace: (s) => { filter.space = s; filter.agent = ''; render(); } };
}
