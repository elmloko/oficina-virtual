// Pestaña «Reuniones»: captura el micrófono (y el sonido de la PC si se comparte), manda el audio al servidor local y muestra quién dice qué.
import { paintUi, setupSkins } from './skin-picker.js';
import { choosePortrait } from './portraits.js';
import { speakerName, clock, turns, talkTime, meetingToText, meetingToMarkdown, notesToMarkdown, noteSections, withNames, splitCitations, pickLanguage, turnTranslation, lineAt, pendingTasks, taskMission } from './meeting-text.js';
import { createPlayer } from './meeting-player.js';
import { CREW, castCrew, createScene, crewById, crewKey, crewUrl } from './meeting-crew.js';
import { decodeFile, RATE, sendPcm } from './meeting-import.js';

const MAX_PENDING = 600; // segundos de audio que se guardan si el servidor no responde (p. ej. mientras se reinicia)
const COLORS = ['--gold', '--blue', '--green', '--violet', '--red', '--text'];
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const store = { get(k) { try { return localStorage.getItem(`oficina.reunion.${k}`); } catch { return null; } }, set(k, v) { try { localStorage.setItem(`oficina.reunion.${k}`, v); } catch { /* sin almacenamiento */ } } };

let list = [];
let models = null;
let engines = []; // motores que pueden escribir las notas
let kinds = []; // tipos de reunión, con los apartados que añade cada uno
let tab = 'lines';
let askAll = false; // vista «Preguntar» sobre todas las reuniones
let hit = null; // frase resaltada al llegar desde una búsqueda o una cita
let found = null; // resultados de la búsqueda
let cur = null; // reunión abierta, con sus frases; null = inicio
let editing = null; // id de la frase que se está corrigiendo
let soon = null; // { id, text, tr } lo que se está diciendo ahora mismo en esa reunión (provisional)
let rec = null; // captura en curso: { id, ctx, stream, pc, node, queue, offset, paused, sending }
let importing = null; // { id, name, pct, stop } archivo que se está leyendo
let busy = false;



// ---------- servidor ----------
const showError = (msg = '') => { $('#error').textContent = msg; };
async function api(method, path, body) {
  const raw = body instanceof Int16Array;
  const res = await fetch(`/api/meetings${path}`, { method, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }, body: raw ? body : body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `Error ${res.status}`), { status: res.status });
  return json;
}
/** Ejecuta una acción del usuario y muestra el motivo si falla. */
const act = (fn) => async (...a) => { showError(); try { return await fn(...a); } catch (e) { showError(e.message === 'Failed to fetch' ? 'La oficina no responde. ¿Está encendida?' : e.message); } };

async function refresh() {
  ({ meetings: list, models, engines, kinds = [] } = await api('GET', ''));
  if (cur && list.some((m) => m.id === cur.id)) cur = await api('GET', `/${cur.id}`); else cur = null;
  render();
}
const open = act(async (id) => { editing = hit = null; askAll = false; cur = await api('GET', `/${id}`); tab = cur.digest && rec?.id !== id ? 'notes' : 'lines'; $('#make-box').open = !cur.digest; render(true); });
/** Abre la reunión en lo que se dijo en ese momento. */
const goTo = act(async (id, t) => {
  await open(id);
  if (t == null || cur?.id !== id) return;
  tab = 'lines';
  hit = (lineAt(cur.lines, t + 0.99) ?? cur.lines[0])?.id;
  render();
  $('.mt-line.hit')?.scrollIntoView({ block: 'center' });
});

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  let first = true;
  ws.onopen = () => { if (first) act(refresh)(); first = false; }; // también al reconectar: recupera lo que se perdió
  ws.onclose = () => setTimeout(connect, 2000);
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'meeting-partial') { soon = m.text ? { id: m.id, text: m.text, tr: '' } : null; if (cur?.id === m.id) { renderSoon(); translateSoon(); } }
    if (m.type === 'meeting-line') {
      if (soon?.id === m.id) soon = null;
      if (cur?.id === m.id && !cur.lines.some((l) => l.id === m.line.id)) { cur.lines.push(m.line); renderLines(); renderPeople(); renderBar(); if ($('#chat-form button').disabled) renderChat(); translate(); }
    }
    if (m.type === 'meeting') {
      const i = list.findIndex((x) => x.id === m.meeting.id);
      if (i < 0) list.unshift(m.meeting); else list[i] = { ...list[i], ...m.meeting };
      if (cur?.id === m.meeting.id) act(async () => { cur = await api('GET', `/${cur.id}`); render(); })(); else { renderList(); renderHome(); }
    }
    if (m.type === 'meeting-deleted') { list = list.filter((x) => x.id !== m.id); if (cur?.id === m.id) cur = null; if (rec?.id === m.id) release(); render(); }
    if (m.type === 'meeting-translated' && cur?.id === m.id) { for (const x of m.items) Object.assign(cur.lines.find((l) => l.id === x.id) ?? {}, x); renderLines(); }
    if (m.type === 'meeting-chat' && m.scope === scopeNow()) loadChat();
    if (m.type === 'meeting-models') { models = m.models; render(); }
    if (m.type === 'meeting-error') showError(m.error);
  };
}

// ---------- pintar ----------
const color = (n) => `var(${COLORS[(n - 1) % COLORS.length]})`;
const colorName = (n) => COLORS[(n - 1) % COLORS.length].slice(2);
const when = (m) => new Date(`${m.created_at.replace(' ', 'T')}Z`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// Personaje de cada voz: se reparte solo y se puede cambiar; la elección queda en este navegador.
const chosen = () => { try { return JSON.parse(store.get('crew')) ?? {}; } catch { return {}; } };
/** Voces de una reunión. En la lista solo se sabe cuántas son: primero las que tienen nombre. */
const voices = (m) => (m.lines ? talkTime(m.lines).map(([n]) => n) : [...new Set([...Object.keys(m.names ?? {}).map(Number), ...Array.from({ length: m.people ?? 0 }, (_, i) => i + 1)])].slice(0, m.people ?? 0).sort((a, b) => a - b));
let casts = new WeakMap(); // reunión → reparto: se consulta en cada intervención
function castOf(m) {
  const key = `${m.lines?.length ?? m.people}|${JSON.stringify(m.names)}`;
  if (casts.get(m)?.key !== key) casts.set(m, { key, cast: castCrew(m, voices(m), chosen()) });
  return casts.get(m).cast;
}
const portrait = (id, cls = 'mt-face') => { const f = el('span', { className: cls }, el('img', { src: crewUrl(id), alt: '', width: 44, height: 44 })); f.setAttribute('aria-hidden', 'true'); return f; };
const face = (m, n) => portrait(castOf(m)[n]);
function pickCrew(n) {
  const m = cur; const now = castOf(m)[n];
  const hint = m.names[n] ? `Se usará para ${m.names[n]} en todas tus reuniones.` : 'Si luego le pones nombre, lo conservará en las demás reuniones.';
  choosePortrait(speakerName(m, n), now, hint, id => {
    store.set('crew', JSON.stringify({ ...chosen(), [crewKey(m, n)]: id }));
    casts = new WeakMap();
    render();
  });
}
/** Al poner nombre, el personaje elegido pasa a esa persona; si ya tenía uno, manda el suyo. */
function keepCrew(m, n, name) {
  const all = chosen(); const id = all[crewKey(m, n)]; const key = crewKey({ ...m, names: { [n]: name.trim() } }, n);
  if (id && name.trim() && !all[key]) store.set('crew', JSON.stringify({ ...all, [key]: id }));
  casts = new WeakMap();
}
/** Voz que se oye ahora: la de la grabación que suena o, en vivo, la última frase recién dicha. */
function talking() {
  if (!cur) return null;
  const t = player.playing ? $('#audio').currentTime : rec?.id === cur.id && !rec.paused ? rec.offset / RATE - 2.5 : null;
  const l = t == null ? null : lineAt(cur.lines, t);
  return l && t <= l.end + 0.4 ? l.speaker : null;
}
const homeScene = createScene($('#home-scene'), () => ({ crew: CREW.map((c, i) => ({ id: c.id, color: colorName(i + 1), talk: false })).slice(0, Math.max(3, Math.floor($('#home-scene').clientWidth / 100))), active: !!rec && !rec.paused }), 3);
const roomScene = createScene($('#room-scene'), () => {
  const now = talking(); const cast = cur ? castOf(cur) : {};
  return { crew: cur ? voices(cur).slice(0, 8).map((n) => ({ id: cast[n], color: colorName(n), talk: n === now })) : [], active: now != null || (soon?.id === cur?.id && !!soon) };
}, 2);
let firstSkin = true;
setupSkins((sk) => {
  paintUi(sk.ui);
  if (!firstSkin) { homeScene.draw(); roomScene.draw(); }
  firstSkin = false;
});

function render(scroll = false) {
  const ready = !!models?.ready;
  const home = !cur && !askAll;
  $('#setup').hidden = !models || ready;
  $('#home').hidden = !models || !home || (!ready && !list.length);
  $('#meeting').hidden = !cur || askAll;
  $('#ask-all').hidden = !askAll;
  for (const [id, on] of [['#home-open', home], ['#ask-open', askAll]]) $(id).setAttribute('aria-current', String(on));
  $('#download').hidden = !!models?.downloading;
  $('#dl').hidden = !models?.downloading;
  if (models?.downloading) {
    const pct = Math.floor((models.done / models.total) * 100);
    $('#dl-bar').value = pct; $('#dl-text').textContent = `${pct} % de ${Math.round(models.total / 1e6)} MB`;
  }
  if (models?.error) showError(`No se pudo descargar: ${models.error}`);
  renderList(); renderHome(); renderBar(); renderLines(scroll); renderPeople(); renderNotes(); renderPlayer(); renderChat(); translate();
  homeScene.draw(); roomScene.draw();
}
const folders = () => [...new Set(list.map((m) => m.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
function renderList() {
  $('#folders').replaceChildren(...folders().map((f) => new Option(f)));
  if (found) {
    $('#list').replaceChildren(...(found.length ? found.map((m) => el('ul', {}, el('li', {}, el('button', { type: 'button', onclick: () => open(m.id) }, m.title, el('small', { textContent: m.total ? plural(m.total, 'coincidencia', 'coincidencias') : 'en el título' }))),
      ...m.hits.map((h) => el('li', {}, el('button', { type: 'button', className: 'mt-hit', onclick: () => goTo(m.id, h.t) }, `${h.t != null ? `${clock(h.t)} ` : ''}${h.who}: ${h.text.length > 120 ? `${h.text.slice(0, 120)}…` : h.text}`)))))
      : [el('p', { className: 'muted', textContent: 'Sin resultados.' })]));
    return;
  }
  const closed = new Set(JSON.parse(store.get('closed') ?? '[]'));
  $('#list').replaceChildren(...byDate(list.filter((m) => !m.folder)), ...folders().map((f) => {
    const inside = list.filter((m) => m.folder === f);
    const d = el('details', { open: !closed.has(f) || inside.some((m) => m.id === cur?.id) }, el('summary', { textContent: `📁 ${f} (${inside.length})` }), items(inside));
    d.querySelector('summary').onclick = () => { if (d.open) closed.add(f); else closed.delete(f); store.set('closed', JSON.stringify([...closed])); };
    return d;
  }));
}
/** Hoy, ayer, esta semana y luego por meses. */
function byDate(meetings) {
  const today = new Date().setHours(0, 0, 0, 0); const groups = new Map();
  for (const m of meetings) {
    const days = Math.round((today - when(m).setHours(0, 0, 0, 0)) / 864e5);
    const label = days <= 0 ? 'Hoy' : days === 1 ? 'Ayer' : days < 7 ? 'Últimos 7 días' : when(m).toLocaleDateString('es', { month: 'long', year: 'numeric' });
    groups.set(label, [...(groups.get(label) ?? []), m]);
  }
  return [...groups].flatMap(([label, ms]) => [el('h3', { textContent: label }), items(ms)]);
}
function items(meetings) {
  return el('ul', {}, ...meetings.map((m) => {
    const todo = m.tasks.filter((t) => !t.hecha).length;
    const b = el('button', { type: 'button', onclick: () => open(m.id) }, m.title,
      el('small', { textContent: rec?.id === m.id ? '● escuchando' : importing?.id === m.id ? 'importando…' : m.status === 'live' ? 'sin terminar' : [clock(m.duration), todo && plural(todo, 'pendiente', 'pendientes')].filter(Boolean).join(' · ') }));
    b.setAttribute('aria-current', String(!askAll && cur?.id === m.id));
    return el('li', { className: rec?.id === m.id ? 'live' : '' }, b);
  }));
}

// ---------- inicio ----------
const justDone = new Set(); // tareas marcadas en esta visita: siguen a la vista, por si fue un error
function renderHome() {
  if ($('#home').hidden) return;
  const all = pendingTasks(list.map((m) => ({ ...m, tasks: m.tasks.map((t) => (justDone.has(t.id) ? { ...t, hecha: false, tick: true } : t)) })));
  const who = (x) => withNames(x.meeting, x.task.responsable);
  const people = [...new Set(all.map(who).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const pick = people.includes(store.get('who')) ? store.get('who') : '';
  $('#todo-who').hidden = !people.length;
  $('#todo-who').replaceChildren(new Option('De todos', '', false, !pick), ...people.map((p) => new Option(`De ${p}`, p, false, p === pick)));
  const shown = all.filter((x) => !pick || who(x) === pick);
  const left = all.filter((x) => !x.task.tick).length;
  $('#todo-title').textContent = left ? `Tareas pendientes (${left})` : 'Tareas pendientes';
  const rows = []; let last = null;
  for (const { meeting: m, task: t } of shown) {
    if (last !== m.id) { rows.push(el('button', { type: 'button', className: 'mt-from', textContent: `${m.title} · ${when(m).toLocaleDateString('es', { day: 'numeric', month: 'short' })}`, onclick: () => open(m.id) })); last = m.id; }
    const check = el('input', { type: 'checkbox', checked: !!t.tick });
    check.onchange = act(async () => {
      if (check.checked) justDone.add(t.id); else justDone.delete(t.id);
      const now = list.find((x) => x.id === m.id);
      await api('PATCH', `/${m.id}`, { tareas: now.tasks.map((x) => (x.id === t.id ? { ...x, hecha: check.checked } : x)) });
    });
    const extra = [who({ meeting: m, task: t }), t.fecha].some(Boolean) ? [el('small', {}, who({ meeting: m, task: t }), ...(t.fecha ? [t.responsable ? ' · ' : '', el('b', { textContent: t.fecha })] : []))] : [];
    rows.push(el('label', { className: `mt-todo${t.tick ? ' done' : ''}` }, check, el('span', {}, withNames(m, t.texto), ...extra), agentButton(m, t)));
  }
  $('#todo').replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: list.some((m) => m.tasks.length) ? 'Todo al día: no queda ninguna tarea pendiente.' : 'Aquí se juntarán las tareas de todas tus reuniones, para marcarlas o encargárselas a un agente.' })]));
  $('#recent').replaceChildren(...(list.length ? list.slice(0, 6).map((m) => el('button', { type: 'button', className: 'mt-card', onclick: () => open(m.id) }, el('b', { textContent: m.title }), el('small', { textContent: metaOf(m) }), ...(m.people ? [el('span', { className: 'mt-crowd' }, ...voices(m).slice(0, 7).map((n) => { const f = face(m, n); f.style.setProperty('--who', color(n)); return f; }))] : []),
    ...(m.digest ? [el('span', { textContent: withNames(m, m.digest.resumen) })] : m.line_count ? [el('span', { className: 'muted', textContent: 'Sin resumen todavía.' })] : []))) : [el('p', { className: 'muted', textContent: 'Todavía no hay ninguna. Empieza a escuchar o importa una grabación.' })]));
}
const metaOf = (m, people = m.people) => [when(m).toLocaleString('es', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), m.duration != null && clock(m.duration), people && plural(people, 'persona', 'personas')].filter(Boolean).join(' · ');
/** Abre «Nueva misión» en la oficina con la tarea ya escrita: no se lanza nada hasta que la revises allí. */
function agentButton(m, t) {
  const b = el('button', { type: 'button', className: 'mt-agent', textContent: '🤖', title: 'Encargársela a un agente de la oficina (la revisas antes de lanzarla)' });
  b.setAttribute('aria-label', `Encargar a un agente: ${t.texto}`);
  b.onclick = (ev) => { ev.preventDefault(); window.open(`/#mision=${encodeURIComponent(JSON.stringify(taskMission(m, t)))}`, '_blank'); };
  return b;
}

function renderBar() {
  const here = !!rec && cur?.id === rec.id && !askAll;
  $('#live').hidden = !rec;
  $('#start-new').disabled = $('#start-side').disabled = $('#import').disabled = !models?.ready || !!rec || !!importing || busy;
  $('#importing').hidden = !importing;
  if (importing) { $('#import-text').textContent = importing.pct == null ? `Abriendo «${importing.name}»…` : `Transcribiendo «${importing.name}»: ${importing.pct} %`; $('#import-bar').value = importing.pct ?? 0; }
  if (rec) {
    $('#live').classList.toggle('paused', rec.paused);
    $('#live-go').hidden = here;
    $('#pc-add').hidden = !!rec.pc;
    $('#float').hidden = !('documentPictureInPicture' in window) || !!floating;
    $('#pause').textContent = rec.paused ? 'Reanudar' : 'Pausar';
    $('#pause').disabled = $('#stop').disabled = busy;
    $('#time').textContent = clock(rec.offset / RATE);
    $('#status').textContent = busy ? 'Un momento…' : rec.paused ? 'En pausa' : rec.pc ? 'Escuchando micrófono y PC' : 'Escuchando micrófono';
  }
  document.title = `${rec && !rec.paused ? '● ' : ''}${cur ? cur.title : 'Reuniones'} · Oficina Virtual`;
  if (!cur) return;
  if (document.activeElement !== $('#title')) $('#title').value = cur.title;
  if (document.activeElement !== $('#folder')) $('#folder').value = cur.folder;
  if (document.activeElement !== $('#expected')) $('#expected').value = cur.expected ?? 0;
  $('#meta').textContent = metaOf(rec?.id === cur.id ? { ...cur, duration: null } : cur, new Set(cur.lines.map((l) => l.speaker)).size);
  const inUse = rec?.id === cur.id || importing?.id === cur.id;
  $('#rec').hidden = inUse; $('#rec').disabled = !!rec || !!importing || busy || !models?.ready;
  $('#finish').hidden = inUse || cur.status !== 'live'; $('#finish').disabled = busy;
  $('#delete').disabled = inUse;
  $('#copy').disabled = $('#export').disabled = !cur.lines.length;
  $('#audio-get').hidden = $('#audio-del').hidden = !cur.audio_bytes || inUse;
  $('#audio-get').href = `/api/meetings/${cur.id}/audio`;
}
function renderLines(scroll = false) {
  if (!cur || (editing && $('.mt-edit'))) return; // no se pisa lo que estás corrigiendo
  const box = $('#lines');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const live = rec?.id === cur.id;
  if (!cur.lines.length) box.replaceChildren(el('p', { className: 'muted', textContent: live ? 'Escuchando. El texto aparece mientras hablan.' : importing?.id === cur.id ? 'Leyendo el archivo…' : 'Todavía no hay nada transcrito.' }));
  else {
    box.replaceChildren(...turns(cur.lines).map((t) => {
      const p = el('p');
      for (const l of t.lines) {
        const b = l.id === editing ? editor(l) : el('button', { type: 'button', className: `mt-line${l.id === hit ? ' hit' : ''}`, title: 'Corregir', textContent: l.text, onclick: () => { editing = l.id; renderAfterEdit(); } });
        b.dataset.id = l.id;
        p.append(b, ' ');
      }
      const tr = trOn() ? turnTranslation(t) : '';
      const langs = tr ? [...new Set(t.lines.filter((l) => l.tr).map((l) => l.lang))] : [];
      if (tr) p.className = 'orig';
      const div = el('div', { className: 'mt-turn' }, face(cur, t.speaker), el('div', {}, el('b', { textContent: speakerName(cur, t.speaker) }), ' ', at(t.start), ...langs.map((x) => el('span', { className: 'mt-lang', textContent: x.toUpperCase(), title: `Dicho en ${langName(x)}` })), ...(tr ? [el('p', { textContent: tr })] : []), p));
      div.style.setProperty('--who', color(t.speaker));
      return div;
    }));
  }
  renderSoon();
  if (scroll) box.scrollTop = 0; else if (atEnd && live) box.scrollTop = box.scrollHeight;
  if (player.ready) markNow($('#audio').currentTime);
}
/** Lo que se está diciendo ahora, antes de que termine la frase y se sepa quién habla. */
function renderSoon() {
  const box = $('#lines');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  $('.mt-soon')?.remove();
  if (soon && cur?.id === soon.id && rec?.id === soon.id) {
    if (!cur.lines.length) box.replaceChildren();
    const div = el('div', { className: 'mt-turn mt-soon' }, el('span', { className: 'mt-face', textContent: '…' }), el('div', {}, el('p', { textContent: soon.tr || soon.text })));
    div.setAttribute('aria-hidden', 'true'); // cambia cada segundo: el lector de pantalla recibe la frase ya terminada
    div.style.setProperty('--who', 'var(--muted)');
    box.append(div);
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  renderFloat();
}
function renderAfterEdit() { $('.mt-edit')?.remove(); renderLines(); $('.mt-edit textarea')?.focus(); }
function editor(l) {
  const known = talkTime(cur.lines).map(([n]) => n);
  const text = el('textarea', { value: l.text }); text.setAttribute('aria-label', 'Texto de la frase');
  const who = el('select', {}, ...known.map((n) => new Option(speakerName(cur, n), n)), new Option('Otra persona', Math.max(...known) + 1));
  who.value = l.speaker; who.setAttribute('aria-label', 'Quién lo dijo');
  const close = () => { editing = null; renderAfterEdit(); };
  const hear = canPlay() ? [el('button', { type: 'button', textContent: '▶ Oír', onclick: act(() => player.playFrom(l.start)) })] : [];
  const form = el('form', { className: 'mt-edit' }, text, el('div', {}, who, el('button', { className: 'primary', textContent: 'Guardar' }), ...hear, el('button', { type: 'button', textContent: 'Cancelar', onclick: close })));
  form.onkeydown = (ev) => { if (ev.key === 'Escape') close(); };
  form.onsubmit = act(async (ev) => {
    ev.preventDefault();
    const patch = {};
    if (text.value.trim() !== l.text) patch.text = text.value;
    if (Number(who.value) !== l.speaker) patch.speaker = Number(who.value);
    if (Object.keys(patch).length) cur = await api('PATCH', `/${cur.id}/lines/${l.id}`, patch);
    close(); renderPeople(); translate();
  });
  return form;
}
function renderPeople() {
  if (!cur || $('#people').contains(document.activeElement)) return;
  const people = talkTime(cur.lines);
  const total = people.reduce((s, [, x]) => s + x, 0);
  const viaPc = new Set(cur.lines.filter((l) => l.src === 'pc').map((l) => l.speaker)); const hasPc = viaPc.size > 0;
  const rename = act(async (n, name) => { keepCrew(cur, n, name); cur = await api('PATCH', `/${cur.id}`, { names: { [n]: name } }); renderLines(); renderPeople(); });
  $('#people').replaceChildren(...(people.length ? people.map(([n, secs]) => {
    const input = el('input', { value: cur.names[n] ?? '', placeholder: `Persona ${n}`, maxLength: 60 });
    input.setAttribute('aria-label', `Nombre de la persona ${n}`);
    input.onkeydown = (ev) => { if (ev.key === 'Enter') input.blur(); };
    input.onchange = () => rename(n, input.value);
    const pct = Math.round((secs / total) * 100);
    const share = el('div', { className: 'mt-share' }, el('i')); share.firstChild.style.width = `${pct}%`;
    const guess = cur.suggest?.[n];
    const avatar = el('button', { type: 'button', className: 'mt-pick', title: `${crewById(castOf(cur)[n]).name}. Cambiar personaje`, onclick: () => pickCrew(n) }, face(cur, n));
    avatar.setAttribute('aria-label', `Cambiar el personaje de ${speakerName(cur, n)}`);
    const row = el('div', { className: 'mt-person' }, avatar, input,
      el('span', { textContent: `${hasPc ? (viaPc.has(n) ? '💻 ' : '🎙 ') : ''}${pct} %`, title: `Habló ${clock(secs)}${hasPc ? (viaPc.has(n) ? ' · se oyó por la PC' : ' · se oyó por el micrófono') : ''}` }), share,
      ...(guess ? [el('button', { type: 'button', className: 'mt-guess', textContent: `¿Es ${guess.name}? Sí`, title: guess.by === 'voz' ? 'Su voz se parece a la de otra reunión' : 'Por lo que se dijo en la reunión', onclick: () => rename(n, guess.name) })] : []));
    row.style.setProperty('--who', color(n));
    return row;
  }) : [el('p', { className: 'muted', textContent: 'Aparecerán aquí a medida que hablen. Podrás ponerles nombre.' })]));
  $('#recount').hidden = !people.length || rec?.id === cur.id;
}

// ---------- audio guardado ----------
const player = createPlayer({ color, name: (n) => speakerName(cur, n), onTime: (t) => markNow(t, true) });
/** Marca de tiempo; si hay grabación, al pulsarla se oye ese momento. */
function at(sec) {
  const b = el('button', { type: 'button', className: 'mt-at', textContent: clock(sec), disabled: !canPlay(), title: canPlay() ? 'Oír este momento' : '' });
  b.setAttribute('aria-label', `Oír desde ${clock(sec)}`);
  b.onclick = act(() => player.playFrom(sec));
  return b;
}
const canPlay = () => cur?.audio_bytes > 0 && !rec && importing?.id !== cur.id; // mientras se graba no: el micrófono volvería a oírlo
const renderPlayer = () => player.load(canPlay() ? `/api/meetings/${cur.id}/audio?v=${cur.audio_bytes}` : '', cur ? cur.audio_bytes / 2 / RATE : 0, cur?.lines ?? [], cur?.tasks.map((t) => t.t).filter((t) => t != null) ?? []);
/** Resalta la frase que suena; si la venías siguiendo, la página se desplaza con ella. */
function markNow(t, follow = false) {
  const l = t > 0 ? lineAt(cur?.lines ?? [], t) : null;
  const old = $('.mt-line.now');
  if (old && Number(old.dataset.id) === l?.id) return;
  const box = $('#lines').getBoundingClientRect();
  const seen = (n) => { const r = n.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; };
  const following = !old || seen(old);
  old?.classList.remove('now');
  const now = l && $(`.mt-line[data-id="${l.id}"]`);
  now?.classList.add('now');
  if (now && follow && following && player.playing && !seen(now)) now.scrollIntoView({ block: 'center' });
}

// ---------- resumen, tareas y apuntes ----------
const engineNow = () => engines.find((e) => e.id === store.get('engine')) ?? engines[0];

function renderNotes() {
  if (!cur) return;
  for (const t of ['lines', 'notes', 'ask']) { $(`#tab-${t}`).setAttribute('aria-selected', String(tab === t)); $(`#${t}`).hidden = tab !== t; }
  if (document.activeElement !== $('#own')) $('#own').value = cur.notes;
  const e = engineNow();
  $('#engine').replaceChildren(...engines.map((x) => new Option(x.label, x.id, false, x === e)));
  if ($('#make').dataset.id !== `${cur.id}:${cur.digest?.at ?? ''}`) { // al abrir la reunión, lo que se usó en ella o la última vez
    $('#make').dataset.id = `${cur.id}:${cur.digest?.at ?? ''}`;
    $('#kind').replaceChildren(...kinds.map((k) => new Option(k.label, k.id)));
    $('#kind').value = cur.digest?.type ?? store.get('kind') ?? 'general';
    if ($('#kind').selectedIndex < 0) $('#kind').selectedIndex = 0;
    $('#focus').value = cur.digest?.focus ?? '';
  }
  const extra = kinds.find((k) => k.id === $('#kind').value)?.extra ?? [];
  $('#kind-hint').textContent = extra.length ? `Además de lo de siempre, separa: ${extra.join(', ')}.` : 'Resumen, tareas, lo importante, decisiones, pendientes y temas.';
  $('#make-title').textContent = cur.digest ? '↻ Volver a crear o cambiar el tipo de reunión' : 'Crear el resumen';
  $('#make-btn').textContent = cur.digest ? 'Volver a crear' : 'Crear resumen y tareas';
  $('#make-btn').disabled = !e || cur.noting || !cur.lines.length || rec?.id === cur.id || importing?.id === cur.id;
  $('#engine-hint').textContent = !e ? 'No hay ningún motor activo: enciende uno en Sistema → Motores y modelos.'
    : e.local ? 'Se hace en este equipo: nada sale a internet, pero tarda más y es menos preciso.' : `El texto de la reunión (no el audio) se envía a ${e.label} por internet.`;
  $('#make-status').className = cur.notes_error ? 'error' : '';
  $('#make-status').textContent = cur.noting ? 'Leyendo la reunión y tomando notas… Puedes seguir usando la página.' : cur.notes_error ? `No se pudieron crear las notas. ${cur.notes_error}` : '';
  if ($('#digest').contains(document.activeElement) && document.activeElement.matches('.tf')) return; // estás escribiendo una tarea
  const d = cur.digest;
  const parts = [];
  if (d) parts.push(el('p', { className: 'mt-lead', textContent: withNames(cur, d.resumen) }));
  if (d || cur.tasks.length || cur.status === 'done') parts.push(el('h3', { textContent: `Tareas${cur.tasks.length ? ` (${cur.tasks.filter((t) => t.hecha).length} de ${cur.tasks.length} hechas)` : ''}` }), el('ul', { className: 'mt-tasks' }, ...cur.tasks.map(taskRow)),
    el('button', { type: 'button', textContent: '+ Agregar tarea', onclick: addTask }));
  if (d) {
    for (const [title, points] of noteSections(d)) parts.push(el('h3', { textContent: title }), el('ul', {}, ...points.map((x) => el('li', {}, withNames(cur, x.texto), ...(x.t != null ? [' ', at(x.t)] : [])))));
    parts.push(el('p', { className: 'hint', textContent: `Hecho con ${d.engine}. Puede equivocarse: pulsa el minuto para oír lo que se dijo.` }));
  }
  $('#digest').replaceChildren(...parts);
}
const saveTasks = act(async (tareas) => { cur = await api('PATCH', `/${cur.id}`, { tareas }); renderNotes(); });
function taskRow(t) {
  const field = (key, label, cls = '') => {
    const i = el(key === 'texto' ? 'textarea' : 'input', { value: withNames(cur, t[key]), placeholder: label, className: `tf ${cls}`, maxLength: key === 'texto' ? 600 : 80 });
    i.setAttribute('aria-label', label); if (key === 'texto') i.rows = 1;
    i.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); i.blur(); } };
    i.onchange = () => { t[key] = i.value; t.propia = true; saveTasks(cur.tasks.map((x) => (x.id === t.id ? t : x))); }; // lo que tocas ya no lo reemplaza la IA
    return i;
  };
  const check = el('input', { type: 'checkbox', checked: t.hecha, onchange: () => saveTasks(cur.tasks.map((x) => (x.id === t.id ? { ...x, hecha: check.checked } : x))) });
  check.setAttribute('aria-label', `Hecha: ${t.texto}`);
  const del = el('button', { type: 'button', textContent: '✕', title: 'Quitar tarea', onclick: () => saveTasks(cur.tasks.filter((x) => x.id !== t.id)) });
  del.setAttribute('aria-label', `Quitar tarea: ${t.texto}`);
  return el('li', { className: `mt-task${t.hecha ? ' done' : ''}` }, check, field('texto', 'Tarea'), t.t != null ? at(t.t) : el('span'), agentButton(cur, t), del, field('responsable', 'Responsable', 'who'), field('fecha', 'Fecha', 'when'));
}
async function addTask() {
  await saveTasks([...cur.tasks, { texto: 'Nueva tarea', propia: true }]);
  [...document.querySelectorAll('.mt-task')].at(-1)?.querySelector('.tf').select();
}
async function makeNotes() {
  const e = engineNow();
  if (!e) return;
  tab = 'notes'; $('#make-box').open = false;
  cur = await api('POST', `/${cur.id}/notes`, { engine: e.id, type: $('#kind').value || 'general', focus: $('#focus').value });
  render();
}
$('#tab-lines').onclick = () => { tab = 'lines'; renderNotes(); };
$('#tab-notes').onclick = () => { tab = 'notes'; renderNotes(); };
$('#tab-ask').onclick = () => { tab = 'ask'; render(); $('#question').focus(); };
$('#make').onsubmit = act(async (ev) => { ev.preventDefault(); await makeNotes(); });
$('#engine').onchange = () => { store.set('engine', $('#engine').value); renderNotes(); renderChat(); };
$('#kind').onchange = () => { store.set('kind', $('#kind').value); renderNotes(); };
$('#todo-who').onchange = () => { store.set('who', $('#todo-who').value); renderHome(); };
// Cuántas personas hablan: con el dato no se inventan voces de más.
const howMany = () => [new Option('Personas: automático', 0), ...Array.from({ length: 12 }, (_, i) => new Option(plural(i + 1, 'persona', 'personas'), i + 1))];
for (const id of ['#people-new', '#expected']) $(id).replaceChildren(...howMany());
$('#people-new').value = store.get('people') ?? 0;
$('#people-new').onchange = () => store.set('people', $('#people-new').value);
$('#expected').onchange = act(async () => { cur = await api('PATCH', `/${cur.id}`, { expected: Number($('#expected').value) }); render(); });
/** Aplica a una reunión recién creada lo elegido en el inicio. */
async function withPeople(m) {
  const expected = Number(store.get('people') ?? 0);
  return expected ? api('PATCH', `/${m.id}`, { expected }) : m;
}
/** Casillas de ajuste repetidas en varias partes: cambian juntas. */
function toggles(cls, key, after = () => {}) {
  const boxes = [...document.querySelectorAll(cls)];
  const set = (on) => { store.set(key, on ? '1' : ''); for (const b of boxes) b.checked = on; after(on); };
  for (const b of boxes) b.onchange = () => set(b.checked);
  set(store.get(key) === '1');
}
toggles('.auto-toggle', 'auto');
toggles('.pc-toggle', 'pc', (on) => { $('#pc-help').hidden = !on; });

// Los apuntes se guardan solos mientras escribes.
let ownTimer = null; let ownFor = null;
const saveOwn = act(async () => {
  clearTimeout(ownTimer);
  if (ownFor == null) return;
  const id = ownFor; ownFor = null;
  const m = await api('PATCH', `/${id}`, { notes: $('#own').value });
  if (cur?.id === id) cur.notes = m.notes;
});
$('#own').oninput = () => { ownFor = cur.id; clearTimeout(ownTimer); ownTimer = setTimeout(saveOwn, 800); };
$('#own').onblur = saveOwn;
const mark = act(async (focus = true) => {
  if (!rec) return;
  const t = rec.offset / RATE;
  if (cur?.id !== rec.id || askAll) await open(rec.id);
  const box = $('#own');
  box.value = `${box.value.trimEnd()}${box.value.trim() ? '\n' : ''}★ ${clock(t)} `;
  if (focus) box.focus();
  box.oninput();
});
$('#mark').onclick = () => mark();
/** Borrar pide un segundo clic. */
function twice(sel, ask, fn) {
  const b = $(sel); const label = b.textContent; let armed = null;
  const reset = () => { clearTimeout(armed); armed = null; b.textContent = label; b.className = ''; };
  b.onclick = act(async () => {
    if (!armed) { b.textContent = ask; b.className = 'danger'; armed = setTimeout(reset, 4000); return; }
    reset(); $('#menu').open = false;
    await fn();
  });
}
twice('#audio-del', '¿Borrar la grabación?', async () => { cur = await api('DELETE', `/${cur.id}/audio`); render(); });
twice('#delete', '¿Borrar para siempre?', () => api('DELETE', `/${cur.id}`));

// ---------- traducir (con el traductor que trae Chrome: dentro del equipo, nada sale a internet) ----------
const HOME = 'es';
const canTranslate = 'Translator' in self && 'LanguageDetector' in self;
const trOn = () => canTranslate && store.get('tr') === '1';
const langName = (code) => new Intl.DisplayNames('es', { type: 'language' }).of(code);
const trStatus = (text = '') => { $('#tr-status').textContent = text; };
let detector = null;
const translators = new Map(); // idioma → promesa de su traductor
const blocked = new Set(); // idiomas que faltan por descargar (Chrome exige un clic) o que no se pueden traducir
let translating = false;

const progress = (what) => (m) => m.addEventListener('downloadprogress', (e) => trStatus(e.loaded < 1 ? `Descargando ${what}… ${Math.floor(e.loaded * 100)} %` : ''));
const getDetector = () => (detector ??= LanguageDetector.create({ monitor: progress('el detector de idiomas') }).catch((e) => { detector = null; throw e; }));
function getTranslator(lang) {
  if (!translators.has(lang)) translators.set(lang, Translator.create({ sourceLanguage: lang, targetLanguage: HOME, monitor: progress(`la traducción del ${langName(lang)}`) }).catch((e) => { translators.delete(lang); throw e; }));
  return translators.get(lang);
}
function askDownload() { // lo que Chrome solo deja descargar tras un clic
  const missing = [...blocked];
  $('#tr-get').hidden = !trOn() || !missing.length;
  $('#tr-get').textContent = missing.length ? `Activar ${missing.map((x) => (x === 'detector' ? 'detección de idioma' : langName(x))).join(' y ')}` : '';
}
/** Detecta el idioma de las frases nuevas y traduce las que no están en español. Se guarda para no repetirlo. */
async function translate() {
  if (!trOn() || translating || !cur) return;
  const m = cur;
  const todo = m.lines.filter((l) => !l.lang).sort((a, b) => a.start - b.start);
  if (!todo.length) return;
  translating = true;
  const items = []; const skipped = new Set();
  try {
    const d = await getDetector();
    for (const l of todo) {
      if (cur?.id !== m.id || !trOn() || items.length >= 40) break; // por tandas: se va viendo el avance
      const before = m.lines.filter((x) => x.lang && x.start < l.start).sort((a, b) => b.start - a.start);
      const lang = pickLanguage(await d.detect(l.text), l.text, (before.find((x) => x.speaker === l.speaker) ?? before[0])?.lang);
      if (blocked.has(lang)) { skipped.add(l.id); continue; }
      try {
        const tr = lang === HOME ? '' : await (await getTranslator(lang)).translate(l.text);
        Object.assign(l, { lang, tr }); items.push({ id: l.id, text: l.text, lang, tr });
      } catch (e) { blocked.add(lang); skipped.add(l.id); if (e.name !== 'NotAllowedError') trStatus(`No se puede traducir del ${langName(lang)} (${e.name})`); }
    }
    if (items.length) await api('POST', `/${m.id}/translations`, { items });
  } catch (e) {
    if (e.name === 'NotAllowedError' && !detector) blocked.add('detector'); else trStatus(`No se pudo traducir: ${e.message}`);
    for (const l of todo) skipped.add(l.id);
  } finally { translating = false; askDownload(); }
  if (cur?.id === m.id && items.length) renderLines();
  if (cur?.lines.some((l) => !l.lang && !skipped.has(l.id))) translate(); // lo que llegó mientras tanto
}
/** Lo provisional se traduce con el idioma que se viene hablando, si su traductor ya está listo. */
async function translateSoon() {
  const s = soon; const lang = [...(cur?.lines ?? [])].sort((a, b) => a.start - b.start).at(-1)?.lang;
  if (!s || !trOn() || !lang || lang === HOME || !translators.has(lang)) return;
  try { s.tr = await (await translators.get(lang)).translate(s.text); if (soon === s) renderSoon(); } catch { /* queda el original */ }
}
/** Tras un clic: Chrome deja descargar los modelos (una sola vez por idioma). */
async function prepareTranslation(langs) {
  blocked.clear(); askDownload(); trStatus('Preparando la traducción…');
  try { await Promise.all([getDetector(), ...langs.map(getTranslator)]); trStatus(); }
  catch (e) { trStatus(`No se pudo preparar la traducción (${e.message})`); langs.forEach((x) => blocked.add(x)); askDownload(); return; }
  await translate();
}
for (const box of document.querySelectorAll('.tr-toggle')) {
  box.disabled = !canTranslate;
  box.parentElement.title = canTranslate ? 'Se hace en este equipo con el traductor de Chrome' : 'Este navegador no trae traductor: abre la página en Chrome 138 o posterior';
  box.checked = trOn();
  box.onchange = () => {
    store.set('tr', box.checked ? '1' : '0');
    for (const b of document.querySelectorAll('.tr-toggle')) b.checked = box.checked;
    trStatus(); askDownload(); renderLines();
    if (box.checked) prepareTranslation(['en']);
  };
}
$('#tr-get').onclick = () => prepareTranslation([...blocked].filter((x) => x !== 'detector'));

// ---------- preguntar ----------
let chat = null; // conversación del alcance actual
let allScope = 'all';
const scopeNow = () => (askAll ? allScope : cur && tab === 'ask' ? `m:${cur.id}` : null);
const loadChat = act(async () => {
  const scope = scopeNow();
  if (!scope) return;
  const got = await api('GET', `/chat?scope=${encodeURIComponent(scope)}`);
  if (scope !== scopeNow()) return;
  chat = got;
  if (got.failed && !$('#question').value) $('#question').value = got.failed; // no hay que volver a escribirla
  renderChat(true);
});
/** Texto con **negritas** y citas pulsables. Todo entra como texto: nunca se interpreta como HTML. */
function rich(text) {
  return splitCitations(text).flatMap((p) => {
    if (p.text == null) {
      const m = list.find((x) => x.id === p.id);
      if (!m) return [];
      const label = askAll ? `${m.title.length > 28 ? `${m.title.slice(0, 28)}…` : m.title}${p.t != null ? ` ${clock(p.t)}` : ''}` : p.t != null ? clock(p.t) : 'notas';
      return [el('button', { type: 'button', className: 'mt-cite', textContent: label, title: `Ir a «${m.title}»`, onclick: () => goTo(p.id, p.t) })];
    }
    return p.text.split(/(\*\*[^*\n]+\*\*|^_[^_\n]+_$)/m).map((s) => (/^\*\*.+\*\*$/.test(s) ? el('strong', { textContent: s.slice(2, -2) }) : /^_.+_$/.test(s) ? el('small', { className: 'muted', textContent: s.slice(1, -1) }) : s));
  });
}
/** Copia la respuesta sin las citas ni los asteriscos, lista para pegar en un correo. */
function copyButton(text) {
  const b = el('button', { type: 'button', className: 'mt-copy', textContent: 'Copiar' });
  b.onclick = act(() => copy(b, splitCitations(text).map((p) => p.text ?? '').join('').replace(/\*\*/g, '').replace(/ +([.,;:])/g, '$1').trim()));
  return b;
}
const quick = () => (askAll ? ['¿Qué tengo pendiente y para cuándo?', '¿Qué se decidió en las últimas reuniones?', '¿Qué temas se repiten sin resolverse?']
  : rec?.id === cur.id ? ['Ponme al día: ¿de qué se habló en los últimos 5 minutos?', '¿Qué se ha acordado hasta ahora?', '¿Qué debería preguntar antes de terminar?']
    : ['Escribe un correo de seguimiento con lo acordado', '¿Quién quedó en hacer qué?', '¿Qué quedó sin resolver?', 'Explícamelo en 5 puntos']);
function renderChat(scroll = false) {
  const scope = scopeNow();
  if (!scope) return;
  const home = askAll ? $('#ask-all') : $('#ask');
  if ($('#chat').parentElement !== home) home.append($('#chat'));
  if (chat?.scope !== scope) { chat = { scope, messages: [], loading: true }; loadChat(); }
  const usable = list.filter((m) => m.line_count || (m.id === cur?.id && cur.lines.length));
  const names = [...new Set(usable.map((m) => m.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  $('#scope-box').hidden = !askAll;
  if (askAll) $('#scope').replaceChildren(new Option('Todas las reuniones', 'all', false, scope === 'all'), ...names.map((f) => new Option(`Carpeta ${f}`, `f:${f}`, false, scope === `f:${f}`)));
  const e = engineNow();
  $('#ask-engine').replaceChildren(...engines.map((x) => new Option(x.label, x.id, false, x === e)));
  const many = scope === 'all' ? usable.length : scope.startsWith('f:') ? usable.filter((m) => `f:${m.folder}` === scope).length : usable.some((m) => `m:${m.id}` === scope) ? 1 : 0;
  $('#chat-hint').textContent = !e ? 'No hay ningún motor activo: enciende uno en Sistema → Motores y modelos.' : !many ? 'Todavía no hay nada transcrito para preguntar.'
    : e.local ? 'Se responde en este equipo: nada sale a internet, pero lee menos texto y es menos preciso.' : `Para responder, el texto de ${many === 1 ? 'la reunión' : `hasta ${many} reuniones`} (no el audio) se envía a ${e.label} por internet.`;
  $('#chat-form button').disabled = !e || !many || !!chat.asking;
  $('#chips').replaceChildren(...quick().map((q) => el('button', { type: 'button', textContent: q, disabled: $('#chat-form button').disabled, onclick: () => { $('#question').value = q; $('#chat-form').requestSubmit(); } })));
  $('#chat-clear').disabled = !chat.messages.length || !!chat.asking;
  const log = $('#chat-log');
  const msg = (cls, ...kids) => el('div', { className: `mt-msg ${cls}` }, ...kids);
  log.replaceChildren(...chat.messages.map((m) => (m.role === 'user' ? msg('user', m.text) : msg('answer', portrait('r2d2'), el('div', {}, ...rich(m.text), copyButton(m.text))))),
    ...(chat.asking ? [msg('user', chat.asking), msg('answer muted', portrait('r2d2'), el('div', { textContent: 'R2-D2 está buscando en la conversación…' }))] : []), ...(chat.error ? [msg('error', `No se pudo responder. ${chat.error}`)] : []),
    ...(!chat.messages.length && !chat.asking && !chat.error && !chat.loading ? [msg('answer muted', portrait('r2d2'), 'Soy R2-D2, el robot de notas. Pregunta lo que quieras saber. Cada respuesta indica el minuto donde se dijo; púlsalo para leerlo u oírlo.')] : []));
  if (scroll) log.scrollTop = log.scrollHeight;
}
$('#ask-open').onclick = () => { askAll = true; editing = null; render(); $('#question').focus(); };
$('#scope').onchange = () => { allScope = $('#scope').value; renderChat(); };
$('#ask-engine').onchange = () => { store.set('engine', $('#ask-engine').value); renderNotes(); renderChat(); };
$('#question').onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('#chat-form').requestSubmit(); } };
$('#chat-form').onsubmit = act(async (ev) => {
  ev.preventDefault();
  const question = $('#question').value.trim();
  if (!question || $('#chat-form button').disabled) return;
  chat = await api('POST', `/chat?scope=${encodeURIComponent(scopeNow())}`, { question, engine: engineNow().id });
  $('#question').value = '';
  renderChat(true);
});
$('#chat-clear').onclick = act(async () => { chat = await api('DELETE', `/chat?scope=${encodeURIComponent(scopeNow())}`); renderChat(); });

// ---------- buscar ----------
let searchTimer = null;
const search = act(async () => {
  const q = $('#search').value.trim();
  const got = q.length > 1 ? await api('GET', `/search?q=${encodeURIComponent(q)}`) : null;
  if (q !== $('#search').value.trim()) return; // ya se escribió otra cosa
  found = got; renderList();
});
$('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 250); };

// ---------- micrófono ----------
const MIC_ERRORS = { NotAllowedError: 'El navegador no tiene permiso para usar el micrófono: actívalo en el icono junto a la dirección.', NotFoundError: 'No se encontró ningún micrófono.', NotReadableError: 'Otro programa está usando el micrófono.' };

/** Pide compartir el sonido de la PC. Chrome obliga a compartir también la imagen: se descarta (no se graba ni se envía). */
async function capturePc() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'monitor', frameRate: 1 }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include', selfBrowserSurface: 'exclude',
    });
  } catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'No se compartió el audio de la PC. Inténtalo de nuevo o desactiva «Oír también la PC» para usar solo el micrófono.' : `No se pudo oír la PC (${e.name})`); }
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('Se compartió la imagen pero no el sonido. Repite y activa «Compartir también el audio» en la ventana de Chrome (compartir una ventana suelta no da sonido).');
  }
  return stream;
}
function connectPc(r, stream) {
  r.pc = stream;
  r.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(r.node, 0, 1);
  r.node.port.postMessage({ pc: true });
  const lost = () => { // «Dejar de compartir»: sigue con el micrófono
    if (r.pc !== stream) return;
    stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    r.pc = null;
    if (rec === r) { r.node.port.postMessage({ pc: false }); showError('Se dejó de compartir el audio de la PC: ahora solo se oye el micrófono. Pulsa «+ Oír la PC» para volver a añadirlo.'); renderBar(); }
  };
  stream.getTracks().forEach((t) => { t.onended = lost; });
}

async function capture(withPc) {
  let stream;
  // Solo micrófono: sin cancelación de eco ni de ruido, que borrarían a quienes se oyen por los altavoces o están lejos.
  // Con la PC: la llamada ya llega limpia por su lado, así que conviene quitar su eco del micrófono.
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: withPc, noiseSuppression: false, autoGainControl: true } }); }
  catch (e) { throw new Error(MIC_ERRORS[e.name] ?? `No se pudo abrir el micrófono (${e.name})`); }
  const ctx = new AudioContext({ sampleRate: RATE });
  try {
    await ctx.audioWorklet.addModule('/meeting-worklet.js');
    const node = new AudioWorkletNode(ctx, 'capture', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    ctx.createMediaStreamSource(stream).connect(node);
    await ctx.resume();
    return { ctx, stream, node };
  } catch (e) { stream.getTracks().forEach((t) => t.stop()); ctx.close(); throw e; }
}

/** Manda lo pendiente en orden. Si el servidor no responde se queda en la cola y se reintenta con el siguiente segundo. */
async function pump(r) {
  if (r.sending) return r.sending;
  r.sending = (async () => {
    while (r.queue.length) {
      const { offset, pcm, src } = r.queue[0];
      await api('POST', `/${r.id}/audio?offset=${offset}&src=${src}`, pcm);
      r.queue.shift();
      if (r.failed) { r.failed = false; showError(); }
    }
  })();
  try { await r.sending; } finally { r.sending = null; }
}
const levels = new Array(24).fill(0);
$('#level').append(...levels.map(() => el('i')));
/** Barras con el volumen de los últimos segundos: se ve de un vistazo si el micrófono está oyendo. */
function wave(v) {
  levels.push(v); levels.shift();
  [...$('#level').children].forEach((b, i) => { b.style.transform = `scaleY(${Math.max(0.08, levels[i]).toFixed(2)})`; });
}
function onAudio(r, data) {
  if (data.flushed) return r.flushed?.();
  if (data.level != null) { wave(Math.sqrt(data.level)); return; }
  r.queue.push({ offset: r.offset, pcm: data.pcm, src: data.src });
  r.offset += data.pcm.length;
  if (r.queue.length > MAX_PENDING) r.queue.shift();
  $('#time').textContent = clock(r.offset / RATE);
  if (floating) { const t = floating.document.querySelector('.mt-time'); if (t) t.textContent = clock(r.offset / RATE); }
  pump(r).catch((e) => {
    if (e.status === 404) { // la reunión ya no existe (se borró o se restauró una copia): seguir enviando no sirve
      if (rec === r) { release(); cur = null; act(refresh)(); showError('Esta reunión ya no existe en la oficina (se borró o se restauró una copia). Se dejó de escuchar.'); }
      return;
    }
    r.failed = true; showError(`No se pudo enviar el audio (${e.message}). Se guarda y se reintenta solo.`);
  });
}
async function keepAwake() { try { if (rec && !rec.paused) rec.lock = await navigator.wakeLock?.request('screen'); } catch { /* sin permiso: el equipo puede suspenderse */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });

function release() {
  if (!rec) return;
  rec.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  rec.pc?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  rec.ctx.close(); rec.lock?.release?.();
  rec = null; soon = null;
  levels.fill(0); renderFloat();
}
const listen = act(async (fresh) => {
  if (rec || busy || importing) return;
  busy = true; renderBar();
  let mic = null; let pc = null;
  try {
    if (store.get('pc')) pc = await capturePc(); // va antes: Chrome solo lo permite justo después del clic
    mic = await capture(!!pc); // primero el permiso: si se niega no queda una reunión vacía
    if (fresh) { editing = hit = null; askAll = false; cur = await withPeople(await api('POST', '', {})); }
    tab = 'lines';
    rec = { ...mic, id: cur.id, queue: [], offset: Math.round(cur.duration * RATE), paused: false, sending: null };
    const r = rec;
    r.node.port.onmessage = (ev) => onAudio(r, ev.data);
    if (pc) connectPc(r, pc);
    r.stream.getTracks()[0].onended = () => act(async () => { await finish(); throw new Error('Se desconectó el micrófono. Lo dicho hasta ahora está guardado; puedes seguir escuchando con otro.'); })();
    keepAwake();
  } catch (e) { if (!rec) pc?.getTracks().forEach((t) => t.stop()); if (!rec && mic) { mic.stream.getTracks().forEach((t) => t.stop()); mic.ctx.close(); } throw e; } finally { busy = false; render(); }
});
async function finish() {
  const id = rec?.id ?? cur.id;
  busy = true; renderBar();
  try {
    if (rec) {
      const r = rec;
      if (r.ctx.state === 'running') await Promise.race([new Promise((ok) => { r.flushed = ok; r.node.port.postMessage('flush'); }), new Promise((ok) => setTimeout(ok, 1000))]);
      await pump(r); // si falla, la captura sigue abierta y no se pierde nada
      release();
    }
    const done = await api('POST', `/${id}/stop`, {});
    if (cur?.id === id) cur = done; else await open(id); // se terminó desde otra vista: se muestra lo que quedó
  } finally { busy = false; render(); }
  if (store.get('auto') === '1' && cur?.id === id && cur.lines.length) await makeNotes();
}

// ---------- importar una grabación ----------
const importFile = act(async (file) => {
  if (!file || rec || importing || busy) return;
  const job = { id: null, name: file.name, pct: null, stop: false };
  importing = job; renderBar();
  try {
    const pcm = await decodeFile(file);
    if (job.stop) return;
    const m = await withPeople(await api('POST', '', { title: file.name.replace(/\.[^.]+$/, '') }));
    job.id = m.id; job.pct = 0;
    editing = hit = null; askAll = false; cur = m; tab = 'lines'; render(true);
    try { await sendPcm(pcm, { send: (offset, part) => api('POST', `/${m.id}/audio?file=1&offset=${offset}`, part), stopped: () => job.stop, onProgress: (pct) => { job.pct = pct; renderBar(); } }); }
    finally { const done = await api('POST', `/${m.id}/stop`, {}); if (cur?.id === m.id) cur = done; } // lo leído hasta aquí se conserva
  } finally { importing = null; render(); }
  if (store.get('auto') === '1' && cur?.id === job.id && cur.lines.length) await makeNotes();
});
$('#import').onclick = () => $('#import-file').click();
$('#import-file').onchange = () => { importFile($('#import-file').files[0]); $('#import-file').value = ''; };
$('#import-stop').onclick = () => { if (importing) { importing.stop = true; $('#import-text').textContent = 'Deteniendo…'; } };
$('#drop').ondragover = (ev) => { ev.preventDefault(); $('#drop').classList.add('over'); };
$('#drop').ondragleave = () => $('#drop').classList.remove('over');
$('#drop').ondrop = (ev) => { ev.preventDefault(); $('#drop').classList.remove('over'); importFile(ev.dataTransfer.files[0]); };

// ---------- ventana flotante: lo que se dice, encima de Zoom, Meet o cualquier programa ----------
let floating = null;
$('#float').onclick = act(async () => {
  const w = await documentPictureInPicture.requestWindow({ width: 440, height: 260 });
  floating = w;
  w.document.documentElement.lang = 'es'; w.document.title = 'Reunión en curso';
  w.document.documentElement.style.cssText = document.documentElement.style.cssText; // mismo skin
  w.document.head.append(...[...document.querySelectorAll('link[rel=stylesheet]')].map((l) => el('link', { rel: 'stylesheet', href: l.href })));
  const button = el('button', { type: 'button', textContent: '★ Marcar', onclick: () => mark(false) });
  w.document.body.append(el('div', { className: 'mt-float' }, el('header', {}, el('span', { className: 'mt-rec-dot' }), el('span', { className: 'mt-time' }), button), el('main')));
  w.addEventListener('pagehide', () => { floating = null; renderBar(); });
  renderBar(); renderFloat();
});
function renderFloat() {
  if (!floating) return;
  if (!rec) return floating.close();
  const box = floating.document.querySelector('main');
  if (!box) return;
  const line = (who, text, n) => { const p = el('p', {}, ...(who ? [el('b', { textContent: `${who}: ` })] : []), text); if (n) p.style.setProperty('--who', color(n)); else p.className = 'muted'; return p; };
  const here = cur?.id === rec.id;
  const last = here ? turns(cur.lines).slice(-4).map((t) => line(speakerName(cur, t.speaker), (trOn() && turnTranslation(t)) || t.lines.map((l) => l.text).join(' '), t.speaker)) : [];
  box.replaceChildren(...(here ? last : [line('', 'Vuelve a la reunión en curso para ver aquí el texto.')]), ...(here && soon ? [line('', soon.tr || soon.text)] : []));
}

// ---------- botones ----------
$('#pc-add').onclick = act(async () => {
  const r = rec; const stream = await capturePc();
  if (rec !== r) { stream.getTracks().forEach((t) => t.stop()); return; }
  connectPc(r, stream); renderBar();
});
$('#folder').onchange = act(async () => { cur = await api('PATCH', `/${cur.id}`, { folder: $('#folder').value }); });
$('#folder').onkeydown = (ev) => { if (ev.key === 'Enter') ev.target.blur(); };
$('#home-open').onclick = () => { cur = null; askAll = false; editing = null; justDone.clear(); render(); };
$('#start-new').onclick = $('#start-side').onclick = () => listen(true);
$('#rec').onclick = () => listen(false);
$('#live-go').onclick = () => open(rec.id);
$('#stop').onclick = $('#finish').onclick = act(finish);
$('#pause').onclick = act(async () => {
  if (rec.paused) { await rec.ctx.resume(); rec.paused = false; keepAwake(); } else { await rec.ctx.suspend(); rec.paused = true; rec.lock?.release?.(); wave(0); }
  renderBar();
});
$('#download').onclick = act(async () => { models = await api('POST', '/models', {}); render(); });
$('#title').onchange = act(async () => { cur = await api('PATCH', `/${cur.id}`, { title: $('#title').value }); });
$('#title').onkeydown = (ev) => { if (ev.key === 'Enter') ev.target.blur(); };
$('#recount').onsubmit = act(async (ev) => {
  ev.preventDefault();
  cur = await api('POST', `/${cur.id}/recount`, { speakers: $('#count').value ? Number($('#count').value) : null });
  render();
});
async function copy(button, text) {
  const label = button.textContent;
  await navigator.clipboard.writeText(text);
  button.textContent = '✓ Copiado'; setTimeout(() => { button.textContent = label; }, 1500);
}
$('#copy').onclick = act(() => copy($('#copy'), tab === 'notes' ? notesToMarkdown(cur) : meetingToText(cur)));
$('#export').onclick = () => {
  const url = URL.createObjectURL(new Blob([meetingToMarkdown(cur)], { type: 'text/markdown' }));
  el('a', { href: url, download: `${cur.title.replace(/[\\/:*?"<>|]/g, '-')}.md` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#menu').open = false;
};
document.addEventListener('click', (ev) => { if (!$('#menu').contains(ev.target)) $('#menu').open = false; });
// Atajos: solo cuando no estás escribiendo ni sobre un botón.
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && $('#menu').open) { $('#menu').open = false; return; }
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.target.closest('input, textarea, select')) return;
  const key = ev.key.toLowerCase();
  const onControl = ev.target.closest('button, a, summary, [role=log]');
  const run = key === '/' ? () => $('#search').focus() : key === 'm' && rec ? () => mark() : !player.ready || !cur || askAll ? null
    : key === ' ' && !onControl ? () => player.toggle() : key === 'arrowleft' ? () => player.skip(-10) : key === 'arrowright' ? () => player.skip(10) : null;
  if (run) { ev.preventDefault(); run(); }
});
addEventListener('beforeunload', (ev) => { if (rec || importing) ev.preventDefault(); });
connect();
