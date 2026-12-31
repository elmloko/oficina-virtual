import { specOf, fieldsOf, describeSpec } from './when.js';
import { setupSkins, paintUi } from './skin-picker.js';
import { agentPortrait, initAgentPortraits } from './portraits.js';
// UI sin build. Todo texto de usuario entra por textContent (nunca innerHTML).
import { createOffice } from './office.js';
import { createSupersUi } from './supers-ui.js';
import { deptView, stageFor, uniformLabel } from './skins.js';
import { deptOf, deptsOf } from './office-layout.js';
import { DEFAULT_SPACE, SPACES, spaceOfTask } from './spaces.js';
import { createFilesUi, filesByAnswer } from './files-ui.js';
import { createSettingsUi } from './settings-ui.js';
import { attentionItems, transition, KIND_LABEL } from './attention.js';
import { INBOX_KIND, preview as inboxPreview, chatThread, seenKey } from './inbox.js';
import { createAlerts, SOUNDS } from './alerts.js';
import { threads, activeLinks, ticker as tickerText, prune } from './comms.js';
import { filterTasks, isFiltering, NO_PROJECT } from './filters.js';
import { agentMetrics, summarize, parseTs } from './metrics.js';
import { filterAgents, groupBySpace, spaceTabs, SPACE_TITLES } from './agents-view.js';
import { taskToMarkdown, tasksToMarkdown, printableHtml, MODE_ES } from './exporter.js';
import { parseBlocks, inlineTokens } from './markdown.js';
import { toolSummary } from './log-line.js';

const COLUMNS = [
  ['backlog', 'Hangar (pendientes)'],
  ['queued', 'En cola'],
  ['running', 'En misión'],
  ['review', 'Por revisar'],
  ['done', 'Completadas'],
  ['failed', 'Fallidas'],
];
const MANUAL = new Set(['backlog', 'review', 'done']);
const REVIEWERS = [['reviewer', 'Calidad del código, bugs y regresiones'], ['security', 'Seguridad, secretos y aislamiento entre tenants'], ['tester', 'Cobertura y casos de prueba que faltan']];
const DAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

// ---------- Markdown de los resultados (siempre con textContent, nunca HTML) ----------
const inlineNodes = (s) => {
  const build = (toks) => toks.map((k) => k.t === 'text' ? k.v : k.t === 'code' ? el('code', { textContent: k.v }) : el(k.t === 'b' ? 'strong' : 'em', {}, ...build(k.kids)));
  return build(inlineTokens(s));
};

function mdNodes(blocks) {
  return blocks.map((b) => {
    if (b.type === 'heading') {
      const h = el('div', { className: `md-h md-h${Math.min(b.level, 4)}` }, ...inlineNodes(b.text));
      h.setAttribute('role', 'heading'); h.setAttribute('aria-level', String(b.level + 2)); // dentro del panel, debajo de sus h3
      return h;
    }
    if (b.type === 'list') {
      const list = el(b.ordered ? 'ol' : 'ul', { className: 'md-list' });
      if (b.ordered && b.start !== 1) list.start = b.start;
      for (const it of b.items) { // un elemento de solo texto va directo en el <li>, sin caja extra
        const only = it.blocks.length === 1 && it.blocks[0].type === 'text';
        list.append(el('li', {}, ...(only ? inlineNodes(it.blocks[0].text) : mdNodes(it.blocks))));
      }
      return list;
    }
    if (b.type === 'code') return el('pre', { className: 'md-code' }, el('code', { textContent: b.text }));
    if (b.type === 'rule') return el('hr', { className: 'md-hr' });
    if (b.type === 'table') {
      const cell = (tag, raw, align) => { const c = el(tag, {}, ...inlineNodes(raw)); if (align) c.style.textAlign = align; return c; };
      return el('div', { className: 'md-table-wrap' }, el('table', { className: 'md-table' },
        el('thead', {}, el('tr', {}, ...b.header.map((h, i) => cell('th', h, b.align[i])))),
        el('tbody', {}, ...b.rows.map((r) => el('tr', {}, ...r.map((v, i) => cell('td', v, b.align[i])))))));
    }
    return el('div', { className: 'md-p' }, ...inlineNodes(b.text));
  });
}

/** Rellena `node` con el resultado en Markdown: títulos, listas, tablas, código y negritas. */
function renderResult(node, text, empty = '') {
  if (!text) { node.textContent = empty; return node; }
  node.classList.add('md');
  if (node.dataset.src === text) return node; // mismo texto: no se vuelve a dibujar (conserva el scroll y lo que estés seleccionando)
  const top = node.scrollTop;
  node.dataset.src = text;
  node.replaceChildren(...mdNodes(parseBlocks(text)));
  node.scrollTop = top;
  return node;
}

const state = {
  tasks: new Map(), agents: [], allAgents: [], space: DEFAULT_SPACE, spaces: null, projects: [], providers: [], system: null, logs: [], stats: null, settings: {}, templates: [], schedules: [], costs: null, messages: [], flights: [], lastMsg: null,
  open: null, view: 'office', agentOpen: null, agentLive: null, booted: false,
};

// ---------- utilidades ----------
function toast(msg, isError = true) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isError ? 'show err' : 'show';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, 4000);
}

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || res.statusText); e.status = res.status; e.data = data; throw e; }
  return data;
}
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

function confirmDialog(title, text) {
  return new Promise((resolve) => {
    const d = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true });
    d.returnValue = 'no';
    d.showModal();
  });
}

/** Ejecuta una acción que puede requerir confirmación de edición (409 needsConfirm). */
async function withConfirm(path, text, body = {}) {
  try { return await post(path, body); } catch (e) {
    if (e.status === 409 && e.data?.needsConfirm) {
      if (await confirmDialog('Permitir acciones', text ?? e.message)) return post(path, { ...body, confirm: true });
      return null;
    }
    throw e;
  }
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

const money = (n) => `$${(n ?? 0).toFixed(n && n < 0.1 ? 3 : 2)}`;
const children = (id) => [...state.tasks.values()].filter((t) => t.parent_id === id).sort((a, b) => a.id - b.id);

/** Misiones del modo de oficina activo (las del otro modo siguen su curso y se ven al cambiar). */
const myTasks = () => [...state.tasks.values()].filter((t) => spaceOfTask(t) === state.space);

// ---------- vistas ----------
function showView(v) {
  state.view = v;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.view === v));
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${v}`;
  requestAnimationFrame(fitOffice);
  if (v === 'costs') refreshCosts();
  if (v === 'trash') refreshTrash();
  if (v === 'files') filesUi.refresh();
  clearInterval(showView.timer);
  if (v === 'system') { refreshSystem(); showView.timer = setInterval(refreshSystem, 2000); }
  render();
}

// ---------- Servidores (modo infraestructura): el agente planifica y tú entras a ejecutar ----------
const ENV_ES = { prod: 'producción', staging: 'pruebas', dev: 'desarrollo' };
/** Grupo «Servidores» para el selector de proyecto de Nueva misión. */
/** Los servidores son cosa de la oficina de sistemas: en marketing no se ofrecen. */
const noServers = () => state.space === 'marketing';
const serverOptions = () => (!noServers() && state.servers?.length
  ? [el('optgroup', { label: '🖥 Servidores (infraestructura)' }, ...state.servers.map((s) => el('option', { value: `srv:${s.name}`, textContent: `${s.name} · ${ENV_ES[s.env] ?? s.env}` })))]
  : []);
/**
 * «¿Dónde?» en dos pestañas: 📁 Carpeta (el selector de siempre) y 🖥 Servidores (casillas: uno o varios). El selector sigue
 * mandando el valor (`srv:uno+otro` va en la opción del primero), así el formulario se envía igual. Devuelve quien redibuja.
 */
function serverExtras(select) {
  const label = select.closest('label');
  const field = el('div', { className: 'where', id: label.id });
  field.append(...label.childNodes);
  label.replaceWith(field);
  select.setAttribute('aria-label', '¿Dónde?');
  const folder = el('button', { type: 'button', textContent: '📁 Carpeta' });
  const srv = el('button', { type: 'button', textContent: '🖥 Servidores' });
  const tabs = el('div', { className: 'where-tabs', role: 'group' }, folder, srv);
  const box = el('div', { className: 'chks srv-list' });
  select.before(tabs);
  select.after(box);
  const own = folderAdder(select);
  box.after(own.node);
  let inServers = false;
  const chosen = () => (select.value.startsWith('srv:') ? select.value.slice(4).split('+') : []);
  const restore = () => { for (const o of select.options) if (o.dataset.one) o.value = o.dataset.one; };
  const set = (names) => {
    restore();
    if (!names.length) select.value = '';
    else {
      const opt = [...select.options].find((o) => o.value === `srv:${names[0]}`);
      opt.dataset.one = opt.value;
      opt.value = `srv:${names.join('+')}`;
      opt.selected = true;
    }
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const draw = () => {
    for (const o of select.options) if (o !== select.selectedOptions[0] && o.dataset.one) o.value = o.dataset.one;
    const servers = noServers() ? [] : state.servers ?? [];
    const names = chosen();
    if (names.length) inServers = true;
    if (!servers.length) inServers = false;
    for (const g of select.querySelectorAll('optgroup')) if (g.firstElementChild?.value.startsWith('srv:')) g.hidden = true; // se eligen en su pestaña
    tabs.hidden = !servers.length;
    folder.setAttribute('aria-pressed', String(!inServers));
    srv.setAttribute('aria-pressed', String(inServers));
    select.hidden = inServers;
    box.hidden = !inServers;
    own.draw(!inServers);
    if (!inServers) return box.replaceChildren();
    const checks = servers.map((s) => {
      const c = el('input', { type: 'checkbox', value: s.name, checked: names.includes(s.name) });
      c.onchange = () => set([...box.querySelectorAll('input:checked')].map((x) => x.value));
      return el('label', { className: 'chk', title: `${s.host}${s.notes ? ` · ${s.notes}` : ''}` }, c, el('span', { textContent: `${s.name} · ${ENV_ES[s.env] ?? s.env}` }));
    });
    if (!names.length) { const first = checks[0].querySelector('input'); first.required = true; first.setCustomValidity('Marca al menos un servidor, o pasa a «Carpeta»'); }
    const note = select.closest('#routine-form') ? 'Marca uno o varios. La rutina solo leerá, no cambiará nada.' : 'Marca uno o varios.';
    box.replaceChildren(...checks, el('span', { className: 'muted', textContent: note }));
  };
  folder.onclick = () => {
    inServers = false;
    if (chosen().length) {
      set([]);
      const mode = select.form?.elements.mode; // sin servidor no tiene sentido seguir en modo infraestructura
      if (mode && modeLevel(mode) === 'infra') { mode.value = 'read'; mode.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    draw();
  };
  srv.onclick = () => {
    inServers = true;
    if (!chosen().length) set([]);
    draw();
  };
  select.addEventListener('change', () => own.draw(!inServers));
  select.form?.addEventListener('reset', () => { inServers = false; own.close(); setTimeout(draw); });
  return draw;
}
const folderLabel = (p) => `${p.name.slice(1)} — ${p.path}`;
/** Bajo el selector de carpeta: añadir cualquier carpeta de este equipo por su ruta, o quitarla de la lista. */
function folderAdder(select) {
  const open = el('button', { type: 'button', className: 'mini-link', textContent: '➕ Trabajar en otra carpeta' });
  const remove = el('button', { type: 'button', className: 'mini-link', textContent: 'Quitar de la lista', title: 'No borra nada del disco' });
  const input = el('input', { type: 'text', placeholder: 'Pega la ruta, p. ej. C:\\proyectos\\mi-app', ariaLabel: 'Ruta de la carpeta' });
  const add = el('button', { type: 'button', textContent: 'Agregar' });
  const row = el('div', { className: 'folder-add', hidden: true }, input, add);
  const error = el('p', { className: 'error', role: 'alert' });
  const node = el('div', { className: 'folder-own' }, el('div', { className: 'folder-links' }, open, remove), row, error);
  const selects = () => [select, $('#new-form').project, $('#routine-form').project];
  const draw = (visible) => { node.hidden = !visible; remove.hidden = !select.value.startsWith('~'); };
  const close = () => { row.hidden = true; input.value = ''; error.textContent = ''; };
  const changed = () => select.dispatchEvent(new Event('change', { bubbles: true }));
  const submit = async () => {
    error.textContent = '';
    add.disabled = true;
    try {
      const f = await post('/api/folders', { path: input.value });
      if (!state.projects.some((p) => p.name === f.name)) state.projects.push(f);
      for (const s of new Set(selects())) {
        if ([...s.options].some((o) => o.value === f.name)) continue;
        let group = s.querySelector('optgroup[label="Mis carpetas"]');
        if (!group) { group = el('optgroup', { label: 'Mis carpetas' }); s.append(group); }
        group.append(el('option', { value: f.name, textContent: folderLabel(f) }));
      }
      close();
      select.value = f.name;
      changed();
    } catch (e) { error.textContent = e.message; } finally { add.disabled = false; }
  };
  open.onclick = () => { row.hidden = !row.hidden; error.textContent = ''; if (!row.hidden) input.focus(); };
  add.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }; // Enter no crea la misión
  remove.onclick = async () => {
    const name = select.value;
    error.textContent = '';
    try {
      await api(`/api/folders/${encodeURIComponent(name)}`, { method: 'DELETE' });
      state.projects = state.projects.filter((p) => p.name !== name);
      for (const s of new Set(selects())) for (const o of [...s.options]) if (o.value === name) o.remove();
      select.value = '';
      changed();
    } catch (e) { error.textContent = e.message; }
  };
  return { node, draw, close };
}
/** Si el destino es un servidor, el modo pasa a «infraestructura» (no se puede editar un servidor). */
/** Permiso real del modo elegido: los modos de trabajo (arreglar, laravel, srv_pull…) traen el suyo en data-level. */
const modeLevel = (sel) => sel.selectedOptions[0]?.dataset.level ?? sel.value;
function applyServerMode(form) {
  const srv = String(form.project.value).startsWith('srv:');
  for (const o of form.mode.options) if (['edit', 'full'].includes(o.dataset.level ?? o.value)) o.disabled = srv; // en un servidor solo los modos de servidor
  if (srv && modeLevel(form.mode) !== 'infra') form.mode.value = 'infra';
  if (form.engine) for (const o of form.engine.options) o.disabled = false; // editar, operar y control total valen con cualquier motor
}
/** Aviso del modo infraestructura: si falta el servidor de destino, lo dice claro (sin él Claude solo puede dejar un plan). */
function infraHint(node, form) {
  const infra = modeLevel(form.mode) === 'infra';
  const needsServer = infra && !String(form.project.value).startsWith('srv:') && ['auto', 'claude'].includes(form.engine.value);
  node.hidden = !infra;
  node.className = needsServer ? 'error' : 'hint';
  node.textContent = needsServer
    ? (state.servers?.length
      ? '⚠ Falta el servidor de destino: márcalo en «¿Dónde?», pestaña 🖥 Servidores. Sin él, el agente no puede operar nada.'
      : '⚠ Aún no tienes servidores registrados. Agrégalo en Sistema → Ajustes → Servidores (nombre, host, usuario, entorno) y vuelve aquí a elegirlo en «¿Dónde?».')
    : '🖥 Con un servidor de destino, el agente opera el servidor por SSH. Lo de solo lectura corre solo; lo fuerte (borrar, reiniciar, instalar, permisos, firewall, escribir archivos…) te lo pregunta antes, y en producción también los cambios leves. Vale con cualquier motor.';
}
const serverTests = new Map(); // nombre -> último resultado de «Probar conexión»
function renderServers() {
  const list = state.servers ?? [];
  const setPassword = (s, password) => guard(async () => {
    const r = await api(`/api/servers/${encodeURIComponent(s.name)}/password`, { method: 'PUT', body: JSON.stringify({ password }) });
    toast(r.has_password ? 'Contraseña guardada' : 'Contraseña quitada: se usará tu llave SSH', false);
    state.servers = await api('/api/servers'); renderServers();
  });
  $('#sys-servers').replaceChildren(...(list.length ? list.map((s) => {
    const pw = el('input', { type: 'password', placeholder: s.has_password ? 'Nueva contraseña' : 'Contraseña del servidor', autocomplete: 'new-password', maxLength: 200 });
    const form = el('form', { className: 'srv-pw', hidden: true }, pw,
      el('button', { type: 'submit', className: 'primary', textContent: 'Guardar' }),
      ...(s.has_password ? [el('button', { type: 'button', className: 'danger', textContent: 'Quitar contraseña', onclick: setPassword(s, '') })] : []));
    form.onsubmit = async (e) => { e.preventDefault(); if (pw.value) { await setPassword(s, pw.value)(); pw.value = ''; } };
    return el('div', { className: 'srv-item' }, el('div', { className: 'srv-row' },
      el('span', { className: `pill ${s.env === 'prod' ? 'bad' : 'ok'}`, textContent: ENV_ES[s.env] ?? s.env }),
      el('strong', { textContent: s.name }),
      el('span', { className: 'muted', title: s.hostkey ? `Huella fijada: ${s.hostkey}` : 'La huella se fija en la primera conexión', textContent: `${s.user ? `${s.user}@` : ''}${s.host}:${s.port} · ${s.client === 'plink' ? 'plink' : 'SSH'} · ${s.has_password ? '🔑 contraseña guardada' : 'llave SSH'}${s.hostkey ? ' · huella ✓' : ''}${s.allow_all ? ' · 🔓 sin preguntar' : ''}${s.notes ? ` · ${s.notes}` : ''}` }),
      el('span', { className: 'srv-btns' },
        el('button', { type: 'button', textContent: serverTests.get(s.name)?.busy ? 'Probando…' : '🔌 Probar conexión', disabled: !!serverTests.get(s.name)?.busy, title: 'Entra al servidor y corre un comando de solo lectura (hostname y uptime)', onclick: guard(async () => {
          serverTests.set(s.name, { busy: true }); renderServers();
          try { serverTests.set(s.name, await post(`/api/servers/${encodeURIComponent(s.name)}/test`)); state.servers = await api('/api/servers'); } // la primera conexión fija la huella
          catch (e) { serverTests.set(s.name, { ok: false, ms: 0, detail: e.status === 404 ? 'Reinicia la oficina para activar la prueba' : e.message }); }
          renderServers();
        }) }),
        el('button', { type: 'button', className: s.allow_all ? 'danger' : '', textContent: s.allow_all ? '🔒 Volver a preguntar' : '🔓 Permitir todo', title: 'En este servidor el agente ejecuta sin preguntar (en todas las misiones)', onclick: guard(async () => {
          if (!s.allow_all && !(await confirmDialog('Permitir todo en «' + s.name + '»', 'En TODAS las misiones sobre este servidor el agente ejecutará cualquier comando sin preguntarte, incluso borrar o reiniciar' + (s.env === 'prod' ? ' — y es PRODUCCIÓN' : '') + '. Todo queda en el historial. Puedes volver a activar las preguntas aquí cuando quieras. ¿Seguro?'))) return;
          await saveServers(list.map((x) => (x.name === s.name ? { ...x, allow_all: !s.allow_all } : x)));
        }) }),
        el('button', { type: 'button', textContent: s.client === 'plink' ? '⇄ Usar SSH' : '⇄ Usar plink', title: 'Cambia el programa con el que la oficina se conecta a este servidor', onclick: guard(() => saveServers(list.map((x) => (x.name === s.name ? { ...x, client: s.client === 'plink' ? 'ssh' : 'plink' } : x)))) }),
        el('button', { type: 'button', textContent: '✏ Editar', ariaLabel: `Editar ${s.name}`, onclick: () => editServer(s) }),
        el('button', { type: 'button', textContent: s.has_password ? 'Cambiar contraseña' : 'Poner contraseña', onclick: () => { form.hidden = !form.hidden; if (!form.hidden) pw.focus(); } }),
        el('button', { className: 'danger', textContent: 'Quitar', onclick: guard(async () => {
          if (!(await confirmDialog('Quitar servidor', `«${s.name}» deja de aparecer como destino y se borra su contraseña guardada. No se toca el servidor real.`))) return;
          await saveServers(list.filter((x) => x.name !== s.name));
        }) }))), ...testResult(s.name), form);
  }) : [el('p', { className: 'hint', textContent: 'Aún no hay servidores. Agrégalos para usarlos como destino en el modo infraestructura.' })]));
}
/** La línea con el resultado de la prueba bajo un servidor. */
function testResult(name) {
  const t = serverTests.get(name);
  if (!t || t.busy) return [];
  return [el('div', { className: `srv-test ${t.ok ? 'ok' : 'fail'}`, role: 'status', textContent: t.ok ? `✔ Conecta (${(t.ms / 1000).toFixed(1)} s) · ${t.detail}` : `✖ No conecta: ${t.detail}` })];
}
/** Carga un servidor en el formulario de abajo para corregirlo. El nombre no cambia: su contraseña y sus misiones van por él. */
function editServer(s) {
  const f = $('#server-form');
  f.reset();
  const field = f.elements;
  for (const k of ['name', 'host', 'user', 'port', 'env', 'client', 'notes']) field[k].value = s[k] ?? '';
  f.dataset.edit = s.name;
  field.name.readOnly = true;
  field.name.title = 'El nombre no se cambia al editar';
  field.password.placeholder = s.has_password ? 'Contraseña (vacío = la misma)' : 'Contraseña (opcional)';
  f.querySelector('[type=submit]').textContent = 'Guardar cambios';
  f.querySelector('.srv-cancel').hidden = false;
  f.scrollIntoView({ block: 'nearest' });
  field.host.focus();
}
async function saveServers(list) {
  const clean = list.map(({ has_password, hostkey, ...rest }) => rest); // la huella y la contraseña las gestiona el servidor
  state.servers = await api('/api/servers', { method: 'PUT', body: JSON.stringify({ servers: clean }) });
  renderServers(); fillSelects(); toast('Servidores guardados', false);
}
function setupServers() {
  const f = $('#server-form');
  f.onsubmit = guard(async (e) => {
    e.preventDefault();
    const { password, ...s } = Object.fromEntries(new FormData(f));
    const list = state.servers ?? [];
    const at = list.findIndex((x) => x.name.toLowerCase() === s.name.trim().toLowerCase());
    // si ya existe se actualiza en su sitio y conserva lo que el formulario no muestra («Permitir todo»)
    await saveServers(at < 0 ? [...list, s] : list.map((x, i) => (i === at ? { ...x, ...s } : x)));
    if (password) { await api(`/api/servers/${encodeURIComponent(s.name.trim())}/password`, { method: 'PUT', body: JSON.stringify({ password }) }); state.servers = await api('/api/servers'); renderServers(); toast('Contraseña guardada', false); }
    f.reset();
  });
  const cancel = el('button', { type: 'button', className: 'srv-cancel', textContent: 'Cancelar', hidden: true, onclick: () => f.reset() });
  f.append(cancel);
  f.addEventListener('reset', () => { // deja el formulario como para agregar uno nuevo
    delete f.dataset.edit;
    f.elements.name.readOnly = false;
    f.elements.name.title = '';
    f.elements.password.placeholder = 'Contraseña (opcional)';
    f.querySelector('[type=submit]').textContent = 'Agregar';
    cancel.hidden = true;
  });
  renderServers();
}

// ---------- Permisos de infraestructura: el agente pide ejecutar algo fuerte en un servidor y espera tu respuesta ----------
const approvalSeen = new Set();
const approvalSoundFor = new Set();
// mientras algo siga esperando tu decisión, el aviso se repite cada 30 s
setInterval(() => { if (state.approvals?.length) alerts.ask({ title: 'Sigue pendiente un permiso', body: 'Un agente espera tu decisión', onClick: showApproval }); }, 30_000);
async function refreshApprovals() {
  let list = [];
  try { list = await api('/api/approvals'); } catch { return; }
  state.approvals = list;
  const btn = $('#approvals-btn');
  btn.hidden = !list.length;
  btn.textContent = `⏸ ${list.length} ${list.length === 1 ? 'permiso pendiente' : 'permisos pendientes'}`;
  const fresh = list.some((a) => !approvalSeen.has(a.id));
  for (const a of list) approvalSeen.add(a.id);
  if (fresh) {
    const a = list.find((x) => !approvalSoundFor.has(x.id)) ?? list[0];
    alerts.ask({ title: 'Un agente pide tu permiso', body: `${a.server}: ${a.command.slice(0, 120)}`, onClick: showApproval });
  }
  for (const a of list) approvalSoundFor.add(a.id);
  const dlg = $('#approval-dialog');
  if (!list.length) { if (dlg.open) dlg.close(); return; }
  if (dlg.open || fresh) showApproval();
}
function showApproval() {
  const a = state.approvals?.[0];
  if (!a) return;
  const t = state.tasks.get(a.task_id);
  const srv = state.servers?.find((s) => s.name === a.server);
  $('#ap-title').textContent = a.critical ? '⚠ Acción destructiva: necesita tu permiso' : 'Un agente pide tu permiso';
  $('#ap-meta').textContent = `Misión #${a.task_id}${t ? ` · ${t.title}` : ''} · servidor ${a.server}${srv ? ` (${ENV_ES[srv.env] ?? srv.env})` : ''}${state.approvals.length > 1 ? ` · +${state.approvals.length - 1} más en espera` : ''}`;
  $('#ap-cmd').textContent = a.command;
  $('#ap-why').textContent = `Por qué te lo pregunta: ${a.reason}.${srv?.env === 'prod' ? ' Es un servidor de PRODUCCIÓN.' : ''}`;
  $('#ap-why').className = a.critical || srv?.env === 'prod' ? 'error' : 'hint';
  const decide = (kind) => guard(async () => {
    await post(`/api/approvals/${a.id}/${kind}`);
    toast(kind === 'approve' ? 'Aprobado: se ejecuta' : 'Rechazado: no se ejecuta', false);
    await refreshApprovals();
  });
  $('#ap-ok').onclick = decide('approve');
  $('#ap-no').onclick = decide('deny');
  $('#ap-all').onclick = guard(async () => {
    if (!(await confirmDialog('Permitir todo en esta misión', `El agente podrá ejecutar CUALQUIER comando en ${a.server} sin preguntarte, incluso borrar, reiniciar o cambiar permisos${srv?.env === 'prod' ? ' — y es PRODUCCIÓN' : ''}. Todo queda en el historial. Se apaga solo al terminar la misión, o antes desde el panel de la misión. ¿Seguro?`))) return;
    await post(`/api/tasks/${a.task_id}/allow-all`, { enabled: true });
    toast('Permitir todo: el agente ya no te preguntará en esta misión', false);
    await refreshApprovals();
  });
  if (!$('#approval-dialog').open) $('#approval-dialog').showModal();
}
function setupApprovals() {
  $('#approvals-btn').onclick = showApproval;
  $('#approval-dialog').addEventListener('close', () => {});
  refreshApprovals(); setInterval(refreshApprovals, 4000);
}

/** Ajusta el mapa para que quepa entero en la ventana (sin scroll), conservando su proporción. */
function fitOffice() {
  const stage = document.querySelector('#view-office .stage');
  const canvas = $('#office');
  if (!stage || !canvas.width || $('#view-office').hidden) return;
  const w = stage.clientWidth; const h = stage.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(w / canvas.width, h / canvas.height);
  canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
  canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
  canvas.dataset.textScale = (Math.round(Math.min(1.25, Math.max(1, 0.9 / scale)) * 20) / 20).toFixed(2); // los rótulos crecen cuando el mapa se ve pequeño
}
window.addEventListener('resize', fitOffice);
if (window.ResizeObserver) new ResizeObserver(fitOffice).observe(document.body);

/** Estado de LM Studio para la cabecera: "apagado" (desactivado en Sistema), "activo" (servidor encendido) o "sin servidor"; null si aún no se sabe. */
function lmStatus() {
  const known = state.system ? state.system.providers.some((p) => p.name === 'lmstudio' && p.enabled) : state.providers.some((p) => p.name === 'lmstudio');
  if (!known) return state.system || state.modelInfo ? 'apagado' : null;
  if (!state.modelInfo) return null;
  return state.modelInfo.lmstudio_up ? 'activo' : 'sin servidor';
}

function render() {
  const s = state.stats;
  const off = s?.off ?? state.enginesOff ?? [];
  const eng = (name, key) => (off.includes(key) ? `${name} apagado` : `${name} ${s.active[key] ?? 0}/${s.limit?.[key] ?? '?'}`);
  $('#stats').textContent = s ? `${eng('Claude Code', 'claude')} · ${eng('Ollama', 'ollama')} · ${eng('Codex', 'codex')} · ${lmStatus() ? `LM Studio ${lmStatus()}${lmStatus() === 'activo' ? ` ${s.active.lmstudio ?? 0}/${s.limit?.lmstudio ?? 1}` : ''} · ` : ''}${s.waiting} en espera${s.paused ? ' · COLA EN PAUSA' : ''}` : '';
  const apiActive = s ? Object.entries(s.active).filter(([k]) => !['claude', 'ollama', 'codex', 'lmstudio'].includes(k)).reduce((a, [, v]) => a + v, 0) : 0;
  office.update({ space: state.space, agents: state.agents, tasks: myTasks(), stats: s ? { ...s, off, apiActive, apiLimit: s.limit?.api ?? 1 } : null });
  office.setComms({ links: activeLinks(state.tasks), flights: state.flights });
  paintComms();
  if (state.view === 'system') renderComms();
  const attn = attentionItems(myTasks());
  paintBadge(attn.length);
  paintSpaceSwitch();
  if (state.view === 'attention') renderAttention(attn);
  if (state.view === 'office') renderInbox(attn);
  if (state.view === 'board') renderBoard();
  if (state.view === 'routines') renderRoutines();
  if (state.view === 'costs') renderMetrics();
  if (state.view === 'system' && state.system) renderSystem();
  if (state.open) drawer(state.tasks.get(state.open));
  if (state.agentOpen) renderAgent();
}

// ---------- comunicación entre agentes ----------
/** Llega un mensaje entre agentes (por WebSocket): se anota, se anima el sobre en la oficina y se avisa. */
function onMessage(msg) {
  const i = state.messages.findIndex((x) => x.id === msg.id);
  if (i >= 0) { state.messages[i] = msg; return; } // la petición se reenvía al enlazarla con la misión del colega
  state.messages.push(msg);
  if (state.messages.length > 400) state.messages.shift();
  state.flights = [...prune(state.flights, Date.now()), { from: msg.from_agent, to: msg.to_agent, kind: msg.kind, t0: Date.now() }];
  state.lastMsg = { text: tickerText(msg), at: Date.now() };
  if (!document.hidden) toast(`🤝 ${tickerText(msg)}`, false);
}

/** Pestaña (contador de consultas en curso) y rótulo bajo el mapa con el último mensaje. */
function paintComms() {
  const n = activeLinks(state.tasks).length;
  const b = $('#comms-badge');
  b.hidden = !n; b.textContent = String(n);
  const t = $('#comms-ticker');
  const fresh = state.lastMsg && Date.now() - state.lastMsg.at < 30_000;
  t.hidden = !fresh;
  if (fresh) t.textContent = ` · 💬 ${state.lastMsg.text}`;
}
setInterval(paintComms, 2000);

const when = (ts) => { try { return parseTs(ts).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

function bubble(m) {
  const long = m.text.length > 500;
  // mensajes entre agentes: vienen en Markdown (el resumen plegado se queda en texto plano)
  const body = long ? el('details', {}, el('summary', { textContent: `${m.text.slice(0, 220)}…` }), renderResult(el('div', { className: 'b-full' }), m.text)) : renderResult(el('div', { className: 'b-text' }), m.text);
  return el('div', { className: `bubble ${m.kind}` },
    el('div', { className: 'b-head' }, el('strong', { textContent: m.from_agent }), el('span', { className: 'muted', textContent: `→ ${m.to_agent} · ${when(m.created_at)}` })),
    body);
}

function renderComms() {
  const list = $('#comms-list');
  const th = threads(state.messages, state.tasks);
  const on = state.settings.collab > 0;
  const tg = $('#collab-toggle');
  tg.textContent = on ? '🤝 Colaboración: activada' : '🚫 Colaboración: apagada';
  tg.className = on ? '' : 'danger';
  renderIfChanged(list, [th.map((x) => [x.taskId, x.items.map((m) => m.id + ':' + m.child_id), x.waiting, x.task?.status]), on], () => {
    if (!th.length) return [el('div', { className: 'empty', textContent: on ? 'Todavía no hubo comunicaciones. Cuando un agente necesite ayuda de otro especialista, la conversación aparecerá aquí.' : 'La colaboración está apagada: los agentes no pueden pedirse ayuda entre sí.' })];
    return th.map((x) => {
      const head = el('button', { type: 'button', className: 'thread-head', title: 'Abrir la misión' },
        el('span', { className: 'th-title', textContent: `#${x.taskId} ${x.task?.title ?? '(misión eliminada)'}` }),
        el('span', { className: 'th-who', textContent: `${x.asker} ⇄ ${x.helpers.join(', ')}` }),
        el('span', { className: `th-state ${x.waiting.length ? 'wait' : 'ok'}`, textContent: x.waiting.length ? `⏳ esperando a ${x.waiting.join(', ')}` : '✓ respondieron todos' }));
      if (x.task) head.onclick = () => openDrawer(x.taskId);
      return el('article', { className: 'thread' }, head, ...x.items.map(bubble));
    });
  });
}

// ---------- tablero ----------
// ---------- búsqueda y filtros del tablero ----------
const boardFilter = { q: '', agent: '', project: '', status: '' };
const filteredTasks = () => filterTasks(myTasks(), boardFilter);

function download(name, text, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const slug = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'mision';

/** Abre el informe en una ventana lista para imprimir: ahí se elige «Guardar como PDF». */
function printPdf(md, title) {
  const w = window.open('', '_blank');
  if (!w) { toast('El navegador bloqueó la ventana: permite pop-ups para exportar a PDF'); return; }
  w.document.write(printableHtml(md, title));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

function describeFilter(f) {
  return [f.q?.trim() && `texto «${f.q.trim()}»`, f.agent && `agente ${f.agent}`, f.project && (f.project === NO_PROJECT ? 'sin proyecto' : `proyecto ${f.project}`), f.status && `estado ${STATUS_ES[f.status] ?? f.status}`].filter(Boolean).join(', ');
}

function fillBoardTools() {
  const keep = { agent: boardFilter.agent, project: boardFilter.project, status: boardFilter.status };
  $('#f-agent').replaceChildren(el('option', { value: '', textContent: 'Todos los agentes' }), ...state.agents.map((a) => el('option', { value: a.name, textContent: a.name })));
  $('#f-project').replaceChildren(el('option', { value: '', textContent: 'Todos los proyectos' }), el('option', { value: NO_PROJECT, textContent: '(sin proyecto)' }), ...state.projects.map((p) => el('option', { value: p.name, textContent: p.name })));
  $('#f-status').replaceChildren(el('option', { value: '', textContent: 'Todos los estados' }), ...COLUMNS.map(([s, l]) => el('option', { value: s, textContent: l })));
  for (const k of Object.keys(keep)) $('#f-' + k).value = keep[k];
}

function setupBoardTools() {
  fillBoardTools();
  const apply = () => { boardFilter.q = $('#f-q').value; for (const k of ['agent', 'project', 'status']) boardFilter[k] = $('#f-' + k).value; renderBoard(); };
  $('#f-q').addEventListener('input', apply);
  for (const k of ['agent', 'project', 'status']) $('#f-' + k).addEventListener('change', apply);
  $('#f-clear').onclick = () => { $('#board-tools').reset(); apply(); };
  $('#f-export').onclick = guard(async () => {
    const list = filteredTasks().sort((a, b) => b.id - a.id);
    if (!list.length) { toast('No hay misiones para exportar con este filtro'); return; }
    const note = isFiltering(boardFilter) ? `Filtro: ${describeFilter(boardFilter)}` : '';
    download(`misiones-${new Date().toISOString().slice(0, 10)}.md`, tasksToMarkdown(list, { title: 'Misiones — Oficina Virtual', note }));
  });
}

function renderBoard() {
  const board = $('#board');
  board.replaceChildren();
  const visible = filteredTasks();
  $('#f-count').textContent = isFiltering(boardFilter) ? `${visible.length} de ${myTasks().length}` : '';
  for (const [status, label] of COLUMNS) {
    const tasks = visible.filter((t) => t.status === status && !t.parent_id).sort((a, b) => b.id - a.id);
    // los pasos de un plan se muestran dentro de su objetivo y también sueltos, para seguimiento global
    const steps = visible.filter((t) => t.status === status && t.parent_id).sort((a, b) => a.id - b.id);
    const cards = el('div', { className: 'cards' });
    const total = tasks.length + steps.length;
    const col = el('section', { className: 'col' }, el('h2', {}, el('span', { textContent: label }), el('span', { textContent: total })), cards);
    col.dataset.status = status;
    if (MANUAL.has(status)) {
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', guard(async (e) => {
        e.preventDefault();
        col.classList.remove('over');
        const id = Number(e.dataTransfer.getData('text/plain'));
        await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
      }));
    }
    for (const t of [...tasks, ...steps]) cards.append(card(t));
    board.append(col);
  }
}

function card(t) {
  const kids = t.kind === 'objective' ? children(t.id) : [];
  const c = el('article', { className: `card ${t.status}`, draggable: true, tabIndex: 0 });
  const meta = el('div', { className: 'm' },
    t.kind === 'objective'
      ? el('span', { textContent: t.orch ? '👥 en equipo · ' + coordName(t) : '👥 en equipo' })
      : el('span', { className: 'agent-label' }, agentPortrait(t.agent), t.agent),
    el('span', { textContent: t.project ? `📁 ${t.project}` : 'sin proyecto' }),
    el('span', { className: 'tag', textContent: t.used_model ? `${t.engine} · ${t.used_model}` : t.engine }),
  );
  if (t.mode === 'edit') meta.append(el('span', { className: 'tag edit', textContent: 'edita' }));
  if (t.mode === 'infra') meta.append(el('span', { className: 'tag', textContent: 'infra' }));
  if (t.mode === 'full') meta.append(el('span', { className: 'tag edit', textContent: '⚡ control total' }));
  const MODE_TAG = { explain: 'explica', review: 'revisa', write: 'redacta', ideas: 'ideas', summary: 'resume', translate: 'traduce', debug_plan: 'diagnostica', sql: 'SQL', diplomado: 'diplomado', excel_help: 'Excel', compare: 'compara', docs: 'documenta', fix: 'arregla', laravel: 'Laravel', ui: 'interfaz', tests: 'tests', srv_status: 'estado', srv_pull: 'git pull', srv_web: 'HTTPS', srv_fix: 'emergencia', pc_setup: 'instala', local_ai: 'IA local', excel_files: 'Excel', mk_campaign: 'campaña', mk_ads: 'anuncios', mk_social: 'redes', mk_content: 'contenido', mk_email: 'correo', mk_image: 'imagen', mk_video: 'video', mk_report: 'métricas' };
  const kind = t.recipe || t.mode;
  if (MODE_TAG[kind]) meta.append(el('span', { className: 'tag', textContent: MODE_TAG[kind], title: MODE_ES[kind] }));
  if (kids.length) meta.append(el('span', { textContent: `pasos ${kids.filter((k) => ['review', 'done'].includes(k.status)).length}/${kids.length}` }));
  if (t.parent_id) meta.append(el('span', { textContent: `↳ #${t.parent_id}` }));
  if (t.forked_from) meta.append(el('span', { className: 'tag', textContent: `⧉ copia de #${t.forked_from}` }));
  if (t.review_of) meta.append(el('span', { textContent: `revisa #${t.review_of}` }));
  if (t.consult_of) meta.append(el('span', { className: 'tag collab', textContent: `🤝 consulta de #${t.consult_of}` }));
  const asked = activeLinks(state.tasks).filter((l) => l.parentId === t.id);
  if (asked.length) meta.append(el('span', { className: 'tag collab', textContent: `🤝 esperando a ${asked.map((l) => l.to).join(', ')}` }));
  if (t.chain?.length) meta.append(el('span', { textContent: `revisan: ${t.chain.join(', ')}` }));
  if (t.depends_on?.length) meta.append(el('span', { textContent: `espera ${t.depends_on.map((d) => '#' + d).join(' ')}` }));
  // De un vistazo: lo que lanzó una rutina sola o lo que pediste tú
  if (t.schedule_id) c.classList.add('routine');
  const kindTag = el('span', { className: `kind${t.schedule_id ? ' routine' : ''}`, textContent: t.schedule_id ? '⏱ Rutina' : '🎯 Misión', title: t.schedule_id ? 'La lanzó una rutina programada' : 'La creaste tú' });
  c.append(kindTag, el('div', { className: 't', textContent: `#${t.id} ${t.title}` }), meta);
  c.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', String(t.id)));
  c.addEventListener('click', () => openDrawer(t.id, 'board'));
  c.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(t.id, 'board'); });
  return c;
}

// ---------- panel lateral ----------
/** `from`: desde dónde se abrió ('board' = tarjeta del Tablero); decide si se cierra solo al responder. */
async function openDrawer(id, from = null) {
  closeAgent();
  state.open = id;
  state.openFrom = from;
  $('#d-log').replaceChildren();
  for (const ev of await api(`/api/tasks/${id}/events`)) logLine(ev);
  drawer(state.tasks.get(id));
  $('#d-log').scrollTop = $('#d-log').scrollHeight; // ya visible: se abre en lo último que pasó
  loadAtts(id);
}

/** Cambia el título en el propio encabezado: Enter guarda, Esc cancela. Es solo la etiqueta: las instrucciones no cambian. */
function renameTask(id) {
  const t = state.tasks.get(id);
  if (!t || state.renaming === id) return;
  state.renaming = id;
  const input = el('input', { value: t.title, maxLength: 200, ariaLabel: 'Título' });
  const close = () => { if (state.renaming !== id) return; state.renaming = null; if (state.open === id) $('#d-title').textContent = `#${id} ${state.tasks.get(id)?.title ?? ''}`; };
  const save = guard(async () => {
    const title = input.value.trim();
    if (state.renaming !== id) return;
    if (title && title !== t.title) { const u = await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }); state.tasks.set(id, { ...state.tasks.get(id), title: u.title, description: u.description }); toast('Título cambiado', false); }
    close();
  });
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  input.onblur = save;
  $('#d-title').replaceChildren(input);
  input.focus(); input.select();
}

/** Lo que pediste y su título. Sin descripción (misiones antiguas o de Telegram), el título es la instrucción. */
function instructionBlocks(t) {
  const block = (label, text) => el('div', {}, el('h4', { textContent: label }), el('div', { className: 'it', textContent: text }));
  const desc = t.description?.trim();
  if (t.kind === 'objective') return [block('Misión en equipo', t.title), ...(desc ? [block('Lo que pediste', desc)] : [])];
  return desc ? [block('Instrucciones (lo que hace el agente)', desc), block('Título (solo etiqueta)', t.title)] : [block('Instrucciones (sin descripción: se usa el título)', t.title)];
}

// panel de detalle: ancho por defecto; «⤢» lo lleva a pantalla completa (se recuerda)
const DRAWER_KEY = 'oficina.drawer.full';
function setupDrawerSize() {
  const d = $('#drawer');
  try { d.classList.toggle('full', localStorage.getItem(DRAWER_KEY) === '1'); } catch { /* sin almacenamiento */ }
  $('#d-expand').onclick = () => {
    const full = d.classList.toggle('full');
    try { localStorage.setItem(DRAWER_KEY, full ? '1' : '0'); } catch { /* sin almacenamiento */ }
  };
}
/** Los títulos «Registro» y «Resultado» pliegan su recuadro (el otro ocupa su sitio) y se recuerda. */
function setupFold(box, key, cls) {
  const button = $(`#${box}-toggle`);
  const paint = (hidden) => {
    button.closest('.d-right').classList.toggle(cls, hidden);
    button.setAttribute('aria-expanded', String(!hidden));
  };
  let hidden = false;
  try { hidden = localStorage.getItem(key) === '1'; } catch { /* sin almacenamiento */ }
  paint(hidden);
  button.onclick = () => {
    hidden = !hidden;
    paint(hidden);
    if (!hidden && box === 'd-log') $('#d-log').scrollTop = $('#d-log').scrollHeight;
    try { localStorage.setItem(key, hidden ? '1' : '0'); } catch { /* vale solo esta sesión */ }
  };
}
/**
 * «Resultado» no se pisa al seguir conversando: cada respuesta queda con lo que pediste y cuándo (lo nuevo arriba).
 * Las respuestas anteriores salen de la propia conversación guardada en la misión.
 */
async function renderHistory(node, t) {
  const key = `${t.id}|${t.status}|${t.updated_at}|${t.result?.length ?? 0}`;
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  let events;
  try { events = await api(`/api/tasks/${t.id}/events`); } catch { delete node.dataset.key; return; }
  if (state.open !== t.id || node.dataset.key !== key) return; // ya se abrió otra cosa
  const turns = [];
  let ask = { text: t.description?.trim() || t.title, ts: t.created_at };
  let last = null;
  for (const ev of events) {
    if (ev.kind === 'answer') { turns.push({ ask, text: ev.text }); last = ev.text; ask = null; }
    if (ev.kind === 'user') ask = { text: ev.text, ts: ev.ts };
  }
  if (!turns.length) { // una sola respuesta: se ve como siempre
    if (node.dataset.history) { node.replaceChildren(); delete node.dataset.history; delete node.dataset.src; }
    return renderResult(node, t.result);
  }
  if (t.result && t.result !== last) turns.push({ ask, text: t.result });
  else if (ask) turns.push({ ask, text: ['queued', 'running'].includes(t.status) ? '⏳ Trabajando en esto…' : 'Sin respuesta nueva.' });
  const same = node.dataset.history === String(t.id);
  const open = new Map([...node.querySelectorAll(':scope > details')].map((d) => [d.dataset.turn, d.open]));
  const isNew = !same || Number(node.dataset.turns) !== turns.length;
  node.dataset.history = String(t.id);
  node.dataset.turns = String(turns.length);
  delete node.dataset.src;
  node.classList.remove('md');
  const items = turns.map((turn, i) => {
    const latest = i === turns.length - 1;
    const asked = (turn.ask?.text ?? 'el agente siguió trabajando').replace(/\s+/g, ' ');
    const head = el('summary', {},
      el('b', { textContent: latest ? 'Última' : `#${i + 1}` }),
      turn.ask?.ts ? el('time', { textContent: fmtStamp(turn.ask.ts) }) : '',
      el('span', { textContent: asked.length > 110 ? `${asked.slice(0, 110)}…` : asked, title: turn.ask?.text ?? '' }));
    const d = el('details', { className: 'turn', open: isNew ? latest : open.get(String(i)) ?? latest }, head, renderResult(el('div'), turn.text));
    d.dataset.turn = String(i);
    return d;
  });
  node.replaceChildren(...items.reverse());
  if (isNew) node.scrollTop = 0;
}
function logLine(ev) { appendLine($('#d-log'), ev, state.tasks.get(state.open)); }

function drawer(t) {
  if (!t) { $('#drawer').hidden = true; state.open = null; return; }
  $('#drawer').hidden = false;
  if (state.renaming !== t.id) { state.renaming = null; $('#d-title').textContent = `#${t.id} ${t.title}`; } // no quitarte el campo mientras escribes
  $('#d-rename').onclick = () => renameTask(t.id);
  const deps = t.depends_on?.length ? ` · depende de ${t.depends_on.map((d) => '#' + d).join(', ')}` : '';
  $('#d-meta').title = t.workdir ? `Carpeta: ${t.workdir}` : '';
  $('#d-meta').textContent = `${t.forked_from ? `⧉ copia de #${t.forked_from} · ` : ''}${t.kind === 'objective' ? coordName(t) : t.agent} · ${t.project || 'sin proyecto'} · ${t.engine}${t.used_model || t.model ? ':' + (t.used_model || t.model) : ''}/${MODE_ES[t.recipe || t.mode] ?? t.mode} · ${STATUS_ES[t.status] ?? t.status}${deps}${t.error ? ' · ' + t.error : ''}`;
  renderHistory($('#d-result'), t);
  $('#d-result-when').textContent = t.result && t.finished_at ? ` · ${fmtStamp(t.finished_at)}` : '';
  renderIfChanged($('#d-files'), [t.id, t.status, t.finished_at, filesRev], () => [filesUi.block(t)]);
  $('#d-instr').replaceChildren(...instructionBlocks(t));
  const act = $('#d-actions');
  act.replaceChildren();
  const busy = t.status === 'queued' || t.status === 'running';
  const isObj = t.kind === 'objective';
  const kids = isObj ? children(t.id) : [];

  const runLabel = isObj ? (kids.length ? 'Replanificar' : 'Planificar') : (['failed', 'review', 'done'].includes(t.status) ? 'Reintentar' : 'Ejecutar');
  const run = el('button', { className: kids.length && isObj ? '' : 'primary', textContent: runLabel, disabled: busy });
  run.onclick = guard(async () => {
    if (isObj && kids.length && !(await confirmDialog('Replanificar', 'Se generará un plan nuevo y se mantendrán los pasos anteriores. ¿Continuar?'))) return;
    await withConfirm(`/api/tasks/${t.id}/run`, 'Esta misión puede editar archivos de tu proyecto o actuar sobre un servidor (lo fuerte te lo preguntará antes). ¿Permitirlo?');
  });
  const stop = el('button', { textContent: 'Cancelar', disabled: !busy });
  stop.onclick = guard(() => post(`/api/tasks/${t.id}/cancel`));
  act.append(run, stop);
  if (t.mode === 'infra' && String(t.project ?? '').startsWith('srv:')) {
    const all = el('button', { className: t.allow_all ? 'danger' : '', textContent: t.allow_all ? '🔒 Volver a preguntar' : '🔓 Permitir todo', title: t.allow_all ? 'Ahora el agente ejecuta sin preguntar: púlsalo para que vuelva a pedirte permiso' : 'El agente deja de preguntarte en esta misión (se apaga al terminar)' });
    all.onclick = guard(async () => {
      if (!t.allow_all && !(await confirmDialog('Permitir todo en esta misión', 'El agente podrá ejecutar CUALQUIER comando en el servidor sin preguntarte, incluso borrar o reiniciar. Todo queda en el historial. Se apaga solo al terminar la misión. ¿Seguro?'))) return;
      await post(`/api/tasks/${t.id}/allow-all`, { enabled: !t.allow_all });
    });
    act.append(all);
  }

  if (isObj && kids.length) {
    const pending = kids.some((k) => ['backlog', 'failed'].includes(k.status));
    const launch = el('button', { className: 'primary', textContent: 'Lanzar plan', disabled: !pending });
    launch.onclick = guard(async () => {
      const r = await withConfirm(`/api/tasks/${t.id}/launch`, 'El plan incluye pasos que pueden editar archivos o entrar a un servidor (lo fuerte te lo preguntará antes). ¿Lanzarlo?');
      if (r?.errors?.length) toast(r.errors.join(' · '));
    });
    act.append(launch);
  }
  if (t.status === 'review' && !isObj) {
    const ok = el('button', { textContent: 'Aprobar ✓' });
    ok.onclick = guard(() => api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) }));
    act.append(ok);
  }
  if (t.workdir) {
    const open = el('button', { textContent: '📂 Abrir carpeta', title: t.workdir });
    open.onclick = guard(async () => { await post(`/api/tasks/${t.id}/open-folder`); toast('Abriendo la carpeta en el Explorador', false); });
    act.append(open);
  }
  const exportMd = async () => taskToMarkdown(t, await api(`/api/tasks/${t.id}/events`));
  const mdBtn = el('button', { textContent: '⭳ .md', title: 'Descargar esta misión en Markdown' });
  mdBtn.onclick = guard(async () => download(`mision-${t.id}-${slug(t.title)}.md`, await exportMd()));
  const pdfBtn = el('button', { textContent: '⭳ PDF', title: 'Abrir versión imprimible (Guardar como PDF)' });
  pdfBtn.onclick = guard(async () => printPdf(await exportMd(), `Misión #${t.id} ${t.title}`));
  act.append(mdBtn, pdfBtn);
  if (!isObj) {
    const fork = el('button', { textContent: '⧉ Duplicar chat', disabled: busy, title: 'Crea una copia con toda la conversación para seguir por otro lado; este se queda como está' });
    fork.onclick = guard(async () => {
      const copy = await post(`/api/tasks/${t.id}/fork`);
      await refreshState();
      await openDrawer(copy.id, state.openFrom);
      toast(`Ahora estás en la copia #${copy.id}. La #${t.id} sigue igual.`, false);
    });
    act.append(fork);
  }
  const routine = t.schedule_id ? state.schedules.find((s) => s.id === t.schedule_id) : null; // la lanzó una rutina que sigue existiendo
  if (routine) {
    const conv = el('button', { textContent: '🎯 Convertir en misión', title: `La rutina «${routine.name}» deja de repetirse y queda como misión en el Hangar` });
    conv.onclick = guard(() => routineToMission(routine));
    act.append(conv);
  } else if (!isObj && !t.parent_id && !t.review_of && !t.consult_of) {
    const conv = el('button', { textContent: '⏱ Convertir en rutina', disabled: busy, title: 'Que se repita sola: eliges cuándo' });
    conv.onclick = () => taskToRoutine(t.id);
    act.append(conv);
  }
  const del = el('button', { className: 'danger', textContent: 'Eliminar' });
  del.onclick = guard(async () => {
    const days = state.trash?.days ?? 30;
    if (!await confirmDialog('Eliminar misión', `${isObj && kids.length ? 'Irá a la papelera junto con sus pasos.' : 'Irá a la papelera con todo su chat.'} Podrás restaurarla durante ${days} días.`)) return;
    await api(`/api/tasks/${t.id}`, { method: 'DELETE' });
    state.open = null; state.openFrom = null; $('#drawer').hidden = true; // se cierra el panel de la derecha: esa misión ya no existe en el tablero
    render();
    toast('Misión enviada a la papelera', false);
  });
  act.append(del);

  optionsPanel(t);

  // responder al agente (también cuando pregunta): el formulario solo se rehace si cambia la misión o su estado, para no perder el foco al escribir
  const reply = $('#d-reply');
  const canReply = FINISHED.has(t.status) && t.kind !== 'objective';
  const replySig = canReply ? JSON.stringify([t.id, t.status, t.reply_text]) : '';
  if (reply.dataset.sig !== replySig) {
    reply.dataset.sig = replySig;
    reply.replaceChildren(...(canReply ? [el('h3', { textContent: t.status === 'review' ? 'Responder / dar otra indicación' : 'Continuar la conversación' }), replyForm(t)] : []));
  }

  const talk = state.messages.filter((m) => m.task_id === t.id || m.child_id === t.id);
  renderIfChanged($('#d-comms'), talk.map((m) => [m.id, m.child_id]), () => (talk.length ? [el('h3', { textContent: `Conversación entre agentes (${talk.length})` }), ...talk.map((m) => el('div', { className: `talk ${m.kind}` }, el('strong', { textContent: `${m.from_agent} → ${m.to_agent}` }), el('span', { textContent: ` ${m.text.length > 260 ? m.text.slice(0, 260) + '…' : m.text}` })))] : []));

  renderAtts(t);
  const chg = $('#d-changes');
  const chgSig = JSON.stringify([t.id, t.status, t.change_state, t.branch]);
  if (chg.dataset.sig !== chgSig) { chg.dataset.sig = chgSig; const b = changesBlock(t); chg.replaceChildren(...(b ? [b] : [])); }
  const steps = $('#d-steps');
  steps.replaceChildren();
  const reviews = [...state.tasks.values()].filter((k) => k.review_of === t.id).sort((a, b) => a.id - b.id);
  if (reviews.length) {
    steps.append(el('h3', { textContent: 'Revisiones automáticas' }));
    for (const k of reviews) {
      const row = el('button', { className: `step ${k.status}`, textContent: `#${k.id} [${STATUS_ES[k.status] ?? k.status}] ${k.agent}` });
      row.onclick = () => openDrawer(k.id);
      steps.append(row);
    }
  }
  if (t.review_of) {
    const back = el('button', { className: 'step', textContent: `↩ Revisa la misión #${t.review_of}${state.tasks.get(t.review_of) ? ' — ' + state.tasks.get(t.review_of).title : ''}` });
    back.onclick = () => state.tasks.has(t.review_of) && openDrawer(t.review_of);
    steps.append(back);
  }
  if (kids.length) {
    steps.append(el('h3', { textContent: 'Plan' }));
    for (const k of kids) {
      const row = el('button', { className: `step ${k.status}`, textContent: `#${k.id} [${k.status}] ${k.agent} — ${k.title}` });
      row.onclick = () => openDrawer(k.id);
      steps.append(row);
    }
  }
}

/**
 * Opciones de una misión ya enviada: agente, dónde, qué puede hacer, motor, modelo y revisión. Las instrucciones iniciales no
 * (las correcciones van en el chat). Valen desde la próxima ejecución o respuesta. Reutiliza las listas del formulario de misión.
 */
function optionsPanel(t) {
  const box = $('#d-opts');
  const isObj = t.kind === 'objective';
  box.hidden = isObj;
  if (isObj) return;
  const busy = t.status === 'queued' || t.status === 'running';
  $('#d-opts-sum').textContent = `${t.agent} · ${MODE_ES[t.recipe || t.mode] ?? t.mode} · ${t.engine}${t.model ? ':' + t.model : ''}`;
  const sig = JSON.stringify([t.id, busy, t.agent, t.project, t.engine, t.model, t.mode, t.recipe, t.chain, t.change_state, state.agents.length, state.providers.length]);
  const body = $('#d-opts-body');
  if (body.dataset.sig === sig) return; // no rehacer mientras eliges (las actualizaciones en vivo no te quitan la selección)
  body.dataset.sig = sig;
  const nf = $('#new-form');
  const clone = (sel, name, value) => { const s = sel.cloneNode(true); s.name = name; s.removeAttribute('id'); for (const o of s.options) o.disabled = false; s.value = value; return s; };
  const f = el('form', { className: 'opts-form' });
  const agent = el('select', { name: 'agent' }, ...(state.agents.some((a) => a.name === t.agent) ? state.agents : state.allAgents).map((a) => el('option', { value: a.name, textContent: a.name, title: a.description ?? '' })));
  agent.value = t.agent;
  const project = clone(nf.project, 'project', t.project ?? '');
  for (const o of project.options) if (o.dataset.one) o.value = o.dataset.one;
  project.value = t.project ?? '';
  if (t.project?.startsWith('srv:') && project.value !== t.project) { // varios servidores: su opción es la del primero
    const one = [...project.options].find((o) => o.value === t.project.split('+')[0]);
    if (one) { one.dataset.one = one.value; one.value = t.project; one.selected = true; }
  }
  const mode = clone(nf.mode, 'mode', t.recipe || t.mode);
  const engine = clone(nf.engine, 'engine', t.engine ?? 'auto');
  if (engine.value !== (t.engine ?? 'auto')) { // su motor está apagado ahora: se muestra igual para no cambiarlo sin querer
    engine.append(el('option', { value: t.engine, textContent: `${t.engine} (apagado ahora)` }));
    engine.value = t.engine;
  }
  const modelSlot = el('span');
  const modelField = () => {
    const pick = PICK_ENGINES.includes(engine.value) ? engine.value : null;
    const prov = state.providers.find((p) => p.name === engine.value);
    const cur = engine.value === t.engine ? (t.model ?? '') : '';
    const m = pick ? el('select', { name: 'model' }, ...modelOptions(pick, cur)) : el('input', { name: 'model', value: cur, placeholder: prov ? `por defecto: ${prov.model}` : 'lo elige el router', disabled: !prov });
    if (pick) m.value = [...m.options].some((o) => o.value === cur) ? cur : '';
    modelSlot.replaceChildren(el('label', {}, 'Modelo ', m));
  };
  modelField();
  const names = new Set(state.allAgents.map((a) => a.name));
  const reviewers = el('div', { className: 'chks' }, ...REVIEWERS.filter(([n]) => names.has(n)).map(([n, why]) => el('label', { className: 'chk', title: why }, el('input', { type: 'checkbox', name: 'review', value: n, checked: t.chain.includes(n) }), el('span', { textContent: n }))));
  const syncLimits = () => { // en un servidor solo modos de servidor; un revisor no puede ser el mismo agente
    const srv = String(project.value).startsWith('srv:');
    for (const o of mode.options) o.disabled = srv && ['edit', 'full'].includes(o.dataset.level ?? o.value);
    if (srv && (mode.selectedOptions[0]?.dataset.level ?? mode.value) !== 'infra') mode.value = 'infra';
    for (const c of reviewers.querySelectorAll('input')) { c.disabled = c.value === agent.value; if (c.disabled) c.checked = false; }
  };
  let drawExtras = () => {};
  project.onchange = () => { drawExtras(); syncLimits(); }; agent.onchange = syncLimits;
  engine.onchange = modelField;
  syncLimits();
  const save = el('button', { type: 'submit', className: 'primary', textContent: 'Guardar opciones', disabled: busy });
  const err = el('p', { className: 'form-error' });
  f.append(
    el('div', { className: 'grid2' }, el('label', {}, 'Agente ', agent), el('label', {}, '¿Dónde? ', project)),
    el('label', {}, '¿Qué puede hacer? ', mode),
    el('div', { className: 'grid2' }, el('label', {}, 'Motor ', engine), modelSlot),
    ...(reviewers.children.length ? [el('div', { className: 'muted', textContent: 'Revisión automática al terminar:' }), reviewers] : []),
    el('p', { className: 'muted', textContent: busy ? 'La misión está en curso: espera a que termine (o cancélala) para cambiar sus opciones.' : 'Las instrucciones iniciales no cambian; las opciones valen desde la próxima ejecución o respuesta en el chat.' }),
    err, save);
  drawExtras = serverExtras(project);
  drawExtras();
  f.onsubmit = guard(async (e) => {
    e.preventDefault();
    err.textContent = '';
    const fd = new FormData(f);
    const next = { agent: fd.get('agent'), project: fd.get('project') || null, mode: fd.get('mode'), engine: fd.get('engine'), model: fd.get('model') || null, review: fd.getAll('review') };
    const was = { agent: t.agent, project: t.project ?? null, mode: t.recipe || t.mode, engine: t.engine, model: t.model ?? null, review: t.chain };
    const diff = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])));
    if (!Object.keys(diff).length) { toast('No cambiaste nada', false); return; }
    try { await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify(diff) }); toast('Opciones guardadas: valen desde la próxima ejecución o respuesta', false); } catch (x) { err.textContent = x.message; }
  });
  body.replaceChildren(f);
}

// ---------- cambios de una misión que edita (rama git aislada) ----------
const FILE_STATUS = { A: 'nuevo', M: 'editado', D: 'borrado' };

function renderChanges(view, c) {
  if (!c.files.length) { view.replaceChildren(el('div', { className: 'muted', textContent: 'Sin cambios en archivos.' })); return; }
  const add = c.files.reduce((n, f) => n + f.additions, 0); const del = c.files.reduce((n, f) => n + f.deletions, 0);
  const list = el('div', { className: 'chg-files' }, ...c.files.map((f) => el('div', {},
    el('span', { className: `chg-st ${f.status}`, textContent: FILE_STATUS[f.status] ?? f.status }),
    el('span', { textContent: ` ${f.path} ` }),
    el('span', { className: 'muted', textContent: f.binary ? '(binario)' : `+${f.additions} −${f.deletions}` }))));
  const diff = el('pre', { className: 'diff' });
  for (const line of c.patch.split('\n')) {
    const k = line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ') ? 'meta' : line.startsWith('@@') ? 'hunk' : line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : '';
    diff.append(el('span', { className: `dl ${k}`, textContent: line + '\n' }));
  }
  view.replaceChildren(el('div', { className: 'muted', textContent: `${c.files.length} archivo(s) · +${add} −${del}` }), list, diff,
    ...(c.truncated ? [el('div', { className: 'muted', textContent: 'El diff es muy grande y se muestra recortado.' })] : []));
}

/** Bloque con el estado de los cambios de una misión y sus acciones; null si la misión no editó archivos. */
function changesBlock(t) {
  if (!t.change_state) return null;
  const box = el('div', { className: 'changes' });
  if (t.change_state !== 'pending') {
    box.append(el('div', { className: 'muted', textContent: t.change_state === 'applied' ? '✔ Los cambios de esta misión se aplicaron a tu proyecto.' : '✖ Los cambios de esta misión se descartaron.' }));
    return box;
  }
  const busy = t.status === 'queued' || t.status === 'running';
  const view = el('div', { className: 'changes-view' });
  const show = el('button', { type: 'button', textContent: 'Ver cambios', disabled: busy });
  show.onclick = guard(async () => {
    view.replaceChildren(el('div', { className: 'muted', textContent: 'Cargando…' }));
    renderChanges(view, await api(`/api/tasks/${t.id}/changes`));
  });
  const on = t.parent_id ? state.tasks.get(JSON.parse(t.step_opts || '{}').on) : null; // en un equipo, el paso sobre cuyos cambios continúa
  const carries = on?.change_state === 'pending' ? ` Continúa sobre #${on.id}: al aplicarlos entran también los cambios de los pasos anteriores.` : '';
  const apply = el('button', { type: 'button', className: 'primary', textContent: 'Aplicar a mi proyecto', disabled: busy });
  apply.onclick = guard(async () => {
    if (!(await confirmDialog('Aplicar cambios', `Se unirá la rama ${t.branch} a la rama actual de «${t.project}» (merge). Tu proyecto no debe tener cambios sin guardar.${carries} ¿Continuar?`))) return;
    await post(`/api/tasks/${t.id}/apply`, { confirm: true });
    toast('Cambios aplicados a tu proyecto', false);
  });
  const drop = el('button', { type: 'button', className: 'danger', textContent: 'Descartar cambios', disabled: busy });
  drop.onclick = guard(async () => {
    if (!(await confirmDialog('Descartar cambios', 'Se eliminarán la rama y la copia aislada. Tu proyecto no se toca, pero estos cambios se pierden.'))) return;
    await post(`/api/tasks/${t.id}/discard`, { confirm: true });
    toast('Cambios descartados', false);
  });
  box.append(
    el('h3', { textContent: 'Cambios en archivos' }),
    el('div', { className: 'muted', textContent: `Rama ${t.branch} · copia aislada: «${t.project}» no cambia hasta que los apliques.${carries}` }),
    el('div', { className: 'attn-actions' }, show, apply, drop), view);
  return box;
}

// ---------- panel de agente (clic en un avatar) ----------
const STATUS_ES = { backlog: 'pendiente', queued: 'en cola', running: 'en misión', review: 'por revisar', done: 'completada', failed: 'fallida' };
const HISTORY_MAX = 15;
const agentUi = { expanded: new Set(), drafts: new Map(), files: new Map(), servers: new Map(), sig: {} };

// ---------- adjuntos ----------
const ATT_MAX_BYTES = 8 * 1024 * 1024;
const ATT_MAX_FILES = 10;
const ATT_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.md,.csv,.json,.log,.xml,.yml,.yaml,.sql,.php,.js,.ts,.css,.html';
const fmtSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

/** Sube los archivos a una misión (uno por petición, cuerpo binario). Devuelve los mensajes de error, si hubo. */
async function uploadFiles(taskId, files) {
  const errors = [];
  for (const f of files) {
    try {
      const res = await fetch(`/api/tasks/${taskId}/attachments?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (!res.ok) errors.push(`${f.name}: ${(await res.json().catch(() => ({}))).error ?? res.status}`);
    } catch { errors.push(`${f.name}: no se pudo subir`); }
  }
  return errors;
}

/**
 * Selector de archivos (botón + pegar capturas desde el portapapeles). Trabaja sobre el arreglo `store`,
 * que el llamador conserva para poder subir lo elegido al enviar.
 */
function filePicker(store, { pasteTarget, onChange } = {}) {
  const chips = el('div', { className: 'chips' });
  const input = el('input', { type: 'file', multiple: true, accept: ATT_ACCEPT, hidden: true });
  const hint = el('div', { className: 'h-err' });
  const draw = () => {
    chips.replaceChildren(...store.map((f, i) => {
      const x = el('button', { type: 'button', textContent: '✕', title: 'Quitar', ariaLabel: `Quitar ${f.name}` });
      x.onclick = () => { store.splice(i, 1); draw(); };
      return el('span', { className: 'chip-file' }, el('span', { textContent: `${f.name} · ${fmtSize(f.size)}`, title: f.name }), x);
    }));
    onChange?.();
  };
  const add = (list) => {
    hint.textContent = '';
    for (const f of list) {
      if (f.size > ATT_MAX_BYTES) { hint.textContent = `«${f.name}» supera ${ATT_MAX_BYTES / 1024 / 1024} MB`; continue; }
      if (store.length >= ATT_MAX_FILES) { hint.textContent = `Máximo ${ATT_MAX_FILES} archivos`; break; }
      store.push(f);
    }
    draw();
  };
  input.onchange = () => { add([...input.files]); input.value = ''; };
  const btn = el('button', { type: 'button', className: 'pick', textContent: '📎 Adjuntar', title: 'Archivos, o pega una captura con Ctrl+V' });
  btn.onclick = () => input.click();
  pasteTarget?.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])].map((f) => (f.name === 'image.png' ? new File([f], `captura-${Date.now() % 100000}.png`, { type: f.type }) : f));
    if (files.length) { e.preventDefault(); add(files); }
  });
  draw();
  return { node: el('div', { className: 'files-field' }, btn, input, chips, hint), clear: () => { store.length = 0; hint.textContent = ''; draw(); } };
}

const attsCache = new Map(); // id de misión -> adjuntos ya subidos
async function loadAtts(id) {
  try { attsCache.set(id, await api(`/api/tasks/${id}/attachments`)); } catch { attsCache.set(id, []); }
  if (state.open === id) renderAtts(state.tasks.get(id));
}

function renderAtts(t) {
  const box = $('#d-atts');
  if (!t) { box.replaceChildren(); box.dataset.sig = ''; return; }
  const list = attsCache.get(t.id) ?? [];
  const sig = JSON.stringify([t.id, list.map((a) => a.id)]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const rows = list.map((a) => {
    const del = el('button', { type: 'button', className: 'danger', textContent: '✕', title: 'Quitar adjunto', ariaLabel: `Quitar ${a.name}` });
    del.onclick = guard(async () => { await api(`/api/attachments/${a.id}`, { method: 'DELETE' }); await loadAtts(t.id); });
    const img = a.mime.startsWith('image/') ? [el('img', { src: `/api/attachments/${a.id}`, alt: '', loading: 'lazy' })] : [];
    return el('div', { className: 'att' }, ...img, el('a', { href: `/api/attachments/${a.id}`, target: '_blank', rel: 'noopener', textContent: a.name }), el('span', { className: 'muted', textContent: fmtSize(a.size) }), del);
  });
  const input = el('input', { type: 'file', multiple: true, accept: ATT_ACCEPT, hidden: true });
  const add = el('button', { type: 'button', textContent: '📎 Adjuntar archivo' });
  add.onclick = () => input.click();
  input.onchange = guard(async () => {
    const files = [...input.files].filter((f) => f.size <= ATT_MAX_BYTES);
    input.value = '';
    const errs = await uploadFiles(t.id, files);
    if (errs.length) toast(errs.join(' · '));
    await loadAtts(t.id);
  });
  box.replaceChildren(el('h3', { textContent: `Adjuntos (${list.length})` }), ...(rows.length ? [el('div', { className: 'atts' }, ...rows)] : []), add, input);
}

const agentTasks = (name) => [...state.tasks.values()].filter((t) => t.agent === name && t.kind !== 'objective').sort((a, b) => b.id - a.id);
const taskSecs = (t) => (t.started_at && t.finished_at ? (parseTs(t.finished_at) - parseTs(t.started_at)) / 1000 : null);

/** Quién habla en el registro: el agente y el modelo que usó (o el motor si aún no se sabe). */
const speaker = (t) => (t ? `${t.agent}${t.used_model || t.model ? ` · ${t.used_model || t.model}` : t.engine ? ` · ${t.engine}` : ''}` : 'agente');

/** Pone un mensaje tuyo anterior en el campo de respuesta más cercano para reutilizarlo. */
function reuseMessage(from, text) {
  const ta = from.closest('#drawer, .h-body, #agent-panel')?.querySelector('.reply textarea');
  if (!ta) { toast('Esta misión aún no admite respuestas: espera a que termine', false); return; }
  ta.value = text;
  ta.dispatchEvent(new Event('input')); // guarda el borrador
  ta.focus();
}

/** «29/12/2026, 09:15» en tu hora. Sin `ts` es una línea que acaba de llegar en vivo: ahora. */
const fmtStamp = (ts) => (ts ? parseTs(ts) : new Date()).toLocaleString('es', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Pone fecha y hora a una línea: junto al nombre de quien habla, o delante. */
function stampLine(line, ts) {
  const time = el('time', { textContent: fmtStamp(ts) });
  const who = line.querySelector('.who');
  if (who) who.append(' · ', time);
  else (line.querySelector('summary') ?? line).prepend(time);
}

/** Una línea del registro. Lo que escribiste tú y lo que dice el agente van rotulados para distinguirlos; `t` = la misión. */
function appendLine(box, ev, t = null) {
  // solo baja al final si ya estabas al final: si subiste a leer, no te mueve
  const stick = ev.kind === 'user' || box.scrollTop + box.clientHeight >= box.scrollHeight - 24; // lo que tú escribes sí lleva al final
  if (ev.kind === 'answer') return; // copia interna de la respuesta anterior; ya se ve como resultado
  if (ev.kind === 'user') {
    const line = el('div', { className: 'user', title: 'Clic para reutilizar este mensaje', tabIndex: 0 }, el('b', { className: 'who', textContent: 'TÚ' }), span(ev.text));
    line.onclick = () => reuseMessage(line, ev.text);
    line.onkeydown = (e) => { if (e.key === 'Enter') reuseMessage(line, ev.text); };
    box.append(line);
  } else if (ev.kind === 'private') { // salida que el agente pidió mostrarte solo a ti (contraseñas, datos sensibles)
    const pre = el('pre', { className: 'priv-body', textContent: ev.text, hidden: true });
    const btn = el('button', { type: 'button', className: 'mini-link', textContent: 'Mostrar' });
    btn.onclick = () => { pre.hidden = !pre.hidden; btn.textContent = pre.hidden ? 'Mostrar' : 'Ocultar'; };
    const copy = el('button', { type: 'button', className: 'mini-link', textContent: 'Copiar' });
    copy.onclick = () => navigator.clipboard?.writeText(ev.text).then(() => toast('Copiado', false), () => toast('No se pudo copiar'));
    box.append(el('div', { className: 'private' }, el('b', { className: 'who', textContent: '🔒 SOLO PARA TI' }), el('span', { className: 'muted', textContent: ' el agente no ve esto ' }), btn, ' · ', copy, pre));
  } else if (ev.kind === 'text') {
    box.append(el('div', { className: 'text' }, el('b', { className: 'who', textContent: speaker(t) }), renderResult(el('div'), ev.text)));
  } else if (ev.kind === 'tool') {
    const { title, detail } = toolSummary(ev.text);
    box.append(detail
      ? el('details', { className: 'tool' }, el('summary', { textContent: `⚙ ${title}` }), el('pre', { textContent: detail }))
      : el('div', { className: 'tool', textContent: `⚙ ${title}` }));
  } else {
    box.append(el('div', { className: ev.kind, textContent: ev.kind === 'consult' ? `🤝 ${ev.text}` : ev.text }));
  }
  stampLine(box.lastElementChild, ev.ts);
  if (stick) box.scrollTop = box.scrollHeight;
}

function openAgent(name) {
  state.open = null; $('#drawer').hidden = true;
  state.agentOpen = name; state.agentLive = null; agentUi.sig = {}; agentUi.expanded.clear();
  $('#a-log').replaceChildren();
  renderAgent();
}

function closeAgent() { state.agentOpen = null; state.agentLive = null; $('#agent-panel').hidden = true; }

async function fillHistoryBody(body, t) {
  body.replaceChildren(el('div', { className: 'muted', textContent: 'Cargando…' }));
  let events = [];
  try { events = await api(`/api/tasks/${t.id}/events`); } catch (e) { body.replaceChildren(el('div', { className: 'h-err', textContent: e.message })); return; }
  const parts = [];
  if (t.error) parts.push(el('div', { className: 'h-err', textContent: `Error: ${t.error}` }));
  parts.push(el('h3', { textContent: t.result && t.finished_at ? `Resultado · ${fmtStamp(t.finished_at)}` : 'Resultado' }), renderResult(el('div', { className: 'h-result' }), t.result, 'Sin resultado.'), filesUi.block(t));
  if (events.length) {
    const log = el('div', { className: 'h-log' });
    for (const ev of events.slice(-40)) appendLine(log, ev, t);
    parts.push(el('h3', { textContent: events.length > 40 ? `Registro (últimas 40 de ${events.length} líneas)` : 'Registro' }), log);
  }
  const full = el('button', { type: 'button', textContent: 'Abrir misión completa' });
  full.onclick = () => openDrawer(t.id);
  parts.push(full);
  const chg = changesBlock(t);
  if (chg) parts.push(chg);
  if (FINISHED.has(t.status)) parts.push(replyForm(t));
  body.replaceChildren(...parts);
}

function historyItem(t) {
  const secs = taskSecs(t);
  const d = el('details', { className: `h-item ${t.status}` });
  d.append(el('summary', {},
    el('span', { textContent: `#${t.id} ${t.title}` }),
    el('span', { className: 'muted', textContent: [STATUS_ES[t.status] ?? t.status, t.engine, secs != null && fmtDur(secs)].filter(Boolean).join(' · ') }),
  ));
  const body = el('div', { className: 'h-body' });
  d.append(body);
  d.addEventListener('toggle', () => {
    if (d.open) { agentUi.expanded.add(t.id); fillHistoryBody(body, state.tasks.get(t.id) ?? t); } else agentUi.expanded.delete(t.id);
  });
  if (agentUi.expanded.has(t.id)) d.open = true;
  return d;
}

const FINISHED = new Set(['review', 'done', 'failed']);

/** Tus mensajes anteriores (de todas las misiones), el más reciente primero. Se pide una vez y se completa al enviar. */
const sentHistory = { list: null, loading: null };
function loadSentHistory() {
  sentHistory.loading ??= api('/api/replies/history').then((l) => { sentHistory.list = l; return l; }).catch(() => { sentHistory.loading = null; return sentHistory.list ?? []; });
  return sentHistory.loading;
}
function rememberSent(text) {
  if (sentHistory.list) sentHistory.list = [text, ...sentHistory.list.filter((x) => x !== text)];
}

/**
 * ↑/↓ en el campo de respuesta recorren lo que escribiste antes, como en una terminal.
 * Solo actúan con el cursor en la primera línea (↑) o en la última (↓), para no estorbar al editar un texto largo.
 */
function attachHistoryKeys(ta) {
  let pos = -1; // -1 = lo que estás escribiendo ahora
  let typing = '';
  ta.addEventListener('input', () => { pos = -1; });
  ta.addEventListener('keydown', async (e) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const up = e.key === 'ArrowUp';
    if (up ? ta.value.slice(0, ta.selectionStart).includes('\n') : ta.value.slice(ta.selectionEnd).includes('\n')) return;
    if (!up && pos === -1) return;
    e.preventDefault();
    const list = sentHistory.list ?? await loadSentHistory();
    if (!list.length) return;
    if (pos === -1) typing = ta.value;
    pos = up ? Math.min(pos + 1, list.length - 1) : pos - 1;
    ta.value = pos === -1 ? typing : list[pos];
    agentUi.drafts.set(Number(ta.dataset.task), ta.value);
    const end = up ? 0 : ta.value.length; // como en la terminal: ↑ deja el cursor arriba para seguir subiendo
    ta.setSelectionRange(end, end);
  });
}

/**
 * En un chat sobre servidores: desplegable para sumar o quitar servidores a mitad de la conversación. La elección se guarda
 * al enviar el mensaje. null si el chat no es de servidores o no hay otro que sumar.
 */
function chatServers(t) {
  const servers = state.servers ?? [];
  if (!t.project?.startsWith('srv:') || servers.length < 2) return null;
  const current = t.project.slice(4).split('+');
  const chosen = () => agentUi.servers.get(t.id) ?? current;
  const title = el('summary');
  const label = () => { title.textContent = `🖥 Servidores de este chat: ${chosen().join(', ')}`; };
  const checks = servers.map((s) => {
    const c = el('input', { type: 'checkbox', checked: chosen().includes(s.name) });
    c.onchange = () => {
      const next = c.checked ? [...chosen(), s.name] : chosen().filter((n) => n !== s.name);
      if (!next.length) { c.checked = true; toast('El chat necesita al menos un servidor'); return; }
      agentUi.servers.set(t.id, next);
      label();
    };
    return el('label', { className: 'chk' }, c, el('span', { textContent: `${s.name} · ${ENV_ES[s.env] ?? s.env}` }));
  });
  label();
  const node = el('details', { className: 'chat-srv' }, title, el('div', { className: 'chks' }, ...checks));
  /** Guarda la elección en la misión antes de que el agente siga. */
  const save = async () => {
    const next = chosen();
    if (next.join('+') !== current.join('+')) await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ project: `srv:${next.join('+')}` }) });
    agentUi.servers.delete(t.id);
  };
  return { node, save };
}

/** Campo para responder al agente: la misión continúa con la conversación como contexto. El borrador sobrevive a los refrescos. */
function replyForm(t) {
  const form = el('form', { className: 'reply' });
  const recovered = !agentUi.drafts.has(t.id) && !!t.reply_text; // mensaje cancelado: vuelve al campo para corregirlo
  const ta = el('textarea', { rows: 3, maxLength: 4000, placeholder: 'Responde al agente o dale otra indicación… (Enter envía · Shift+Enter nueva línea · ↑ tus mensajes anteriores)', value: agentUi.drafts.get(t.id) ?? t.reply_text ?? '' });
  ta.setAttribute('aria-label', `Responder a #${t.id}`);
  ta.dataset.task = t.id;
  ta.oninput = () => agentUi.drafts.set(t.id, ta.value);
  attachHistoryKeys(ta);
  // Enter envía (como un chat); Shift+Enter hace salto de línea. No envía a mitad de una composición (acentos/IME) ni dos veces seguidas.
  ta.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!send.disabled) form.requestSubmit();
  };
  if (!agentUi.files.has(t.id)) agentUi.files.set(t.id, []);
  const picker = filePicker(agentUi.files.get(t.id), { pasteTarget: ta });
  const send = el('button', { type: 'submit', className: 'primary', textContent: 'Enviar y continuar' });
  const err = el('div', { className: 'h-err' });
  const srv = chatServers(t);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    send.disabled = true; err.textContent = '';
    try {
      const files = agentUi.files.get(t.id);
      if (files.length) { // los adjuntos suben antes de enviar: el agente los ve en esta misma respuesta
        const errs = await uploadFiles(t.id, files);
        if (errs.length) { err.textContent = `No se envió: ${errs.join(' · ')}`; return; }
        picker.clear(); attsCache.delete(t.id);
      }
      await srv?.save();
      const r = await withConfirm(`/api/tasks/${t.id}/reply`, 'Esta misión puede editar archivos de tu proyecto o actuar sobre un servidor (lo fuerte te lo preguntará antes). ¿Permitirlo?', { text });
      if (r) {
        const vaulted = r.vaulted ?? [];
        // el historial (↑) guarda el mensaje ya sin el valor del secreto
        const clean = vaulted.reduce((s, n) => s.replace(new RegExp(`^([ \\t]*(?:export[ \\t]+)?${n}[ \\t]*=).*$`, 'gm'), `$1{{secreto:${n}}}`), text);
        rememberSent(clean); agentUi.drafts.delete(t.id); ta.value = '';
        toast(vaulted.length ? `🔑 Guardé ${vaulted.join(', ')} en tus secretos: el agente solo ve el nombre y lo usa sin verlo` : 'Respuesta enviada: el agente sigue trabajando', false);
        if (vaulted.length) refreshVault();
        // En el Tablero, al contestar una misión «Por revisar» el panel se cierra para seguir con la siguiente
        if (t.status === 'review' && state.openFrom === 'board' && state.open === t.id && form.closest('#drawer')) {
          state.open = null; state.openFrom = null; $('#drawer').hidden = true;
        }
      }
    } catch (x) { err.textContent = x.message; } finally { send.disabled = false; }
  };
  if (recovered) form.prepend(el('div', { className: 'reply-note', textContent: 'Cancelaste este mensaje: edítalo y reenvíalo.' }));
  form.append(...(srv ? [srv.node] : []), ta, picker.node, el('div', { className: 'reply-row' }, send), err);
  return form;
}

function lastSection(t) {
  const secs = taskSecs(t);
  return [
    el('h3', { textContent: 'Última respuesta' }),
    el('div', { className: `h-item ${t.status} h-last` },
      el('div', { className: 'h-head' },
        el('span', { textContent: `#${t.id} ${t.title}` }),
        el('span', { className: 'muted', textContent: [STATUS_ES[t.status] ?? t.status, t.engine, secs != null && fmtDur(secs)].filter(Boolean).join(' · ') })),
      el('div', { className: 'h-body' },
        ...(t.error ? [el('div', { className: 'h-err', textContent: `Error: ${t.error}` })] : []),
        renderResult(el('div', { className: 'h-result' }), t.result, 'Sin resultado.'),
        filesUi.block(t),
        ...(changesBlock(t) ? [changesBlock(t)] : []),
        replyForm(t))),
  ];
}

const agentStats = (name) => summarize(agentMetrics([...state.tasks.values()]).find((r) => r.agent === name), { fmtDur });

async function renderAgent() {
  const name = state.agentOpen;
  if (!name) return;
  $('#agent-panel').hidden = false;
  const view = () => {
    const mine = agentTasks(name);
    const current = mine.find((t) => t.status === 'running') ?? mine.find((t) => t.status === 'queued');
    return { mine, current, last: mine.find((t) => t !== current && FINISHED.has(t.status)) };
  };
  let { mine, current, last } = view();

  // registro en vivo de la misión actual
  if ((current?.id ?? null) !== state.agentLive) {
    state.agentLive = current?.id ?? null;
    const box = $('#a-log');
    box.replaceChildren();
    if (current) {
      const id = current.id;
      const events = await api(`/api/tasks/${id}/events`).catch(() => []);
      if (state.agentLive === id && state.agentOpen === name) for (const ev of events) appendLine(box, ev, state.tasks.get(id));
    }
    if (state.agentOpen !== name) return;
    ({ mine, current, last } = view()); // mientras esperábamos pudo llegar otro cambio: no pintar con datos viejos
  }

  // cada sección se reconstruye solo si cambió, para no perder lo que el usuario está escribiendo
  const sigs = {
    head: JSON.stringify([name, state.space, appliedSkin?.id, current?.id, current?.status, current?.updated_at, agentStats(name)]),
    last: JSON.stringify(last ? [last.id, last.status, last.updated_at, last.change_state] : null),
    hist: JSON.stringify(mine.slice(0, HISTORY_MAX + 2).map((t) => [t.id, t.status, t.updated_at])),
  };

  if (sigs.head !== agentUi.sig.head) {
    const info = state.allAgents.find((a) => a.name === name);
    const room = deptOf(name, state.space);
    const dept = deptsOf(state.space).find((d) => d.id === room);
    $('#a-portrait').replaceChildren(agentPortrait(name));
    $('#a-title').textContent = name;
    $('#a-stats').textContent = agentStats(name);
    $('#a-meta').textContent = [dept && uniformLabel(appliedSkin, dept, name), dept && deptView(dept, appliedSkin).label, info?.description].filter(Boolean).join(' · ');
    const now = $('#a-now');
    if (current) {
      const since = current.started_at ? ` · desde las ${parseTs(current.started_at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}` : '';
      const replying = !!current.reply_text; // la ejecución actual viene de un mensaje del usuario
      const x = el('button', { type: 'button', className: 'danger x-cancel', textContent: '✕', title: replying ? 'Detener y editar mi mensaje' : 'Cancelar esta misión', ariaLabel: `Cancelar misión #${current.id}` });
      x.onclick = guard(async () => {
        if (!(await confirmDialog(replying ? 'Detener respuesta' : 'Cancelar misión', replying
          ? 'Se detendrá al agente y volverás a tu mensaje para editarlo y reenviarlo. El trabajo en curso se pierde.'
          : `Se detendrá «${current.title}» y volverá al Hangar. El trabajo en curso se pierde.`))) return;
        await post(`/api/tasks/${current.id}/cancel`);
        toast(replying ? 'Respuesta detenida: edita tu mensaje y reenvíalo' : 'Misión cancelada', false);
      });
      now.replaceChildren(el('div', { className: 'now-row' },
        el('div', {},
          el('div', { textContent: `${current.status === 'running' ? '▶ En misión' : '⏳ En cola'}: #${current.id} ${current.title}` }),
          el('div', { className: 'muted', textContent: `${current.engine}${current.used_model || current.model ? ':' + (current.used_model || current.model) : ''}/${MODE_ES[current.recipe || current.mode] ?? current.mode}${current.project ? ' · 📁 ' + current.project : ''}${since}` }),
          ...(replying ? [el('div', { className: 'reply-sent', textContent: `Tu mensaje: «${current.reply_text.length > 200 ? current.reply_text.slice(0, 200) + '…' : current.reply_text}»` })] : [])),
        x));
    } else {
      now.replaceChildren(el('div', { textContent: mine.length ? 'Libre' : 'Libre · aún no tiene misiones' }));
    }
    const newBtn = el('button', { className: 'primary', type: 'button', textContent: 'Nueva misión' });
    newBtn.onclick = () => openAgentTask(name);
    $('#a-actions').replaceChildren(newBtn);
    agentUi.sig.head = sigs.head;
  }
  if (sigs.last !== agentUi.sig.last) {
    $('#a-last').replaceChildren(...(last ? lastSection(last) : []));
    agentUi.sig.last = sigs.last;
  }
  if (sigs.hist !== agentUi.sig.hist) {
    const past = mine.filter((t) => t !== current && t !== last).slice(0, HISTORY_MAX);
    $('#a-history').replaceChildren(...(past.length ? past.map(historyItem) : [el('div', { className: 'muted', textContent: 'Sin más historial.' })]));
    agentUi.sig.hist = sigs.hist;
  }
}

// ---------- formularios ----------
const provName = (p) => (p.name === 'lmstudio' ? 'LM Studio' : p.name);
/** Motores locales cuyo servidor está apagado: no se pueden elegir (la misión fallaría). */
function serversDown() {
  const down = new Set();
  if (state.modelInfo?.ollama_up === false) down.add('ollama');
  if (state.modelInfo?.lmstudio_up === false) down.add('lmstudio');
  return down;
}

function fillSelects() {
  const f = $('#new-form');
  if (f.agent.value !== 'auto' && !state.agents.some((a) => a.name === f.agent.value)) { f.agent.value = 'auto'; updateWho(true); } // el agente fijado ya no existe
  const folderGroup = (label, list) => (list.length ? [el('optgroup', { label }, ...list.map((p) => el('option', { value: p.name, textContent: p.mine ? folderLabel(p) : p.docs ? '📄 Documentos — carpeta nueva por tema' : p.extra ? `${p.name.slice(1)} (solo lectura)` : p.name })))] : []);
  const projectOptions = () => [el('option', { value: '', textContent: '(ninguna carpeta)' }),
    ...folderGroup('Proyectos en htdocs', state.projects.filter((p) => !p.docs && !p.extra && !p.mine)),
    ...folderGroup('Mis carpetas', state.projects.filter((p) => p.mine)),
    ...folderGroup('Documentos y otras carpetas', state.projects.filter((p) => p.docs || p.extra))];
  f.project.replaceChildren(...projectOptions(), ...serverOptions());
  state.drawServers?.();
  const offE = state.enginesOff ?? [];
  const engines = [['auto', 'Auto (el router decide)'], ...(offE.includes('claude') ? [] : [['claude', 'Claude Code (suscripción)']]), ...(offE.includes('ollama') ? [] : [['ollama', 'Ollama (local)']]), ...(offE.includes('codex') ? [] : [['codex', 'Codex (ChatGPT)']]), ...state.providers.map((p) => [p.name, `${provName(p)} · ${p.local ? 'en este equipo' : 'en internet'} (${p.model})`])];
  const down = serversDown();
  const keep = f.engine.value;
  const shown = engines.filter(([v]) => !down.has(v)); // los de servidor apagado no se muestran
  f.engine.replaceChildren(...shown.map(([v, t]) => el('option', { value: v, textContent: t })));
  f.engine.value = shown.some(([v]) => v === keep) ? keep : 'auto'; // si el elegido se apagó, vuelve a Auto
  $('#routine-form').project.replaceChildren(...projectOptions(), ...serverOptions());
  state.drawRoutineServers?.();
  $('#routine-form').template.replaceChildren(el('option', { value: '', textContent: '✍ Cero (la escribo yo)' }), ...state.templates.map((t) => el('option', { value: t.id, textContent: `${t.name}${t.needsProject ? ' (requiere proyecto)' : ''}` })));
  const names = new Set(state.agents.map((a) => a.name));
  const reviewers = REVIEWERS.filter(([n]) => names.has(n));
  $('#review-set').hidden = !reviewers.length;
  $('#review-opts').replaceChildren(...reviewers.map(([n, why]) => el('label', { className: 'chk', title: why }, el('input', { type: 'checkbox', name: 'review', value: n }), el('span', { textContent: n }))));
  $('#days').replaceChildren(...DAYS.map((d, i) => el('label', { className: 'chk' }, el('input', { type: 'checkbox', name: 'day', value: String(i) }), el('span', { textContent: d }))));
}

/**
 * «Quién lo hará» en el formulario de misión (sustituye al selector de agente). Por defecto el agente se elige solo:
 * mientras escribes se muestra el probable (solo palabras clave, sin gastar). Desde el panel de un agente queda fijado.
 */
const whoUi = { timer: null, seq: 0 };
function updateWho(now = false) {
  const f = $('#new-form'); const box = $('#who');
  if (!f || !box) return;
  clearTimeout(whoUi.timer);
  const fixed = f.agent.value && f.agent.value !== 'auto' ? state.agents.find((a) => a.name === f.agent.value) : null;
  if (fixed) {
    const auto = el('button', { type: 'button', className: 'mini-link', textContent: 'elegir automáticamente' });
    auto.onclick = () => { f.agent.value = 'auto'; updateWho(true); };
    box.className = 'who-box fixed';
    return box.replaceChildren(el('span', { className: 'who-ico', textContent: '👤' }), el('span', {}, 'Para ', el('b', { textContent: fixed.name }), el('span', { className: 'muted', textContent: ` — ${fixed.description}` })), auto);
  }
  const description = f.description.value.trim();
  const show = (main, sub = '', cls = '') => { box.className = `who-box ${cls}`; box.replaceChildren(el('span', { className: 'who-ico', textContent: '🤖' }), el('span', {}, ...main, sub ? el('span', { className: 'muted', textContent: ` — ${sub}` }) : '')); };
  if (!description) return show(['El agente se elige solo según lo que escribas.']);
  const run = async () => {
    const seq = ++whoUi.seq;
    let p;
    try { p = await post('/api/dispatch/preview', { description, mode: f.mode.value }); } catch { return; }
    if (seq !== whoUi.seq || f.agent.value !== 'auto') return; // llegó tarde o ya fijaste uno
    if (p.agent && p.sure) show(['Lo hará ', el('b', { textContent: p.agent })], p.description, 'sure');
    else if (p.agent) show(['Probablemente ', el('b', { textContent: p.agent }), ' · al crearla se confirma (o se crea un agente nuevo si ninguno encaja)']);
    else show(['Al crearla se elige el mejor agente', ' (o se crea uno nuevo si ninguno encaja)']);
  };
  if (now) run(); else whoUi.timer = setTimeout(run, 350);
}

/** Resumen de «Opciones avanzadas» cerrado: se ve qué hay elegido sin abrirlo. */
function syncAdvSummary() {
  const f = $('#new-form');
  const eng = f.engine.selectedOptions[0]?.textContent?.replace(/\s*\(.*$/, '') ?? 'Auto';
  const rev = [...f.querySelectorAll('input[name=review]:checked')].map((x) => x.value);
  $('#adv-sum').textContent = `· motor: ${eng}${rev.length ? ` · revisa: ${rev.join(', ')}` : ''}`;
}

function wireDialog(dialogSel, formSel, submit) {
  const d = $(dialogSel); const f = $(formSel);
  for (const b of d.querySelectorAll('[data-close]')) b.onclick = () => d.close();
  // Al cerrar no quedan valores viejos. «close» llega con retraso: si ya se volvió a abrir, no se toca lo recién elegido (se limpió al abrir).
  let used = false;
  d.addEventListener('close', () => { if (!d.open) { f.reset(); used = false; } });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const err = f.querySelector('.form-error');
    err.textContent = '';
    const all = [...f.querySelectorAll('button[type=submit], button.primary:not([type=button])')];
    const btn = e.submitter ?? all[0];
    const label = btn?.textContent;
    for (const b of all) b.disabled = true; // evita crear dos veces con un doble clic
    if (btn) btn.textContent = 'Procesando…'; // elegir agente automáticamente puede tardar unos segundos
    try { await submit(f); f.reset(); d.close(); } catch (x) { err.textContent = x.message; } finally { for (const b of all) b.disabled = false; if (btn) btn.textContent = label; }
  };
  return (setup) => { if (used) f.reset(); used = true; f.querySelector('.form-error').textContent = ''; setup?.(f); d.showModal(); };
}

let openTaskDialog, openAgentTask, openTeamDialog, openRoutineDialog, editRoutine, taskToRoutine;
const newFiles = [];

function setupForms() {
  fillSelects();
  setupBoardTools();
  const newPicker = filePicker(newFiles, { pasteTarget: $('#new-form').description });
  $('#new-files').replaceChildren(newPicker.node);
  $('#new-dialog').addEventListener('close', () => newPicker.clear());
  openTaskDialog = wireDialog('#new-dialog', '#new-form', async (f) => {
    const fd = new FormData(f);
    const { crew, autorun, ...fields } = Object.fromEntries(fd);
    const team = crew === 'team'; // un equipo: el coordinador lo divide en pasos (en la API, un «objetivo»)
    const { description, project, engine, model, model_pick, orch: way } = fields;
    delete fields.orch;
    const body = { ...(team ? { description, project, engine, model, model_pick, autorun: !!autorun, orch: way, skin: currentSkinId() } : fields), review: fd.getAll('review') };
    if (PICK_ENGINES.includes(body.engine)) body.model = body.model_pick || ''; // '' = el predeterminado del motor
    delete body.model_pick;
    const runNow = document.activeElement?.id === 'new-run' || f.dataset.run === '1';
    delete f.dataset.run;
    const task = await post(team ? '/api/objectives' : '/api/tasks', body);
    if (task.auto) toast(`${task.auto.created ? 'Agente nuevo creado: ' : 'Agente elegido: '}${task.agent} — ${task.auto.reason.length > 110 ? task.auto.reason.slice(0, 110) + '…' : task.auto.reason}`, false);
    const errs = await uploadFiles(task.id, newFiles);
    if (errs.length) toast(`La misión se creó, pero fallaron adjuntos: ${errs.join(' · ')}`);
    if (runNow) {
      try {
        const r = await withConfirm(`/api/tasks/${task.id}/run`, 'Esta misión puede editar archivos de tu proyecto o actuar sobre un servidor (lo fuerte te lo preguntará antes). ¿Permitirlo?');
        toast(r ? (team ? 'Preparando el plan del equipo' : 'Misión lanzada') : 'Misión creada en el Hangar (no se lanzó)', false);
      } catch (x) { toast(`La misión se creó pero no pudo lanzarse: ${x.message}`); }
    }
    if (team) { openDrawer(task.id); loadOrch(); } // ahí aparece el plan; la oficina muestra a quien lidera
  });
  $('#new-run').addEventListener('click', () => { $('#new-form').dataset.run = '1'; });
  $('#new-save').addEventListener('click', () => { delete $('#new-form').dataset.run; });
  setupServers();
  setupApprovals();
  setupDrawerSize();
  setupFold('d-log', 'oficina.hidelog', 'no-log');
  setupFold('d-result', 'oficina.hideresult', 'no-result');
  openRoutineDialog = wireDialog('#routine-dialog', '#routine-form', async (f) => {
    const { spec, error } = whenSpec(f);
    if (error) throw new Error(error);
    const editing = Number(f.dataset.edit) || null;
    const from = Number(f.dataset.from) || null; // misión que se convierte en rutina
    const body = f.template.value ? { template: f.template.value } : { description: f.description.value };
    const changes = editing || from ? { name: f.elements.rname.value, agent: f.elements.agent.value, description: f.description.value, project: f.project.value, spec } : null;
    if (from) {
      const s = await post(`/api/tasks/${from}/to-routine`, changes);
      if (state.open === from) { state.open = null; state.openFrom = null; $('#drawer').hidden = true; }
      await refreshState();
      showView('routines');
      toast(`Ahora es una rutina: ${describeSpec(s.spec)}. ${s.trashed ? 'La misión original está en la papelera.' : 'La misión original sigue en el Tablero con su resultado.'}`, false);
      return;
    }
    const s = editing ? await api(`/api/schedules/${editing}`, { method: 'PATCH', body: JSON.stringify(changes) }) : await post('/api/schedules', { ...body, project: f.project.value, spec });
    toast(`${editing ? 'Rutina guardada' : `Rutina creada para ${s.agent}`}: ${describeSpec(s.spec)}`, false);
    await refreshState();
  });
  const taskForm = $('#new-form');
  const syncHint = () => {
    applyServerMode(taskForm);
    $('#mode-hint').hidden = modeLevel(taskForm.mode) !== 'edit';
    $('#full-hint').hidden = modeLevel(taskForm.mode) !== 'full';
    const desc = taskForm.mode.selectedOptions[0]?.dataset.desc ?? ''; // qué entrega el modo elegido
    $('#mode-desc').textContent = desc ? `→ ${desc}` : '';
    $('#mode-desc').hidden = !desc;
    infraHint($('#infra-hint'), taskForm);
    const srv = taskForm.project.value.startsWith('srv:');
    $('#team-srv').hidden = !srv;
    taskForm.autorun.disabled = srv; // con un servidor, el plan de un equipo siempre lo lanzas tú
    const prov = state.providers.find((p) => p.name === taskForm.engine.value);
    const pick = PICK_ENGINES.includes(taskForm.engine.value) ? taskForm.engine.value : null;
    $('#model-row').hidden = !prov && !pick;
    taskForm.model.hidden = !prov || !!pick;
    taskForm.model_pick.hidden = !pick;
    taskForm.model.placeholder = prov ? `por defecto: ${prov.model}` : '';
    if (pick) { const keep = taskForm.model_pick.value; taskForm.model_pick.replaceChildren(...modelOptions(pick, '')); taskForm.model_pick.value = [...taskForm.model_pick.options].some((o) => o.value === keep) ? keep : ''; }
    const hint = $('#engine-hint');
    const bad = taskForm.engine.value === 'codex' && !taskForm.model_pick.value ? state.modelInfo?.codex_bad : null;
    hint.hidden = !prov && !bad;
    if (bad) { hint.textContent = `⚠ Codex usaría «${bad}», que tu cuenta ya no ofrece: la misión fallaría. Elige otro en «Modelo», aquí arriba.`; $('#new-adv').open = true; }
    if (prov) hint.textContent = prov.local
      ? `🖥 ${provName(prov)} corre en tu equipo: el texto de la misión no sale de aquí. No ve archivos del proyecto y no puede editarlos.`
      : `☁ El texto de la misión (título, descripción y resultados de pasos previos) se enviará a ${prov.name}. No ve archivos del proyecto y no puede editarlos.`;
  };
  state.syncHint = syncHint;
  // Un agente o un equipo: mismo formulario, cada opción muestra solo lo suyo (el resto se conserva por si vuelves).
  const syncCrew = () => {
    taskForm.dataset.crew = taskForm.crew.value;
    state.drawServers?.();
    suggestEngine(); syncHint(); syncAdvSummary();
  };
  for (const r of taskForm.crew) r.onchange = syncCrew;
  // Imagen y video van con Claude Code (pide bien las piezas a la oficina); si eliges tú otro motor, se respeta.
  const suggestEngine = () => {
    const want = taskForm.crew.value === 'team' ? null : taskForm.mode.selectedOptions[0]?.dataset.engine; // en equipo, el modo no cuenta
    if (want && taskForm.engine.value === 'auto' && [...taskForm.engine.options].some((o) => o.value === want)) { taskForm.engine.value = want; taskForm.dataset.engineAuto = want; }
    else if (!want && taskForm.dataset.engineAuto) { if (taskForm.engine.value === taskForm.dataset.engineAuto) taskForm.engine.value = 'auto'; delete taskForm.dataset.engineAuto; }
  };
  taskForm.mode.onchange = () => { suggestEngine(); syncHint(); syncAdvSummary(); updateWho(); };
  const drawServers = serverExtras(taskForm.project);
  state.drawServers = drawServers;
  taskForm.project.onchange = () => { drawServers(); syncHint(); };
  taskForm.model_pick.onchange = syncHint;
  taskForm.engine.onchange = () => { delete taskForm.dataset.engineAuto; syncHint(); syncAdvSummary(); };
  taskForm.addEventListener('change', (e) => { if (e.target.name === 'review') syncAdvSummary(); });
  taskForm.description.addEventListener('input', () => updateWho());
  taskForm.addEventListener('reset', () => setTimeout(() => { if ($('#new-dialog').open) return; delete taskForm.dataset.engineAuto; syncHint(); syncCrew(); taskForm.agent.value = 'auto'; updateWho(true); syncAdvSummary(); $('#new-adv').open = false; fillOrch(orch.data?.mode); }));
  const rf = $('#routine-form');
  const drawRoutineServers = serverExtras(rf.project);
  state.drawRoutineServers = drawRoutineServers;
  rf.project.onchange = () => drawRoutineServers();
  const syncWhen = () => {
    const freq = rf.freq.value;
    const show = { time: freq !== 'interval', interval: freq === 'interval', days: freq === 'days' };
    for (const n of rf.querySelectorAll('[data-when]')) n.hidden = !show[n.dataset.when];
    const { spec, error } = whenSpec(rf);
    rf.querySelector('.form-error').textContent = '';
    $('#when-text').textContent = error ?? `⏱ Se ejecutará ${describeSpec(spec)}, solo en lectura y con la oficina abierta.`;
  };
  // Una fila por horario: se agregan, cambian o quitan a gusto
  const timeValues = () => [...$('#times').querySelectorAll('input')].map((x) => x.value);
  const drawTimes = (times) => {
    $('#times').replaceChildren(...times.map((value, i) => {
      const input = el('input', { type: 'time', value, ariaLabel: `Horario ${i + 1}` });
      const del = el('button', { type: 'button', textContent: '✕', title: 'Quitar este horario', ariaLabel: `Quitar el horario ${i + 1}`, hidden: times.length < 2 });
      del.onclick = () => { drawTimes(timeValues().filter((_, j) => j !== i)); syncWhen(); };
      return el('div', { className: 'time-row' }, input, del);
    }));
    $('#add-time').hidden = times.length >= 12;
  };
  $('#add-time').onclick = () => {
    const times = timeValues();
    const [h, m] = (times.at(-1) || '08:00').split(':').map(Number); // propone cuatro horas después del último
    drawTimes([...times, `${String((h + 4) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`]);
    syncWhen();
  };
  const fillWhen = (spec) => {
    const w = fieldsOf(spec);
    for (const k of ['freq', 'every', 'unit']) rf[k].value = w[k];
    drawTimes(w.times);
    for (const c of rf.querySelectorAll('input[name=day]')) c.checked = w.days.includes(Number(c.value));
    syncWhen();
  };
  /** Una misión vista como rutina, para rellenar el formulario al convertirla (sin horario: lo eliges tú). */
  const asRoutine = (t) => (t ? { name: t.title, description: t.description?.trim() || t.title, project: t.project, agent: t.agent } : null);
  const syncTpl = () => { // la plantilla pone su texto y propone su horario, que puedes cambiar
    const from = state.tasks.get(Number(rf.dataset.from));
    const s = asRoutine(from) ?? state.schedules.find((x) => x.id === Number(rf.dataset.edit));
    const lost = from ? [attsCache.get(from.id)?.length && 'los adjuntos', from.chain?.length && 'la revisión automática'].filter(Boolean) : [];
    $('#convert-note').hidden = !from;
    $('#convert-note').textContent = from ? `Elige cuándo se repite. Al correr sola, solo leerá: no cambiará nada.${lost.length ? ` No pasan a la rutina: ${lost.join(' ni ')}.` : ''}` : '';
    const t = s ? null : state.templates.find((x) => x.id === rf.template.value);
    $('#tpl-row').hidden = !!s;
    $('#edit-row').hidden = !s;
    rf.elements.rname.required = !!s;
    $('#own-row').hidden = !!t; $('#own-row small').hidden = !!s;
    rf.description.required = !t;
    $('#routine-title').textContent = from ? `Convertir la misión #${from.id} en rutina` : s ? 'Editar rutina' : 'Nueva rutina';
    $('#routine-go').textContent = from ? 'Convertir en rutina' : s ? 'Guardar cambios' : 'Crear rutina';
    $('#tpl-desc').textContent = t ? `${t.agent} — ${t.description}` : '';
    if (t?.defaultProject && !rf.project.value) rf.project.value = t.defaultProject;
    drawRoutineServers();
    fillWhen((s ?? t)?.spec);
  };
  const fillRoutine = (s) => { // lo que ya tiene la rutina, para cambiar solo lo que quieras
    rf.template.value = '';
    rf.elements.rname.value = s.name;
    rf.description.value = s.description;
    const names = [...new Set([...state.agents.map((a) => a.name), s.agent])];
    rf.elements.agent.replaceChildren(...names.map((n) => el('option', { value: n, textContent: n })));
    rf.elements.agent.value = s.agent;
    const value = s.project ?? '';
    const first = value.split('+')[0];
    let opt = [...rf.project.options].find((o) => (o.dataset.one ?? o.value) === (value.startsWith('srv:') ? first : value));
    if (!opt) { opt = el('option', { value, textContent: value }); rf.project.append(opt); } // una carpeta que ya no está en la lista se conserva
    if (value.startsWith('srv:')) { opt.dataset.one = first; opt.value = value; }
    opt.selected = true;
  };
  editRoutine = (id) => openRoutineDialog(() => {
    rf.dataset.edit = id;
    const s = state.schedules.find((x) => x.id === id);
    if (s) fillRoutine(s);
    syncTpl();
  });
  taskToRoutine = (id) => openRoutineDialog(() => {
    rf.dataset.from = id;
    fillRoutine(asRoutine(state.tasks.get(id)));
    syncTpl();
  });
  rf.template.onchange = syncTpl;
  $('#when').addEventListener('input', syncWhen);
  rf.addEventListener('reset', () => { delete rf.dataset.edit; delete rf.dataset.from; }); // al cerrar (o reabrir) deja de editarse esa rutina
  // clic en el fondo cierra el modal (no el de confirmación, que exige elegir)
  for (const d of document.querySelectorAll('dialog:not(#confirm-dialog):not(#approval-dialog)')) {
    d.addEventListener('mousedown', (e) => { if (e.target === d) d.close(); });
  }
  $('#meet-btn').onclick = () => window.open('/reunion.html', '_blank');
  const openNew = (crew, { agent = 'auto', way = orch.data?.mode } = {}) => { refreshModels(); openTaskDialog((f) => { f.crew.value = crew; fillOrch(way); syncCrew(); syncHint(f); f.agent.value = agent; updateWho(true); syncAdvSummary(); }); }; // al abrir se comprueba qué servidores siguen encendidos
  $('#new-btn').onclick = () => openNew('solo');
  openAgentTask = (agent) => openNew('solo', { agent });
  openTeamDialog = (way) => openNew('team', { way });
  // pantalla completa de toda la oficina; el estado se sincroniza también si se sale con Esc
  const fsBtn = $('#fs-btn');
  if (!document.fullscreenEnabled) fsBtn.hidden = true;
  fsBtn.onclick = () => {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    p.catch(() => toast('El navegador no permitió la pantalla completa', true));
  };
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    fsBtn.setAttribute('aria-pressed', String(on));
    fsBtn.setAttribute('aria-label', on ? 'Salir de pantalla completa' : 'Pantalla completa');
    fsBtn.title = on ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa (F11 o Esc para salir)';
  });
  for (const b of ['#new-routine', '#routine-btn']) $(b).onclick = () => openRoutineDialog(syncTpl); // en Rutinas y en la cabecera
  setupSystem();
  $('#d-close').onclick = () => { state.open = null; $('#drawer').hidden = true; };
  $('#a-close').onclick = closeAgent;
  for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => showView(b.dataset.view);
  $('#collab-toggle').onclick = guard(async () => {
    state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ collab: state.settings.collab > 0 ? 0 : 1 }) });
    toast(state.settings.collab > 0 ? 'Colaboración entre agentes activada' : 'Colaboración apagada: los agentes ya no se piden ayuda', false);
    renderComms();
  });
  for (const b of document.querySelectorAll('#audit-filter button')) b.onclick = () => { state.auditFilter = b.dataset.f; renderAudit(); };
  $('#goto-engines').onclick = () => setSysTab('motores');
  $('#goto-routines').onclick = () => document.querySelector('[data-view="routines"]').click();
  $('#trash-empty').onclick = guard(async () => {
    const n = state.trash?.items.length ?? 0;
    if (!n || !await confirmDialog('Vaciar papelera', `Se borrarán para siempre ${n} misión${n === 1 ? '' : 'es'} con su chat. Esto no se puede deshacer.`)) return;
    await api('/api/trash', { method: 'DELETE' });
    await refreshTrash();
  });
  refreshTrash();
  for (const id of ['#settings-form', '#secrets-form']) $(id).oninput = (e) => { e.currentTarget.dataset.dirty = '1'; };
  for (const id of ['#settings-form', '#secrets-form']) $(id).onsubmit = guard(async (e) => {
    e.preventDefault();
    const f = e.target;
    state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify(Object.fromEntries(new FormData(f))) });
    delete f.dataset.dirty;
    toast('Ajustes guardados', false);
  });
}

// ---------- papelera: misiones borradas que se pueden restaurar ----------
const utc = (s) => (s && !/[zZ]|[+-]dd:?dd$/.test(s) ? `${s.replace(' ', 'T')}Z` : s); // SQLite guarda UTC sin zona
async function refreshTrash() {
  try { state.trash = await api('/api/trash'); } catch { return; }
  paintTrashBadge();
  if (state.view === 'trash') renderTrash();
}
function paintTrashBadge() {
  const n = state.trash?.items.length ?? 0;
  const b = $('#trash-badge'); b.hidden = !n; b.textContent = String(n);
}
function renderTrash() {
  const box = $('#trash-list');
  const { items = [], days = 30 } = state.trash ?? {};
  $('#trash-empty').hidden = !items.length;
  $('#trash-hint').textContent = `Las misiones que eliminas quedan aquí ${days} días con todo su chat, adjuntos y cambios sin aplicar. Restáuralas para retomarlas donde las dejaste; pasado ese tiempo se borran solas.`;
  box.replaceChildren();
  if (!items.length) { box.append(el('p', { className: 'hint', textContent: 'La papelera está vacía.' })); return; }
  for (const t of items) {
    const left = Math.max(0, Math.ceil(days - (Date.now() - new Date(utc(t.deleted_at)).getTime()) / 86400000));
    const extra = [t.kind === 'objective' ? `en equipo · ${t.steps} paso${t.steps === 1 ? '' : 's'}` : null, t.replies ? `${t.replies} mensaje${t.replies === 1 ? '' : 's'} tuyo${t.replies === 1 ? '' : 's'}` : null].filter(Boolean);
    const info = el('div', {},
      el('strong', { textContent: `#${t.id} ${t.title}` }),
      el('div', { className: 'hint', textContent: [t.agent, t.project || 'sin proyecto', STATUS_ES[t.status] ?? t.status, ...extra, `borrada ${ago(utc(t.deleted_at))}`, `se borra del todo en ${left} día${left === 1 ? '' : 's'}`].join(' · ') }));
    const restore = el('button', { className: 'primary', textContent: '♻ Restaurar' });
    restore.onclick = guard(async () => {
      await post(`/api/tasks/${t.id}/restore`);
      await refreshState();
      toast(`#${t.id} restaurada`, false);
      await refreshTrash();
      openDrawer(t.id); // directo a su chat, para retomarla
    });
    const purge = el('button', { className: 'danger', textContent: 'Borrar del todo' });
    purge.onclick = guard(async () => {
      if (!await confirmDialog('Borrar del todo', `«${t.title}» y su chat se borrarán para siempre. Esto no se puede deshacer.`)) return;
      await api(`/api/tasks/${t.id}`, { method: 'DELETE' });
      await refreshTrash();
    });
    box.append(el('div', { className: 'row' }, info, el('div', { className: 'btns' }, restore, purge)));
  }
}

// ---------- rutinas ----------
/** Lo elegido en «¿Cuándo?»: { spec } o { error }. */
const whenSpec = (f) => specOf({ freq: f.freq.value, times: [...f.querySelectorAll('#times input')].map((x) => x.value), every: f.every.value, unit: f.unit.value, days: [...f.querySelectorAll('input[name=day]:checked')].map((x) => Number(x.value)) });

/** Rutina → misión del Hangar: deja de repetirse y la lanzas cuando quieras. */
async function routineToMission(s) {
  if (!await confirmDialog('Convertir en misión', `«${s.name}» dejará de ejecutarse sola (${describeSpec(s.spec)}) y quedará en el Hangar para lanzarla cuando quieras. Sus ejecuciones anteriores se conservan.`)) return;
  const t = await post(`/api/schedules/${s.id}/to-mission`);
  await refreshState();
  showView('board');
  await openDrawer(t.id, 'board');
  toast(`Ahora es la misión #${t.id}`, false);
}

function renderRoutines() {
  const box = $('#routines');
  box.replaceChildren();
  const schedules = state.schedules.filter((s) => !(noServers() && s.project?.startsWith('srv:')));
  if (!schedules.length) { box.append(el('p', { className: 'hint', textContent: 'Aún no hay rutinas. Escribe la tuya o crea una desde una plantilla.' })); return; }
  for (const s of schedules) {
    const row = el('div', { className: 'row' });
    const info = el('div', {}, el('strong', { textContent: s.name }), el('div', { className: 'hint', textContent: `${s.agent} · ${s.project?.startsWith('srv:') ? `🖥 ${s.project.slice(4).split('+').join(', ')}` : s.project || 'sin proyecto'} · ${describeSpec(s.spec)} · ${s.next_run ? `próxima: ${new Date(s.next_run).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'en pausa'}` }));
    const toggle = el('button', { textContent: s.enabled ? 'Pausar' : 'Activar' });
    toggle.onclick = guard(async () => { await api(`/api/schedules/${s.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !s.enabled }) }); await refreshState(); });
    const now = el('button', { textContent: 'Ejecutar ahora' });
    now.onclick = guard(async () => { await post(`/api/schedules/${s.id}/run`); toast('Rutina lanzada', false); });
    const del = el('button', { className: 'danger', textContent: 'Borrar' });
    del.onclick = guard(async () => { if (await confirmDialog('Borrar rutina', s.name)) { await api(`/api/schedules/${s.id}`, { method: 'DELETE' }); await refreshState(); } });
    const when = el('button', { textContent: '✏ Editar', title: 'Cambiar qué hace, dónde y cuándo' });
    when.onclick = () => editRoutine(s.id);
    const conv = el('button', { textContent: '🎯 Convertir en misión', title: 'Deja de repetirse y queda en el Hangar' });
    conv.onclick = guard(() => routineToMission(s));
    row.append(info, el('div', { className: 'btns' }, when, toggle, now, conv, del));
    if (!s.enabled) row.classList.add('off');
    box.append(row);
  }
}

// ---------- costos ----------
function table(container, headers, rows) {
  container.replaceChildren();
  if (!rows.length) { container.append(el('p', { className: 'hint', textContent: 'Sin datos todavía.' })); return; }
  const t = el('table', {}, el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', { textContent: h })))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', { textContent: String(c) }))))));
  container.append(t);
}

const FINISHED_ST = new Set(['review', 'done', 'failed']);
const ENG_NAMES = { claude: 'Claude Code', ollama: 'Ollama', codex: 'Codex', lmstudio: 'LM Studio' };
const engBadge = (e) => el('em', { className: `eng eng-${ENG_NAMES[e] ? e : 'api'}`, textContent: ENG_NAMES[e] ?? e ?? '—' });
const barCell = (rate) => el('td', { className: rate == null ? '' : rate < 0.5 ? 'bad' : rate >= 0.9 ? 'good' : '' },
  el('div', { className: 'ubar' }, el('i', { style: `width:${(rate ?? 0) * 100}%` })), span(rate == null ? '—' : ` ${Math.round(rate * 100)} %`));

function renderMetrics() {
  const all = [...state.tasks.values()].filter((t) => t.kind !== 'objective' && t.finished_at && FINISHED_ST.has(t.status));
  const secsOf = (t) => (t.started_at ? (parseTs(t.finished_at) - parseTs(t.started_at)) / 1000 : null);
  const avg = (xs) => { const v = xs.filter((x) => Number.isFinite(x) && x >= 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const okN = all.filter((t) => t.status !== 'failed').length;
  const rows = agentMetrics([...state.tasks.values()]);
  const todayK = dayKey(new Date());
  const todayN = all.filter((t) => dayKey(parseTs(t.finished_at)) === todayK).length;

  // motor y modelo
  const byEng = new Map();
  for (const t of all) {
    const k = `${t.engine ?? '—'}|${t.used_model ?? ''}`;
    const g = byEng.get(k) ?? { engine: t.engine, model: t.used_model, n: 0, ok: 0, secs: [] };
    g.n++; if (t.status !== 'failed') g.ok++; g.secs.push(secsOf(t));
    byEng.set(k, g);
  }
  const engRows = [...byEng.values()].sort((a, b) => b.n - a.n);
  const topEng = engRows[0];

  const kpi = (label, value, cls = '') => el('div', { className: `kpi ${cls}` }, el('b', { textContent: value }), span(label));
  $('#costs-kpi').replaceChildren(
    kpi('misiones terminadas', String(all.length)),
    kpi('hoy', String(todayN), todayN ? 'hot' : ''),
    kpi('éxito', all.length ? `${Math.round((okN / all.length) * 100)}%` : '—'),
    kpi('tiempo medio', fmtDur(avg(all.map(secsOf)))),
    kpi('agente más activo', rows[0]?.agent ?? '—'),
    kpi('motor más usado', topEng ? (ENG_NAMES[topEng.engine] ?? topEng.engine) : '—'));

  const none = (txt) => el('p', { className: 'hint', textContent: txt });
  const agentsBox = $('#costs-agents');
  agentsBox.replaceChildren(rows.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ...['Agente', 'Misiones', 'Éxito', 'Fallidas', 'Tiempo medio'].map((h) => el('th', { textContent: h })))),
      el('tbody', {}, ...rows.map((r) => el('tr', {}, el('td', { textContent: r.agent }), el('td', { textContent: String(r.tasks) }), barCell(r.rate), el('td', { textContent: String(r.failed) }), el('td', { textContent: fmtDur(r.avgSecs) })))))
    : none('Aún no hay misiones terminadas.'));
  $('#costs-engines').replaceChildren(engRows.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ...['Motor', 'Modelo', 'Misiones', 'Éxito', 'Tiempo medio'].map((h) => el('th', { textContent: h })))),
      el('tbody', {}, ...engRows.map((g) => el('tr', {}, el('td', {}, engBadge(g.engine)), el('td', { className: 'snip', title: g.model ?? '', textContent: g.model ?? '(sin registrar)' }), el('td', { textContent: String(g.n) }), barCell(g.n ? g.ok / g.n : null), el('td', { textContent: fmtDur(avg(g.secs)) })))))
    : none('Aún no hay misiones terminadas.'));

  // últimos 14 días: barras apiladas (correctas en verde, fallidas en rojo)
  const days = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push({ key: dayKey(d), d, ok: 0, bad: 0 }); }
  const idx = new Map(days.map((x) => [x.key, x]));
  for (const t of all) { const x = idx.get(dayKey(parseTs(t.finished_at))); if (x) { if (t.status === 'failed') x.bad++; else x.ok++; } }
  const maxD = Math.max(1, ...days.map((x) => x.ok + x.bad));
  $('#costs-days').replaceChildren(el('div', { className: 'days' }, ...days.map((x) => el('div', { className: `day${x.key === todayK ? ' today' : ''}`, title: `${x.d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}: ${x.ok + x.bad} misión(es)${x.bad ? ` (${x.bad} fallidas)` : ''}` },
    el('div', { className: 'col' }, el('i', { className: 'bad', style: `height:${(x.bad / maxD) * 100}%` }), el('i', { className: 'ok', style: `height:${(x.ok / maxD) * 100}%` })),
    el('span', { className: 'n', textContent: x.ok + x.bad ? String(x.ok + x.bad) : '' }),
    el('span', { className: 'd', textContent: String(x.d.getDate()) })))));
}

// auditoría en lenguaje normal: etiqueta, categoría y detalle legible
const ENGINE_ES = { ollama: 'Ollama', lmstudio: 'LM Studio', claude: 'Claude Code', codex: 'Codex' };
function auditInfo(a) {
  const [head, ...rest] = a.action.split('.');
  const tail = rest.join('.');
  const eng = ENGINE_ES[head];
  const detail = a.detail ?? '';
  const TASK = {
    create: 'Misión creada', run: 'Misión lanzada', reply: 'Respuesta enviada', cancel: 'Misión cancelada', delete: 'Misión borrada', apply: 'Cambios aplicados', discard: 'Cambios descartados',
    rename: 'Título cambiado', move: `Movida a «${STATUS_ES[detail] ?? detail}»`, trash: 'Misión enviada a la papelera', restore: 'Misión restaurada', options: 'Opciones cambiadas',
  };
  if (head === 'task' && TASK[tail]) return { label: TASK[tail], cat: 'task', detail: tail === 'move' ? '' : detail };
  if (eng && tail === 'server.start') return { label: `${eng}: servidor encendido`, cat: 'sys', detail: detail === 'ok' ? '' : detail };
  if (eng && tail === 'server.stop') return { label: `${eng}: servidor apagado`, cat: 'sys', detail: detail === 'ok' ? '' : detail };
  if (eng && tail === 'benchmark.reset') return { label: `${eng}: medición desde cero`, cat: 'sys', detail };
  if (eng && tail === 'benchmark') return { label: `${eng}: medición de modelos`, cat: 'sys', detail };
  if (eng && tail === 'test') return { label: `${eng}: prueba`, cat: 'sys', detail };
  const OTHER = {
    'objective.create': ['Misión en equipo creada', 'task'], 'plan.created': ['Plan creado', 'task'], 'plan.launch': ['Plan lanzado', 'task'], 'review.chain': ['Revisión encadenada', 'task'], 'consult.create': ['Consulta entre agentes', 'task'],
    'schedule.create': ['Rutina creada', 'task'], 'schedule.update': ['Horario de rutina cambiado', 'task'], 'schedule.delete': ['Rutina borrada', 'task'], 'schedule.run': ['Rutina ejecutada', 'task'], 'attachment.add': ['Archivo adjuntado', 'task'], 'attachment.delete': ['Adjunto borrado', 'task'], 'agent.create': ['Agente creado', 'sys'],
    'agent.export': ['Agentes exportados', 'sys'], 'agent.import': ['Agentes importados', 'sys'], 'super.create': ['Super agente creado', 'sys'], 'super.update': ['Super agente cambiado', 'sys'], 'super.delete': ['Super agente borrado', 'sys'],
    'file.delete': ['Archivo borrado', 'task'], 'trash.empty': ['Papelera vaciada', 'task'], 'trash.auto': ['Papelera: borrado automático', 'task'],
    'office.restart': ['Oficina reiniciada', 'sys'], 'office.stop': ['Oficina detenida', 'sys'], 'spaces.update': ['Modo de la oficina cambiado', 'sys'], 'orchestration.mode': ['Forma de organizar equipos cambiada', 'sys'],
    'servers.update': ['Servidores guardados', 'sys'], 'servers.hostkey': ['Huella del servidor fijada', 'sys'], 'servers.password.set': ['Contraseña de servidor guardada', 'sys'], 'servers.password.remove': ['Contraseña de servidor quitada', 'sys'],
    'vault.set': ['Secreto guardado', 'sys'], 'vault.view': ['Secreto consultado', 'sys'], 'vault.remove': ['Secreto borrado', 'sys'],
    'infra.ask': ['Permiso pedido', 'task'], 'infra.approve': ['Permiso concedido', 'task'], 'infra.deny': ['Permiso denegado', 'task'], 'infra.exec': ['Comando en servidor', 'task'], 'infra.private': ['Salida mostrada solo a ti', 'task'], 'infra.allowall.on': ['«Permitir todo» encendido', 'task'], 'infra.allowall.off': ['«Permitir todo» apagado', 'task'],
    'queue.pause': ['Cola en pausa', 'sys'], 'queue.resume': ['Cola reanudada', 'sys'], 'queue.cancel_all': ['Se canceló todo', 'sys'],
    'settings.update': ['Ajustes guardados', 'sys'], 'engine.enabled': ['Motor encendido', 'sys'], 'engine.disabled': ['Motor apagado', 'sys'], 'engine.model': ['Modelo cambiado', 'sys'],
    'provider.enabled': ['Proveedor encendido', 'sys'], 'provider.disabled': ['Proveedor apagado', 'sys'], 'provider.key_set': ['Clave guardada', 'sys'], 'provider.key_removed': ['Clave quitada', 'sys'],
    'backup.create': ['Copia de seguridad', 'sys'], 'backup.restore': ['Copia restaurada', 'sys'], 'backup.settings': ['Ajustes de copias', 'sys'], 'video.join': ['Videos unidos', 'task'], 'media.generate': ['Imagen o video generado', 'task'], 'media.settings': ['Ajustes de imágenes y videos', 'sys'],
    'telegram.token_set': ['Bot de Telegram conectado', 'sys'], 'telegram.token_removed': ['Bot de Telegram quitado', 'sys'], 'telegram.edit_on': ['Edición desde el celular encendida', 'sys'], 'telegram.edit_off': ['Edición desde el celular apagada', 'sys'], 'telegram.paired': ['Celular vinculado', 'sys'], 'telegram.unpaired': ['Celular desvinculado', 'sys'],
  };
  const o = OTHER[a.action];
  if (o) return { label: o[0], cat: o[1], detail: a.action === 'settings.update' ? 'límites y topes' : detail };
  return { label: a.action, cat: 'sys', detail };
}

function renderAudit() {
  const f = state.auditFilter ?? 'all';
  for (const b of document.querySelectorAll('#audit-filter button')) b.setAttribute('aria-pressed', String(b.dataset.f === f));
  const rows = (state.audit ?? []).map((a) => ({ a, i: auditInfo(a) })).filter((r) => f === 'all' || r.i.cat === f);
  const shown = rows.slice(0, state.auditMore ? 150 : 25);
  const box = $('#audit');
  if (!rows.length) { box.replaceChildren(el('p', { className: 'hint', textContent: 'Sin movimientos todavía.' })); return; }
  box.replaceChildren(
    el('table', { className: 'audit-t' }, el('thead', {}, el('tr', {}, ...['Cuándo', 'Qué pasó', 'Detalle', 'Misión'].map((h) => el('th', { textContent: h })))),
      el('tbody', {}, ...shown.map(({ a, i }) => el('tr', {},
        el('td', { className: 'when', title: parseTs(a.ts).toLocaleString(), textContent: since(a.ts) }),
        el('td', {}, el('em', { className: `cat cat-${i.cat}`, textContent: i.cat === 'task' ? 'misión' : 'sistema' }), span(` ${i.label}`)),
        el('td', { className: 'snip', title: i.detail, textContent: i.detail }),
        el('td', {}, a.task_id && state.tasks.has(a.task_id) ? el('button', { className: 'mini-link', textContent: `#${a.task_id}`, onclick: () => openDrawer(a.task_id) }) : span(a.task_id ? `#${a.task_id}` : '')))))),
    ...(rows.length > shown.length ? [el('button', { className: 'eng-toggle', textContent: `Mostrar más (${rows.length - shown.length})`, onclick: () => { state.auditMore = true; renderAudit(); } })] : []));
}

async function refreshCosts() {
  state.audit = await api('/api/audit');
  fillSettings();
  renderMetrics();
  renderAudit();
}

// ---------- sistema ----------
const fmtBytes = (n) => (n == null ? '—' : n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const fmtDur = (s) => { if (s == null) return '—'; s = Math.round(s); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
const dot = (ok) => el('span', { className: ok ? 'dot-ok' : 'dot-bad' });
const kv = (rows) => el('dl', { className: 'kv' }, ...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)]));
const span = (t) => el('span', { textContent: t });

/** Rellena los formularios de ajustes, salvo el que tenga cambios sin guardar. */
function fillSettings() {
  for (const f of [$('#settings-form'), $('#secrets-form')]) if (!f.dataset.dirty) for (const [k, v] of Object.entries(state.settings)) if (f[k]) f[k].value = v;
}

/** Reconstruye un contenedor solo si sus datos cambiaron (así no se pierde lo que estás escribiendo). */
function renderIfChanged(box, data, build) {
  const sig = JSON.stringify(data);
  if (box.dataset.sig === sig) return;
  box.replaceChildren(...build());
  box.dataset.sig = sig; // solo tras construir: si build() falla, el siguiente refresco lo reintenta
}

function pushLog(entry) {
  state.logs.push(entry);
  if (state.logs.length > 400) state.logs.shift();
  if (state.view !== 'system') return;
  const level = $('#log-level').value;
  if (level === 'error' && entry.level !== 'error') return;
  if (level === 'warn' && entry.level === 'info') return;
  const box = $('#sys-log');
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  box.append(logRow(entry));
  while (box.children.length > 400) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
}
const logRow = (e) => el('div', { className: e.level }, el('span', { className: 't', textContent: new Date(e.ts).toLocaleTimeString() + ' ' }), span(e.msg));

function renderLogs() {
  const level = $('#log-level').value;
  const box = $('#sys-log');
  box.replaceChildren(...state.logs.filter((e) => !level || (level === 'error' ? e.level === 'error' : e.level !== 'info')).map(logRow));
  box.scrollTop = box.scrollHeight;
}

function renderSystem() {
  const s = state.system;
  // chips
  const setChip = (id, text, cls) => { const c = $(id); c.textContent = text; c.className = `chip ${cls}`; };
  setChip('#chip-queue', s.queue.paused ? 'cola en pausa' : `cola activa · ${s.queue.running.length} en curso`, s.queue.paused ? 'warn' : 'ok');
  setChip('#chip-claude', !s.claude.enabled ? 'Claude Code desactivado' : s.claude.ok ? `Claude Code ${s.claude.version.split(' ')[0]}` : 'Claude Code no disponible', !s.claude.enabled ? 'warn' : s.claude.ok ? 'ok' : 'bad');
  setChip('#chip-ollama', !s.ollama.enabled ? 'Ollama desactivado' : s.ollama.ok ? `Ollama · ${s.ollama.models.length} modelos` : 'Ollama sin servicio', s.ollama.enabled && s.ollama.ok ? 'ok' : 'warn');
  setChip('#chip-codex', !s.codex.enabled ? 'Codex desactivado' : s.codex.ok ? `Codex ${s.codex.version.replace(/^codex-cli\s*/, '')}` : 'Codex no disponible', s.codex.enabled && s.codex.ok ? 'ok' : 'warn');
  const lms = lmStatus();
  setChip('#chip-lmstudio', lms === 'activo' ? 'LM Studio activo' : lms === 'sin servidor' ? 'LM Studio sin servidor' : 'LM Studio desactivado', lms === 'activo' ? 'ok' : 'warn');
  const on = s.providers.filter((p) => p.enabled && p.needsKey).length; // LM Studio ya tiene su propio indicador
  setChip('#chip-apis', on ? `Internet: ${on} ${on === 1 ? 'activo' : 'activos'}` : 'Internet apagado', on ? 'ok' : 'warn');
  $('#queue-toggle').textContent = s.queue.paused ? 'Reanudar cola' : 'Pausar cola';
  $('#queue-toggle').className = s.queue.paused ? 'primary' : '';
  $('#cancel-all').disabled = !(s.queue.running.length || s.queue.waiting.length); // nada que cancelar

  // entorno
  const pathRow = (ok, path, note) => el('span', { className: 'pathrow', title: path }, el('span', { className: 'pr-top' }, dot(ok), el('span', { className: 'path', textContent: path })), ...(note ? [el('em', { className: 'muted', textContent: note })] : []));
  const nTasks = Object.values(s.db.tasks).reduce((a, v) => a + v, 0);
  $('#sys-health').replaceChildren(kv([
    ['Servidor', span(`en línea hace ${fmtDur(s.server.uptime_s)}`)],
    ['Base de datos', span(`${fmtBytes(s.db.size_bytes)} · ${nTasks ? Object.entries(s.db.tasks).map(([k, v]) => `${v} ${k}`).join(', ') : 'sin tareas guardadas'}`)],
    ['Proyectos', pathRow(s.paths.htdocs.exists, s.paths.htdocs.path, `${s.paths.htdocs.projects} proyectos`)],
    ...(s.paths.docs ? [['Documentos', pathRow(s.paths.docs.exists, s.paths.docs.path, 'una carpeta por tema')]] : []),
    ...s.paths.extra.map((e) => [e.name.replace(/^@/, ''), pathRow(e.exists, e.path, 'solo lectura')]),
  ]));

  // motores: una línea por motor, con su estado; al hacer clic se abre «Motores y modelos»
  const lmState = lmStatus();
  const lmP = s.providers.find((p) => p.name === 'lmstudio');
  const netOn = s.providers.filter((p) => p.needsKey && p.enabled).length;
  const loaded = s.ollama.ok && s.ollama.loaded?.length ? ` · cargado: ${s.ollama.loaded.map((m) => m.name).join(', ')}` : '';
  const motor = (name, state, text, detail, startEngine = null) => {
    const b = el('div', { className: 'motor', role: 'button', tabIndex: 0, title: 'Abrir Motores y modelos' },
      el('span', { className: `dot-${state === 'ok' ? 'ok' : state === 'off' ? 'off' : 'bad'}` }), el('strong', { textContent: name }),
      el('span', { className: `pill ${state}`, textContent: text }), el('span', { className: 'muted', textContent: detail }));
    if (startEngine) {
      const go = serverButton(startEngine); const run = go.onclick;
      go.textContent = 'Encender'; go.className = 'mini-primary'; go.onclick = (e) => { e.stopPropagation(); return run(e); };
      b.append(go);
    }
    b.onclick = () => setSysTab('motores');
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSysTab('motores'); } };
    return b;
  };
  const eng = (name, info, okText, detail, startEngine = null) => (!info.enabled ? motor(name, 'off', 'apagado', '') : info.ok ? motor(name, 'ok', okText, detail) : motor(name, 'bad', 'sin servicio', startEngine ? '' : 'revisa la instalación', startEngine));
  $('#sys-motors').replaceChildren(
    eng('Claude Code', s.claude, 'activo', s.claude.ok ? s.claude.version.split(' ')[0] : ''),
    eng('Codex', s.codex, 'activo', s.codex.ok ? s.codex.version.replace(/^codex-cli\s*/, '') : ''),
    eng('Ollama', s.ollama, 'activo', s.ollama.ok ? `${s.ollama.models.length} modelos${loaded}` : '', 'ollama'),
    !lmP || !lmP.enabled ? motor('LM Studio', 'off', 'apagado', '') : lmState === 'activo' ? motor('LM Studio', 'ok', 'activo', 'servidor local') : motor('LM Studio', 'bad', 'sin servidor', '', 'lmstudio'),
    netOn ? motor('Internet', 'ok', `${netOn} activos`, s.providers.filter((p) => p.needsKey && p.enabled).map((p) => p.name).join(', ')) : motor('Internet', 'off', 'ninguno', ''));

  // cifras del día
  const a0 = s.activity;
  const qq = s.queue;
  const kpi = (label, value, cls = '') => el('div', { className: `kpi ${cls}` }, el('b', { textContent: value }), span(label));
  const ramLow = s.memory && s.memory.free_gb < 3;
  $('#sys-kpi').replaceChildren(
    kpi('en curso', String(qq.running.length), qq.running.length ? 'hot' : ''),
    kpi('en espera', String(qq.waiting.length), qq.waiting.length ? 'warn' : ''),
    kpi('terminadas hoy', String(a0.total)),
    kpi('éxito', a0.successRate == null ? '—' : `${Math.round(a0.successRate * 100)}%`),
    kpi('duración media', fmtDur(a0.avgSeconds)),
    ...(s.memory ? [kpi(`RAM libre de ${s.memory.total_gb} GB`, `${s.memory.free_gb} GB`, ramLow ? 'warn' : '')] : []));

  // cola
  const q = s.queue;
  const isApi = (e) => !['claude', 'ollama', 'codex', 'lmstudio'].includes(e);
  const ENG_LABEL = { claude: 'Claude Code', ollama: 'Ollama', codex: 'Codex', lmstudio: 'LM Studio' };
  const engLabel = (e) => ENG_LABEL[e] ?? e;
  const gauge = (name, used, lim, nWait, offNow) => el('div', { className: `gauge${offNow ? ' off' : ''}` },
    el('div', { className: 'g-head' }, el('strong', { textContent: name }), span(offNow ? 'desactivado' : `${used}/${lim} en curso${nWait ? ` · ${nWait} en espera` : ''}`)),
    el('div', { className: 'bar' }, el('i', { className: used >= lim ? 'full' : '', style: `width:${offNow ? 0 : Math.min(100, (used / lim) * 100)}%` })));
  const apiUsed = Object.entries(q.active).filter(([k]) => isApi(k)).reduce((a, [, v]) => a + v, 0);
  const waitOf = (f) => q.waiting.filter((w) => f(w.engine)).length;
  const qoff = q.off ?? [];
  const rows = el('div', { className: 'gauges' },
    gauge('Claude Code', q.active.claude ?? 0, q.limit.claude, waitOf((e) => e === 'claude'), qoff.includes('claude')),
    gauge('Ollama', q.active.ollama ?? 0, q.limit.ollama, waitOf((e) => e === 'ollama'), qoff.includes('ollama')),
    gauge('Codex', q.active.codex ?? 0, q.limit.codex ?? 1, waitOf((e) => e === 'codex'), qoff.includes('codex')),
    gauge('LM Studio', q.active.lmstudio ?? 0, q.limit.lmstudio ?? 1, waitOf((e) => e === 'lmstudio'), lmStatus() === 'apagado'),
    gauge('Internet', apiUsed, q.limit.api, waitOf(isApi), false));
  const list = el('div', { className: 'mini-list' });
  const engTag = (e) => el('em', { className: `eng eng-${isApi(e) ? 'api' : e}`, textContent: engLabel(e) });
  for (const t of q.running) { const b = el('button', { className: 'mini' }, el('span', {}, engTag(t.engine), span(` #${t.id} ${t.title}`)), el('span', { className: 'muted', textContent: `${t.agent} · ${fmtDur(Math.max(0, (Date.now() - parseTs(t.started_at)) / 1000))}` })); b.onclick = () => openDrawer(t.id); list.append(b); }
  for (const w of q.waiting) { const b = el('button', { className: 'mini' }, el('span', {}, engTag(w.engine), span(` ⏳ #${w.id} ${w.title}`)), el('span', { className: 'muted', textContent: w.reason })); b.onclick = () => openDrawer(w.id); list.append(b); }
  if (!list.children.length) list.append(el('p', { className: 'hint', textContent: 'Nada en curso.' }));
  $('#sys-queue').replaceChildren(rows, list);

  // hoy por motor
  const a = s.activity;
  const maxN = Math.max(1, ...a.byEngine.map((e) => e.ok + e.failed));
  const byEngine = a.byEngine.length
    ? el('div', { className: 'by-engine' }, ...a.byEngine.map((e) => el('div', { className: 'be-row' },
      el('strong', { textContent: engLabel(e.engine) }),
      el('div', { className: 'be-bar' }, el('i', { className: 'ok', style: `width:${(e.ok / maxN) * 100}%` }), el('i', { className: 'bad', style: `width:${(e.failed / maxN) * 100}%` })),
      el('span', { className: 'muted', textContent: `${e.ok} ok${e.failed ? ` · ${e.failed} fallos` : ''}` }))))
    : el('p', { className: 'hint', textContent: 'Aún no hay tareas terminadas hoy.' });
  const fails = el('div', { className: 'mini-list' }, ...(s.failures.length ? [el('h3', { textContent: 'Fallos recientes' })] : []),
    ...s.failures.map((f) => { const b = el('button', { className: 'mini err' }, span(`#${f.id} ${f.title}`), el('span', { className: 'muted', textContent: (f.error || '').slice(0, 60) })); b.onclick = () => openDrawer(f.id); return b; }));
  $('#sys-activity').replaceChildren(byEngine, fails);

  // últimas misiones: las 6 más recientes, con su estado
  const recent = [...state.tasks.values()].sort((x, y) => y.id - x.id).slice(0, 6);
  $('#sys-recent').replaceChildren(...(recent.length ? recent.map((t) => {
    const b = el('button', { className: `mini rec ${t.status}` },
      el('span', {}, engTag(t.engine ?? 'claude'), span(` #${t.id} ${t.title}`)),
      el('span', { className: 'muted', textContent: [STATUS_ES[t.status] ?? t.status, since(t.finished_at ?? t.updated_at)].filter(Boolean).join(' · ') }));
    b.onclick = () => openDrawer(t.id);
    return b;
  }) : [el('p', { className: 'hint', textContent: 'Aún no hay misiones. Crea una con «+ Nueva misión».' })]));

  // rutinas
  const nextOnes = s.schedules.filter((r) => !(noServers() && state.schedules.find((x) => x.id === r.id)?.project?.startsWith('srv:')));
  $('#sys-schedules').replaceChildren(...(nextOnes.length ? nextOnes : [null]).map((r) => r
    ? el('div', { className: 'mini' }, span(`${r.enabled ? '' : '⏸ '}${r.name}`), el('span', { className: 'muted', textContent: r.next_run ? `próxima ${new Date(r.next_run).toLocaleString()}` : 'pausada' }))
    : el('p', { className: 'hint', textContent: 'Sin rutinas programadas.' })));

  // motores y modelos (solo se reconstruye si cambian los datos, para no perder lo que escribes)
  state.benches ??= {};
  // se vuelve a pedir cada 15 s (no solo la primera vez) para reflejar mediciones hechas en otra pestaña o tras reiniciar
  state.benchAt ??= {};
  for (const e of ['ollama', 'lmstudio']) if (!state.benches[e]?.running && (!state.benches[e] || Date.now() - (state.benchAt[e] ?? 0) > 15_000)) { state.benchAt[e] = Date.now(); refreshBench(e); }
  renderIfChanged($('#sys-engines'), { b: state.benches, m: state.modelInfo, c: [s.claude.enabled, s.claude.ok, s.claude.version], o: [s.ollama.enabled, s.ollama.ok, s.ollama.models?.length ?? 0], x: [s.codex.enabled, s.codex.ok, s.codex.version], p: s.providers, n: state.netMore }, () => enginesView(s));
  fillSettings();
}

/** Opciones de modelo de un motor: la primera es siempre el predeterminado de tu sesión. */
const PICK_ENGINES = ['claude', 'codex', 'ollama', 'lmstudio'];
/** Orden alfabético de nombres de modelo (sin distinguir mayúsculas ni acentos; «3b» antes que «12b»). */
const byName = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true });
function modelOptions(engine, current) {
  const info = state.modelInfo ?? {};
  const seen = serversDown().has(engine) ? null : info.defaults?.[engine]; // con el servidor apagado no se inventa un «predeterminado»
  const list = [...(info[engine] ?? [])];
  if (['ollama', 'lmstudio'].includes(engine)) list.sort((a, b) => byName(a.label, b.label)); // los de Claude/Codex conservan su orden (de mejor a más ligero)
  if (current && !list.some((m) => m.value === current)) {
    // elegido antes pero que ya no existe en este equipo: se avisa en vez de presentarlo como un modelo normal
    const known = !['ollama', 'lmstudio'].includes(engine) || !serversDown().has(engine) && list.length > 0;
    list.push({ value: current, label: known && ['ollama', 'lmstudio'].includes(engine) ? `⚠ ${current} · no está instalado` : current });
  }
  const none = { lmstudio: ' (el que tengas cargado)', ollama: ' (el mejor instalado)' }[engine] ?? ' (el de tu sesión)';
  return [el('option', { value: '', textContent: `Predeterminado${seen ? ` · ${engine === 'claude' ? 'hoy: ' : ''}${seen}` : none}` }), ...list.map((m) => el('option', { value: m.value, textContent: `${m.recommended ? '★ ' : ''}${m.label}${m.recommended ? ' · recomendado para el día a día' : ''}` }))];
}

/** `fresh`: sin la caché corta del servidor (lo usa «Buscar modelos»). */
async function refreshModels(fresh = false) {
  try {
    const before = JSON.stringify([...serversDown()]);
    state.modelInfo = await api(`/api/models${fresh ? '?fresh=1' : ''}`);
    if (openTaskDialog && JSON.stringify([...serversDown()]) !== before) { fillSelects(); state.syncHint?.(); }
    state.syncHint?.();
    if (state.view === 'system' && state.system) renderSystem();
    render();
  } catch { /* el servidor puede estar reiniciando */ }
}

/** Interruptor tipo «switch» (encendido/apagado) para un motor o proveedor. */
const switchBtn = (on, title, fn) => el('button', { className: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(on), title, onclick: guard(fn) }, el('i'));

/** Selector de modelo de un motor (la primera opción es siempre el predeterminado). */
function modelSelect(key, label) {
  const cur = state.modelInfo?.engine_models?.[key] ?? '';
  const sel = el('select', { className: 'model-pick', 'aria-label': `Modelo de ${label}` }, ...modelOptions(key, cur));
  sel.value = cur;
  sel.onchange = guard(async () => {
    await api(`/api/system/engines/${key}/model`, { method: 'PUT', body: JSON.stringify({ model: sel.value }) });
    toast(`${label}: ${sel.value ? 'modelo ' + sel.value : 'vuelve al predeterminado'} (aplica a las misiones nuevas)`, false);
    await refreshModels();
  });
  return sel;
}

const BENCH_LABEL = { ollama: 'Ollama', lmstudio: 'LM Studio' };
const benchTimers = {};
/** Por qué el nuevo recomendado supera al anterior, con los datos de la medición. */
function betterReason(b) {
  const now = b.results.find((r) => r.name === b.best);
  const was = b.results.find((r) => r.name === b.changed_from);
  if (!now) return '';
  if (!was) return `${b.changed_from} ya no está instalado`;
  if (!was.ok) return `${b.changed_from} falló en la última medición`;
  if (was.tps < 4 && now.tps >= was.tps) return `es más rápido (${now.tps} frente a ${was.tps} tok/s)`;
  if ((now.size ?? 0) > (was.size ?? 0)) return `es más grande, así que suele responder mejor, y va a buen ritmo (${now.tps} tok/s; ${b.changed_from}: ${was.tps} tok/s)`;
  return `${now.tps} tok/s frente a ${was.tps} tok/s de ${b.changed_from}`;
}

async function refreshBench(engine) {
  try {
    state.benches ??= {};
    const wasRunning = !!state.benches[engine]?.running;
    const b = state.benches[engine] = await api(`/api/system/${engine}/benchmark`);
    clearTimeout(benchTimers[engine]);
    if (b.running) benchTimers[engine] = setTimeout(() => refreshBench(engine), 2000);
    else if (b.best) await refreshModels(); // la recomendación cambia el «predeterminado» y la ★
    if (wasRunning && !b.running) { // acaba de terminar: decir el resultado, sobre todo si hay uno mejor
      if (b.changed_from) toast(`★ Nuevo recomendado en ${BENCH_LABEL[engine]}: ${b.best}. Es mejor que ${b.changed_from}: ${betterReason(b)}.`, false);
      else toast(`Medición de ${BENCH_LABEL[engine]} terminada. ${b.best ? `Recomendado: ★ ${b.best}` : 'Ningún modelo respondió bien: abre la tabla para ver por qué.'}`, false);
    }
    if (state.system) renderSystem();
  } catch { // servidor reiniciando: se deja lo que hay en pantalla y se reintenta (antes se quedaba congelado)
    clearTimeout(benchTimers[engine]); benchTimers[engine] = setTimeout(() => refreshBench(engine), 3000);
  }
}
const FORCE_WARNING = 'Los que no caben en la memoria libre pueden ir muy lentos, tardar varios minutos cada uno o fallar al cargar. Mientras tanto la computadora puede ir lenta.';
/** `models`: medir solo esos (botón «Reintentar» de una fila); el resto de resultados se conserva. */
async function startBench(engine, force = false, models = null, reset = false) {
  state.benches ??= {};
  try {
    state.benches[engine] = await post(`/api/system/${engine}/benchmark`, { force, ...(models ? { models } : {}), ...(reset ? { reset: true } : {}) });
  } catch (e) {
    // ninguno cabe ahora: ofrecer medirlos igualmente en vez de quedarse en el error
    if (force || !e.data?.can_force) throw e;
    if (await confirmDialog('Medir de todos modos', `${e.message} ¿Quieres medirlos igualmente? ${FORCE_WARNING}`)) return startBench(engine, true);
    return;
  }
  toast(reset ? `Midiendo de cero todos los modelos de ${BENCH_LABEL[engine]}, de uno en uno. Las mediciones anteriores se reemplazan a medida que termina cada uno.` : models ? `Midiendo de nuevo ${models.join(', ')}. Los demás resultados se conservan.` :`Midiendo ${force ? 'todos ' : ''}tus modelos de ${BENCH_LABEL[engine]}, de uno en uno. Tarda unos minutos y no hace falta que esperes aquí.`, false);
  clearTimeout(benchTimers[engine]); benchTimers[engine] = setTimeout(() => refreshBench(engine), 2000);
  renderSystem();
}
/** Enciende el servidor local de Ollama o de LM Studio (sin abrir la terminal). */
const serverButton = (engine) => el('button', { className: 'primary', textContent: 'Encender servidor', title: `Enciende ${BENCH_LABEL[engine]} en este equipo`, onclick: guard(async (e) => {
  e.target.disabled = true; e.target.textContent = 'Encendiendo…';
  try {
    await post(`/api/system/${engine}/server`);
    toast(`${BENCH_LABEL[engine]} encendido`, false);
  } finally { await refreshModels(); await refreshSystem(); }
}) });
/**
 * Un solo interruptor para Ollama y LM Studio: ENCENDIDO = activo en Sistema + servidor funcionando.
 * Encender abre el servidor; apagar lo cierra (libera la RAM) y lo desactiva. El servidor rechaza apagarlo si una misión lo usa.
 */
const serverSwitch = (engine, enabled, up, toggleUrl) => {
  const on = enabled && up;
  const name = BENCH_LABEL[engine];
  const setEnabled = (value) => api(toggleUrl, { method: 'PUT', body: JSON.stringify({ enabled: value }) });
  const btn = switchBtn(on, on ? `Apagar ${name}: cierra su servidor, libera la memoria y deja de usarse` : `Encender ${name}: abre su servidor y lo activa`, async () => {
    if (on && !(await confirmDialog(`Apagar ${name}`, `Se cerrará el servidor de ${name}, se liberará la memoria que usa y las misiones dejarán de usarlo. Puedes volver a encenderlo con este mismo interruptor.`))) return;
    btn.disabled = true;
    try {
      if (on) {
        await post(`/api/system/${engine}/server/stop`); // si hay una misión usándolo, el servidor lo rechaza y no se toca nada
        await setEnabled(false);
        toast(`${name} apagado`, false);
      } else {
        if (!enabled) await setEnabled(true);
        toast(`Encendiendo ${name}…${engine === 'ollama' ? ' puede tardar hasta un minuto' : ''}`, false);
        await post(`/api/system/${engine}/server`);
        toast(`${name} encendido`, false);
      }
    } finally { btn.disabled = false; await refreshModels(); await refreshState(); await refreshSystem(); }
  });
  return btn;
};
/** Vuelve a leer los modelos instalados (p. ej. tras un `ollama pull` o una descarga en LM Studio) y dice cuáles son nuevos. */
const scanButton = (engine) => el('button', { textContent: 'Buscar modelos', title: `Busca los modelos que tienes instalados en ${BENCH_LABEL[engine]} y actualiza la lista`, onclick: guard(async (e) => {
  const before = new Set((state.modelInfo?.[engine] ?? []).map((m) => m.value));
  e.target.disabled = true; e.target.textContent = 'Buscando…';
  try {
    await refreshModels(true); await refreshBench(engine); await refreshSystem(); // el servidor olvida las mediciones de lo que ya no está instalado
    const found = state.modelInfo?.[engine] ?? [];
    const added = found.filter((m) => !before.has(m.value)).map((m) => m.value);
    toast(!found.length ? `${BENCH_LABEL[engine]}: no hay modelos de chat instalados` : `${BENCH_LABEL[engine]}: ${found.length} modelo${found.length === 1 ? '' : 's'} encontrado${found.length === 1 ? '' : 's'}${added.length ? ` · nuevos: ${added.join(', ')}` : ''}`, false);
  } finally { e.target.disabled = false; e.target.textContent = 'Buscar modelos'; }
}) });
const benchButton = (engine) => el('button', { textContent: state.benches?.[engine]?.running ? 'Midiendo…' : 'Medir modelos', disabled: !!state.benches?.[engine]?.running, title: 'Prueba cada modelo instalado y te dice cuál rinde mejor en esta computadora', onclick: guard(async (e) => {
  e.target.disabled = true; // evita lanzar dos mediciones con un doble clic
  try { await startBench(engine); } finally { e.target.disabled = !!state.benches?.[engine]?.running; }
}) });

/** «hace 5 min», «hace 2 h», «hace 3 días». */
function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return '';
  if (s < 90) return 'hace un momento';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return `hace ${d} día${d === 1 ? '' : 's'}`;
}

/** Estado breve junto a los botones: cuántos modelos hay, cuál se recomienda y cuándo se midió. */
function benchStatus(engine, up) {
  if (!up) return el('span', { className: 'tb-status muted', textContent: 'Enciende el servidor con el interruptor de la derecha para buscar, probar o medir modelos.' });
  const n = (state.modelInfo?.[engine] ?? []).length;
  const b = state.benches?.[engine];
  const bits = [`${n} modelo${n === 1 ? '' : 's'} de chat`];
  if (b?.running) bits.push(`midiendo ${b.done ?? 0}/${b.total}…`);
  else if (b?.best) bits.push(`★ recomendado: ${b.best}`);
  else if (!b?.results?.length) bits.push('aún sin medir');
  if (!b?.running && b?.at) bits.push(`medido ${ago(b.at)}`);
  return el('span', { className: 'tb-status' }, span(bits.join(' · ')));
}

/**
 * Tabla con TODOS los modelos del motor: los medidos (con «Usar este» y «↻»), los omitidos con su motivo
 * y los instalados que aún no se midieron, cada uno con su «Medir». `canRun`: el servidor está encendido.
 */
function benchPanel(engine, canRun = true) {
  const b = state.benches?.[engine] ?? { results: [], skipped: [] };
  const installed = (state.modelInfo?.[engine] ?? []).map((m) => m.value);
  const measured = new Set(b.results.map((r) => r.name));
  const pending = [
    ...b.skipped.filter((s) => !measured.has(s.name)),
    ...installed.filter((n) => !measured.has(n) && !b.skipped.some((s) => s.name === n)).map((name) => ({ name, reason: 'sin medir todavía' })),
  ];
  if (!b.running && !b.results.length && !pending.length) return null;
  const cur = state.modelInfo?.engine_models?.[engine] ?? '';
  const busy = b.running || !canRun;
  const measureOnly = (names, needsConfirm) => guard(async (e) => {
    if (needsConfirm && !(await confirmDialog('Medir de todos modos', `${names.join(', ')}: ${FORCE_WARNING}`))) return;
    e.target.disabled = true;
    await startBench(engine, true, names);
  });
  const sizeCell = (x) => el('td', { className: 'num', textContent: x.size ? `${x.size_est ? '~' : ''}${(x.size / 1e9).toFixed(1)} GB` : '—' });
  const nameCell = (name, gone = false) => el('td', { className: 'm-name', title: gone ? `${name} (ya no está instalado; se conserva su medición)` : name }, ...(name === b.best ? [el('b', { className: 'star', textContent: '★ ' })] : []), span(name), ...(gone ? [el('em', { className: 'in-use', textContent: 'no instalado' })] : []), ...(name === cur ? [el('em', { className: 'in-use', textContent: 'en uso' })] : []));
  const now = (name) => b.running && name === b.current;

  // desinstalado: su métrica se conserva y se ve atenuada; si el motor está apagado (lista vacía) se usa la marca guardada
  const isGone = (r) => (installed.length ? !installed.includes(r.name) : !!r.gone);
  const doneRows = b.results.map((r) => el('tr', { className: [r.name === b.best && 'best', now(r.name) && 'measuring', !r.ok && 'failed', isGone(r) && 'gone'].filter(Boolean).join(' '), style: isGone(r) ? 'opacity:.55' : '' },
    nameCell(r.name, isGone(r)), sizeCell(r),
    el('td', { className: `num ${r.ok ? (r.tps >= 4 ? 'good' : 'bad') : 'bad'}`, textContent: r.ok ? `${r.approx ? '~' : ''}${r.tps} tok/s` : '—' }),
    el('td', { className: 'num', textContent: `${r.seconds} s`, title: r.at ? `Medido el ${new Date(r.at).toLocaleString()}` : '' }),
    el('td', { className: 'snip', title: now(r.name) ? '' : (r.text || r.error || '') }, now(r.name) ? el('span', { className: 'spin', textContent: '⏳ midiendo de nuevo…' }) : span(r.ok ? r.text : `✕ ${r.error}`)),
    el('td', { className: 'bench-act' },
      ...(r.ok && cur !== r.name && !isGone(r) ? [el('button', { textContent: 'Usar', title: `Que ${BENCH_LABEL[engine]} use ${r.name} en las misiones nuevas`, onclick: guard(async () => {
        await api(`/api/system/engines/${engine}/model`, { method: 'PUT', body: JSON.stringify({ model: r.name }) });
        toast(`${BENCH_LABEL[engine]} usará ${r.name} (aplica a las misiones nuevas)`, false);
        await refreshModels();
      }) })] : []),
      el('button', { textContent: r.ok ? '↻' : 'Reintentar', title: `Medir de nuevo solo ${r.name} (lo demás se conserva)`, disabled: busy || isGone(r), onclick: measureOnly([r.name], false) }))));

  const pendingRows = pending.map((s) => el('tr', { className: `pending${now(s.name) ? ' measuring' : ''}` },
    nameCell(s.name), sizeCell(s),
    el('td', { className: 'num', textContent: '—' }), el('td', { className: 'num', textContent: '—' }),
    el('td', { className: 'snip', title: s.reason }, now(s.name) ? el('span', { className: 'spin', textContent: '⏳ midiendo…' }) : span(s.reason)),
    el('td', { className: 'bench-act' }, el('button', { textContent: 'Medir', title: `Medir solo ${s.name}`, disabled: busy, onclick: measureOnly([s.name], /RAM/.test(s.reason)) }))));

  const okN = b.results.filter((r) => r.ok).length;
  const failN = b.results.length - okN;
  const pct = b.running && b.total ? Math.round(((b.done ?? 0) / b.total) * 100) : 0;
  const summary = b.running
    ? `Midiendo ${b.done ?? 0} de ${b.total}${b.current ? ` · ahora: ${b.current}` : ''}`
    : [`${okN} medido${okN === 1 ? '' : 's'}`, failN && `${failN} con fallo`, pending.length && `${pending.length} sin medir`].filter(Boolean).join(' · ') + (b.best ? ` · ★ ${b.best}${b.changed_from ? ' (nuevo)' : ''}` : '');
  const stop = b.running ? el('button', { className: 'danger', textContent: 'Detener', onclick: guard(async () => { await api(`/api/system/${engine}/benchmark`, { method: 'DELETE' }); }) }) : null;
  const allPending = !b.running && pending.length > 1 ? el('button', { textContent: `Medir los ${pending.length} sin medir`, disabled: busy, onclick: measureOnly(pending.map((s) => s.name), pending.some((s) => /RAM/.test(s.reason))) }) : null;
  const remeasureAll = !b.running && installed.length ? el('button', { textContent: `Volver a medir los ${installed.length} de cero`, disabled: busy, title: 'Descarta las mediciones actuales y mide de nuevo todos los modelos instalados, de uno en uno', onclick: guard(async (e) => {
    if (!(await confirmDialog('Volver a medir todos de cero', `Se medirán otra vez los ${installed.length} modelos de ${BENCH_LABEL[engine]}, incluidos los especializados y los que no caben en la memoria libre, y las mediciones actuales se irán reemplazando. Tarda varios minutos. ${FORCE_WARNING}`))) return;
    e.target.disabled = true;
    await startBench(engine, true, null, true);
  }) }) : null;
  const better = !b.running && b.changed_from && b.best ? el('div', { className: 'better', textContent: `★ Nuevo recomendado: ${b.best}. Es mejor que ${b.changed_from} (el anterior): ${betterReason(b)}. Las misiones sin modelo elegido ya lo usan.` }) : null;
  const meta = !b.running && b.at ? `Última medición: ${new Date(b.at).toLocaleString()}${b.free_gb != null ? ` · RAM libre entonces: ${b.free_gb} GB` : ''}` : 'Los resultados anteriores se conservan mientras mide.';
  const estimated = b.results.some((r) => r.size_est);
  const legend = `★ recomendado = el más grande que responde a 4 tok/s o más; lee las respuestas para juzgar la calidad.${estimated ? ' «~» = estimado.' : ''} ↻ mide de nuevo solo ese modelo.`;

  state.benchOpen ??= {};
  return el('details', { className: 'bench', open: state.benchOpen[engine] ?? (b.running || !!b.changed_from), ontoggle: (e) => { state.benchOpen[engine] = e.target.open; } },
    el('summary', {}, el('b', { className: 'b-title', textContent: 'Modelos y mediciones' }), span(summary), ...(stop ? [stop] : [])),
    ...(b.running ? [el('div', { className: 'progress', title: `${pct} %` }, el('i', { style: `width:${pct}%` }))] : []),
    ...(better ? [better] : []),
    el('table', {},
      el('thead', {}, el('tr', {}, ...[['Modelo', ''], ['Tamaño', 'num'], ['Velocidad', 'num'], ['Tiempo', 'num'], ['Respuesta', ''], ['', '']].map(([t, c]) => el('th', { className: c, textContent: t })))),
      // todos los modelos (medidos y sin medir) en una sola lista, por orden alfabético
      el('tbody', {}, ...[...doneRows.map((tr, i) => [b.results[i].name, tr]), ...pendingRows.map((tr, i) => [pending[i].name, tr])].sort((x, y) => byName(x[0], y[0])).map(([, tr]) => tr))),
    el('div', { className: 'bench-foot' }, el('div', { className: 'muted' }, el('div', { textContent: meta }), el('div', { textContent: legend })), ...(allPending || remeasureAll ? [el('div', { className: 'bench-btns' }, ...[allPending, remeasureAll].filter(Boolean))] : [])));
}

/** Una fila: nombre y tipo | estado | modelo | acciones. `more` = zona desplegable (clave, resultado de «Probar»). */
function engineItem({ name, kind, kindClass, on, ok, detail, model, actions, panel = null, tools = [], status = null, more = [] }) {
  const line = el('div', { className: `eng-line${on ? '' : ' off'}` },
    el('div', { className: 'c-name' }, el('strong', { textContent: name }), el('em', { className: `kind ${kindClass}`, textContent: kind })),
    el('div', { className: 'c-state', title: detail }, el('span', { className: on && ok ? 'dot-ok' : on ? 'dot-bad' : 'dot-off' }), span(detail)),
    el('div', { className: 'c-model' }, model),
    el('div', { className: 'c-act' }, ...actions));
  // mismo orden en todos los motores: encender · buscar · probar · medir · apagar (lo destructivo al final)
  const rank = (b) => (/Encend/.test(b.textContent) ? 0 : /Busc/.test(b.textContent) ? 1 : /Prob/.test(b.textContent) ? 2 : /Med/.test(b.textContent) ? 3 : 4);
  tools = [...tools].sort((x, y) => rank(x) - rank(y));
  // debajo de la fila: barra de herramientas a todo el ancho (botones + estado breve) y, debajo, la tabla de modelos
  const toolbar = tools.length || status ? el('div', { className: 'tools-row' }, ...(tools.length ? [el('div', { className: 'tools-btns' }, ...tools)] : []), ...(status ? [status] : [])) : null;
  const bar = panel || toolbar ? [el('div', { className: 'eng-tools' }, ...(toolbar ? [toolbar] : []), el('div', { className: 'eng-more' }, ...more), ...(panel ? [panel] : []))] : [el('div', { className: 'eng-more' }, ...more)];
  return el('div', { className: 'eng-item' }, line, ...bar);
}

/** «Probar» de Ollama: una pregunta mínima al modelo en uso; el resultado queda bajo la fila. */
function ollamaTester() {
  const res = el('div', { className: 'res' });
  const button = el('button', { textContent: 'Probar', title: 'Le hace una pregunta mínima al modelo que usas y mide cuánto tarda (la primera vez carga el modelo en memoria)', onclick: guard(async (e) => {
    e.target.disabled = true; e.target.textContent = 'Probando…';
    res.className = 'res'; res.textContent = 'Cargando el modelo y esperando respuesta… puede tardar hasta un minuto.';
    try {
      const r = await post('/api/system/ollama/test');
      res.className = `res ${r.ok ? 'ok' : 'bad'}`;
      res.textContent = r.ok ? `✓ ${r.model} respondió «${r.text}» en ${(r.ms / 1000).toFixed(1)} s` : `✕ ${r.error}`;
    } finally { e.target.disabled = false; e.target.textContent = 'Probar'; }
  }) });
  return { button, res };
}

/** Claude Code, Codex y Ollama: motores locales que se encienden y apagan sin tocar nada más. */
function localEngineItem(key, label, info, detail, kind, kindClass) {
  const probarOllama = key === 'ollama' ? ollamaTester() : {};
  return engineItem({
    name: label, kind, kindClass, on: key === 'ollama' ? info.enabled && info.ok : info.enabled, ok: info.ok,
    detail: !info.enabled ? `apagado · ${detail ?? ''}` : key === 'ollama' && !info.ok ? 'servidor apagado: usa el interruptor para encenderlo' : (detail ?? ''),
    model: modelSelect(key, label),
    panel: key === 'ollama' && info.enabled && info.ok ? benchPanel('ollama', true) : null, // apagado o no instalado: sin tabla ni métricas viejas
    tools: key === 'ollama' && info.enabled && info.ok ? [scanButton('ollama'), benchButton('ollama'), probarOllama.button] : [],
    status: key === 'ollama' && info.enabled ? benchStatus('ollama', info.ok) : null,
    more: key === 'ollama' && info.enabled ? [probarOllama.res] : [],
    actions: [key === 'ollama' ? serverSwitch('ollama', info.enabled, info.ok, '/api/system/engines/ollama/toggle') : switchBtn(info.enabled, info.enabled ? `Apagar ${label}: las misiones dejan de usarlo` : `Encender ${label}`, async () => {
      if (info.enabled && key === 'claude' && !(await confirmDialog('Apagar Claude Code', 'Las misiones en automático pasarán a Ollama, Codex o los modelos extra (que también pueden editar y actuar, aunque los modelos pequeños lo hacen peor). Puedes encenderlo cuando quieras.'))) return;
      await api(`/api/system/engines/${key}/toggle`, { method: 'PUT', body: JSON.stringify({ enabled: !info.enabled }) });
      toast(`${label} ${info.enabled ? 'apagado' : 'encendido'}`, false);
      await refreshState(); await refreshSystem();
    })],
  });
}

/** Proveedores con API (internet o LM Studio local): clave, prueba y encendido. */
function providerItem(p) {
  const lm = p.name === 'lmstudio';
  const lmUp = state.modelInfo?.lmstudio_up;
  const res = el('div', { className: 'res' });
  const keyform = el('form', { className: 'keyform', hidden: true });
  const input = el('input', { type: 'password', placeholder: `Pega la clave de ${p.name}`, autocomplete: 'off', spellcheck: false });
  keyform.append(input, el('button', { className: 'primary', type: 'submit', textContent: 'Guardar' }),
    ...(p.configured ? [el('button', { type: 'button', className: 'danger', textContent: 'Quitar clave', onclick: guard(async () => {
      if (!(await confirmDialog('Quitar clave', `Se borrará la clave de ${p.name} del archivo .env.`))) return;
      await api(`/api/system/providers/${p.name}/key`, { method: 'DELETE' });
      await refreshState(); await refreshSystem();
    }) })] : []),
    el('button', { type: 'button', textContent: 'Cancelar', onclick: () => { keyform.hidden = true; input.value = ''; } }));
  keyform.onsubmit = guard(async (e) => {
    e.preventDefault();
    await api(`/api/system/providers/${p.name}/key`, { method: 'PUT', body: JSON.stringify({ key: input.value.trim() }) });
    input.value = '';
    toast(`Clave de ${p.name} guardada`, false);
    await refreshState(); await refreshSystem();
  });
  const actions = [];
  const tools = [];
  if (lm && p.enabled && lmUp) tools.push(scanButton('lmstudio'), benchButton('lmstudio'));
  if (p.configured && !(lm && lmUp === false)) { // con el servidor de LM Studio apagado no hay nada que probar
    (lm ? tools : actions).push(el('button', { textContent: 'Probar', onclick: guard(async () => {
      res.className = 'res'; res.textContent = 'Probando…';
      const r = await post(`/api/system/providers/${p.name}/test`);
      res.className = `res ${r.ok ? 'ok' : 'bad'}`; res.textContent = r.ok ? `✓ Conexión correcta (${r.ms} ms)` : `✕ ${r.error}`;
    }) }));
  }
  if (p.needsKey) actions.push(el('button', { className: p.configured ? '' : 'primary', textContent: p.configured ? 'Clave' : 'Poner clave', onclick: () => { keyform.hidden = !keyform.hidden; if (!keyform.hidden) input.focus(); } }));
  if (p.configured && lm) actions.push(serverSwitch('lmstudio', p.enabled, lmUp !== false, `/api/system/providers/${p.name}/toggle`));
  else if (p.configured) actions.push(switchBtn(p.enabled, p.enabled ? `Apagar ${p.name} (la clave se conserva)` : `Encender ${p.name}`, async () => {
    await api(`/api/system/providers/${p.name}/toggle`, { method: 'PUT', body: JSON.stringify({ enabled: !p.enabled }) });
    toast(`${p.name} ${p.enabled ? 'apagado: no se usará hasta que lo enciendas' : 'encendido'}`, false);
    await refreshState(); await refreshSystem();
  }));
  const detail = lm ? (!p.enabled ? 'apagado' : lmUp === false ? 'servidor apagado: usa el interruptor para encenderlo' : 'servidor local encendido · sin clave')
    : !p.configured ? 'sin clave' : p.enabled ? `activo · clave ${p.keyHint}` : `apagado · clave ${p.keyHint} guardada`;
  return engineItem({
    name: lm ? 'LM Studio' : p.name, kind: lm ? 'Local' : 'Internet', kindClass: lm ? 'k-local' : 'k-net',
    on: lm ? p.enabled && lmUp !== false : p.enabled, ok: lm ? lmUp !== false : true, detail,
    model: lm && p.enabled ? modelSelect('lmstudio', 'LM Studio') : el('span', { className: 'muted', textContent: p.configured || lm ? p.model : `modelo: ${p.model}` }),
    actions, panel: lm && p.enabled && lmUp ? benchPanel('lmstudio', true) : null, tools, more: [res, keyform],
    status: lm && p.enabled ? benchStatus('lmstudio', lmUp !== false) : null,
  });
}

/** Vista completa de «Motores y modelos»: tres grupos con la misma estructura de fila. */
function enginesView(s) {
  const group = (title, hint, count) => el('div', { className: 'eng-group' }, el('h3', { className: 'sub', textContent: title }), ...(count ? [el('b', { className: 'eng-count', textContent: count })] : []), ...(hint ? [el('span', { className: 'muted', textContent: hint })] : []));
  const net = s.providers.filter((p) => p.needsKey);
  const keyed = net.filter((p) => p.configured);
  const bare = net.filter((p) => !p.configured);
  const local = s.providers.filter((p) => !p.needsKey);
  const nOn = (...flags) => flags.filter(Boolean).length;
  const moreBtn = el('button', { className: 'eng-toggle', textContent: state.netMore ? 'Ocultar los que no tienen clave ▴' : `Mostrar ${bare.length} más sin clave ▾`, onclick: () => { state.netMore = !state.netMore; renderSystem(); } });
  const head = el('div', { className: 'eng-head' }, ...['Motor', 'Estado', 'Modelo que usa', 'Acciones'].map((t) => el('span', { textContent: t })));
  return [
    head,
    group('Con tu suscripción', 'usan tu sesión iniciada en esta PC', `${nOn(s.claude.enabled && s.claude.ok, s.codex.enabled && s.codex.ok)}/2 activos`),
    localEngineItem('claude', 'Claude Code', s.claude, s.claude.ok ? `${s.claude.version} · edita archivos` : s.claude.error, 'Suscripción', 'k-sub'),
    localEngineItem('codex', 'Codex', s.codex, s.codex.ok ? `${s.codex.version.replace(/^codex-cli\s*/, '')} ${state.modelInfo?.codex_bad ? ` · ⚠ tu cuenta ya no ofrece «${state.modelInfo.codex_bad}»: elige otro modelo` : ' · edita archivos'}` : s.codex.error, 'Suscripción', 'k-sub'),
    group('En este equipo', 'gratis y privados', `${nOn(s.ollama.enabled && s.ollama.ok, ...local.map((p) => p.enabled && (p.name !== 'lmstudio' || lmStatus() === 'activo')))}/${1 + local.length} activos`),
    localEngineItem('ollama', 'Ollama', s.ollama, s.ollama.ok ? `${s.ollama.models.length} modelos instalados` : s.ollama.error, 'Local', 'k-local'),
    ...local.map(providerItem),
    group('En internet', 'con tu clave; el texto de la misión sale de este equipo', `${keyed.filter((p) => p.enabled).length}/${net.length} activos`),
    ...keyed.map(providerItem),
    ...(bare.length ? [moreBtn] : []),
    ...(state.netMore ? bare.map(providerItem) : []),
  ];
}

async function refreshSystem() {
  try {
    state.system = await api('/api/system');
    if (!state.logs.length) { state.logs = await api('/api/logs?limit=200'); renderLogs(); }
    renderSystem();
    if (state.modelInfo?.lmstudio_up === false && state.system.providers.some((p) => p.name === 'lmstudio' && p.enabled)) refreshModels(); // detecta cuándo enciendes el servidor de LM Studio
  } catch (e) { /* el servidor puede estar reiniciando */ }
}

// ---------- 🔑 secretos: los agentes los usan sin verlos; tú los ves solo cuando pulsas «Ver» ----------
async function refreshVault() {
  const box = $('#vault-list');
  if (!box) return;
  let list = [];
  try { list = await api('/api/vault'); } catch (e) { box.replaceChildren(el('div', { className: 'h-err', textContent: e.message })); return; }
  if (!list.length) return box.replaceChildren(el('div', { className: 'empty', textContent: 'Aún no hay secretos guardados.' }));
  box.replaceChildren(el('ul', { className: 'vault-rows' }, ...list.map((s) => {
    const val = el('code', { className: 'v-val', textContent: '•'.repeat(Math.min(12, s.length)) });
    let shown = false;
    const see = el('button', { type: 'button', className: 'mini-link', textContent: 'Ver' });
    see.onclick = guard(async () => {
      shown = !shown;
      val.textContent = shown ? (await api(`/api/vault/${s.name}/value`)).value : '•'.repeat(Math.min(12, s.length));
      see.textContent = shown ? 'Ocultar' : 'Ver';
    });
    const copy = el('button', { type: 'button', className: 'mini-link', textContent: 'Copiar marcador', title: `Copia ${s.placeholder} para usarlo en un mensaje` });
    copy.onclick = () => navigator.clipboard?.writeText(s.placeholder).then(() => toast(`Copiado ${s.placeholder}`, false), () => toast('No se pudo copiar'));
    const del = el('button', { type: 'button', className: 'mini-link danger-link', textContent: 'Borrar' });
    del.onclick = guard(async () => {
      if (!(await confirmDialog('Borrar secreto', `Se borrará ${s.name} de este equipo. Los agentes ya no podrán usarlo.`))) return;
      await api(`/api/vault/${s.name}`, { method: 'DELETE' });
      toast(`${s.name} borrado`, false); refreshVault();
    });
    return el('li', {}, el('b', { textContent: s.name }), val, el('span', { className: 'v-acts' }, see, ' · ', copy, ' · ', del));
  })));
}

function setupVault() {
  const form = $('#vault-form');
  if (!form) return;
  const name = $('#vault-name'); const value = $('#vault-value');
  name.oninput = () => { const p = name.selectionStart; name.value = name.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'); name.setSelectionRange(p, p); };
  form.onsubmit = guard(async (e) => {
    e.preventDefault();
    const r = await api(`/api/vault/${encodeURIComponent(name.value)}`, { method: 'PUT', body: JSON.stringify({ value: value.value }) });
    value.value = '';
    toast(`🔑 ${r.name} guardado. Los agentes lo usan como ${r.placeholder}${r.cleaned ? ` · borrado de ${r.cleaned} registro(s) donde aparecía` : ''}`, false);
    name.value = '';
    refreshVault();
  });
  refreshVault();
  refreshTelegram().catch(() => {});
  settingsUi.refresh();
}

// ---------- Telegram: conectar el bot y vincular el celular ----------
let tgTimer = null;
async function refreshTelegram(status) {
  const box = $('#telegram-box');
  let s = status;
  if (!s) {
    try { s = await api('/api/telegram'); } catch (e) {
      return box.replaceChildren(el('p', { className: 'hint', textContent: e.status === 404 ? 'El servidor en marcha es anterior a esta función: reinicia la oficina (pestaña Resumen → Reiniciar).' : 'No se pudo leer el estado de Telegram.' }));
    }
  }
  clearTimeout(tgTimer);
  if (s.pairing) tgTimer = setTimeout(() => refreshTelegram().catch(() => {}), Math.max(1000, new Date(s.pairing.expires_at) - Date.now() + 500)); // el código caducado desaparece solo
  if (!s.configured && box.querySelector('input')?.value) return; // no borrar el token a medio pegar
  box.replaceChildren(...(s.configured ? telegramOn(s) : telegramOff()));
}
const extLink = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', textContent: text });

function telegramOff() {
  const input = el('input', { type: 'password', placeholder: 'Pega aquí el token de @BotFather', autocomplete: 'new-password', required: true });
  input.setAttribute('aria-label', 'Token del bot de Telegram');
  const save = el('button', { className: 'primary', textContent: 'Conectar' });
  const form = el('form', { className: 'tg-form', autocomplete: 'off' }, input, save);
  form.onsubmit = guard(async (e) => {
    e.preventDefault();
    save.disabled = true; save.textContent = 'Comprobando…';
    try {
      const s = await apiPut('/api/telegram/token', { token: input.value });
      input.value = '';
      toast(`Bot @${s.username} conectado`, false);
      await refreshTelegram(s);
    } finally { save.disabled = false; save.textContent = 'Conectar'; }
  });
  return [el('ol', { className: 'tg-steps' },
    el('li', {}, 'En Telegram abre ', extLink('https://t.me/BotFather', '@BotFather'), ' y envía ', el('code', { textContent: '/newbot' }), '.'),
    el('li', { textContent: 'Ponle un nombre y un usuario que termine en «bot». Te dará un token.' }),
    el('li', { textContent: 'Copia el token y pégalo aquí. Se guarda solo en este equipo (.env) y no se vuelve a mostrar.' })), form];
}

function telegramOn(s) {
  const act = (text, fn, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick: guard(fn) });
  const head = el('div', { className: `space-row${s.ok ? ' active' : ''}` }, el('span', { className: 'sp-icon', textContent: '🤖' }),
    el('div', { className: 'sp-info' }, el('b', { textContent: s.username ? `@${s.username}` : 'Tu bot' }),
      el('span', { className: 'muted', textContent: s.ok ? 'Conectado con Telegram' : s.ok === false ? `Sin conexión, reintentando: ${s.error}` : 'Conectando…' })),
    act('Vincular celular', async () => refreshTelegram(await post('/api/telegram/pair')), 'primary'),
    act('Quitar bot', async () => {
      if (!(await confirmDialog('Quitar el bot', 'Se borrará el token de este equipo y se desvincularán tus celulares. El bot seguirá existiendo en Telegram hasta que lo borres en @BotFather.'))) return;
      await refreshTelegram(await api('/api/telegram/token', { method: 'DELETE' }));
      toast('Bot de Telegram quitado', false);
    }));
  const pair = s.pairing ? [el('div', { className: 'tg-pair' },
    el('p', {}, 'En tu celular, abre ', s.pairing.link ? extLink(s.pairing.link, `@${s.username}`) : 'tu bot', ' en Telegram, pulsa «Iniciar» y envíale este código:'),
    el('div', { className: 'tg-code', textContent: s.pairing.code }),
    el('p', { className: 'hint', textContent: `Sirve una sola vez, hasta las ${new Date(s.pairing.expires_at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}. No lo compartas: quien lo envíe podrá mandar misiones.` }))] : [];
  const editSw = switchBtn(s.edit, s.edit ? 'Apagar la edición desde el celular' : 'Encender la edición desde el celular', async () => refreshTelegram(await apiPut('/api/telegram/edit', { enabled: !s.edit })));
  editSw.setAttribute('aria-label', 'Editar y aplicar desde el celular');
  const editRow = el('div', { className: 'space-row' }, el('span', { className: 'sp-icon', textContent: '✏️' }),
    el('div', { className: 'sp-info' }, el('b', { textContent: 'Editar y aplicar desde el celular' }),
      el('span', { className: 'muted', textContent: s.edit ? 'Permitido, siempre con confirmación. Quien use tu celular desbloqueado podría cambiar tus proyectos.' : 'Apagado: desde el celular solo se crean misiones de solo lectura.' })), editSw);
  const chats = s.chats.length ? s.chats.map((c) => el('div', { className: 'space-row' }, el('span', { className: 'sp-icon', textContent: '📱' }),
    el('div', { className: 'sp-info' }, el('b', { textContent: c.name }), el('span', { className: 'muted', textContent: c.fixed ? 'Autorizado en .env (TELEGRAM_ALLOWED_CHATS)' : `Vinculado el ${new Date(c.at).toLocaleDateString('es')}` })),
    ...(c.fixed ? [] : [act('Desvincular', async () => {
      if (!(await confirmDialog('Desvincular celular', `${c.name} ya no podrá mandar misiones ni recibirá avisos.`))) return;
      await refreshTelegram(await api(`/api/telegram/chats/${c.id}`, { method: 'DELETE' }));
    })]))) : s.pairing ? [] : [el('p', { className: 'hint', textContent: 'Falta un paso: pulsa «Vincular celular». Hasta entonces el bot no le responde a nadie.' })];
  return [el('div', { className: 'spaces-list' }, head, ...pair, ...chats, editRow)];
}

// ---------- agentes: ver, buscar, dar misión, importar y exportar (sin repetir) ----------
const agentsUi = { selected: new Set(), view: '', preview: null }; // preview: { from: 'archivos'|'equipo', items, results }
const canEditTools = (tools) => !tools || tools.trim() === '*' || /\b(Edit|Write)\b/.test(tools);
const AG_STATUS = { nuevo: ['Nuevo', 'ok'], importado: ['Importado', 'ok'], igual: ['Ya lo tienes', 'same'], conflicto: ['Nombre ocupado', 'warn'], repetido: ['Repetido', 'same'], invalido: ['No válido', 'bad'] };

function renderAgentsCard() {
  const box = $('#ag-list');
  if (!box) return;
  const names = new Set(state.allAgents.map((a) => a.name));
  for (const n of agentsUi.selected) if (!names.has(n)) agentsUi.selected.delete(n);
  renderAgentsSel();
  const metrics = new Map(agentMetrics([...state.tasks.values()]).map((r) => [r.agent, r]));
  const busy = new Set([...state.tasks.values()].filter((t) => t.status === 'running' && t.kind !== 'objective').map((t) => t.agent));
  const supers = new Set(orch.data?.supers.map((s) => s.name));
  const found = filterAgents(state.allAgents, { query: $('#ag-search').value, filter: $('#ag-filter').value, supers, used: metrics, canEdit: canEditTools });
  $('#ag-spaces').replaceChildren(...spaceTabs(el, found, agentsUi.view, (id) => { agentsUi.view = id; renderAgentsCard(); }));
  const sections = groupBySpace(found, { active: state.space, view: agentsUi.view });
  const list = sections.flatMap((s) => s.groups.flatMap((g) => g.agents));
  $('#ag-count').textContent = list.length === state.allAgents.length ? `(${list.length})` : `(${list.length} de ${state.allAgents.length})`;
  const row = (a) => {
    const cb = el('input', { type: 'checkbox', checked: agentsUi.selected.has(a.name), ariaLabel: `Marcar ${a.name}` });
    cb.onchange = () => { cb.checked ? agentsUi.selected.add(a.name) : agentsUi.selected.delete(a.name); renderAgentsSel(); };
    const edits = canEditTools(a.tools);
    return el('li', { className: 'ag-row' }, cb, agentPortrait(a.name),
      el('div', { className: 'ag-info' },
        el('div', { className: 'ag-head' }, el('button', { type: 'button', className: 'ag-name', textContent: a.name, title: 'Ver sus misiones', onclick: () => openAgent(a.name) }),
          supers.has(a.name) ? el('span', { className: 'ag-perm super', textContent: '✨ super' }) : '',
          el('span', { className: `ag-perm ${edits ? 'edit' : ''}`, textContent: edits ? 'puede editar' : 'solo lectura' }),
          a.spaces?.length > 1 ? el('span', { className: 'ag-perm', textContent: 'ambos modos', title: 'Trabaja en Sistemas y en Marketing' }) : ''),
        el('span', { className: 'muted ag-desc', textContent: a.description, title: a.description }),
        busy.has(a.name) || metrics.has(a.name) ? el('span', { className: 'ag-stats', textContent: [busy.has(a.name) && '● Trabajando ahora', metrics.has(a.name) && summarize(metrics.get(a.name), { fmtDur })].filter(Boolean).join(' · ') }) : ''),
      el('button', { type: 'button', className: 'ag-give', textContent: '▶ Dar misión', ariaLabel: `Dar misión a ${a.name}`, onclick: guard(() => giveMission(a.name)) }));
  };
  box.replaceChildren(...(list.length ? sections.map((s) => el('section', { className: 'ag-space' }, el('h3', { className: 'ag-space-title', textContent: `${s.title} (${s.total})` }),
    ...s.groups.map((g) => {
      const h = el('h4', { textContent: `${deptView(g.dept, appliedSkin).label} (${g.agents.length})` });
      h.style.color = g.dept.color;
      return el('section', { className: 'ag-group' }, h, el('ul', { className: 'ag-rows' }, ...g.agents.map(row)));
    }))) : [el('div', { className: 'empty', textContent: state.allAgents.length ? 'Ningún agente coincide. Prueba con otra palabra o quita el filtro.' : 'Aún no tienes agentes: impórtalos o búscalos en este equipo.' })]));
}

/** «Dar misión»: si el agente trabaja en el otro modo, la oficina cambia a ese modo y abre allí el formulario. */
async function giveMission(name) {
  const a = state.allAgents.find((x) => x.name === name);
  if (a?.spaces && !a.spaces.includes(state.space)) await useSpace(a.spaces[0]);
  openAgentTask(name);
}

/** Qué se puede hacer con los agentes marcados. */
function renderAgentsSel() {
  const n = agentsUi.selected.size;
  $('#ag-sel').hidden = !n;
  $('#ag-sel-count').textContent = `${n} marcado${n === 1 ? '' : 's'}`;
  $('#ag-combine').disabled = n < 2 || n > 8;
  $('#ag-combine').title = n < 2 ? 'Marca al menos 2 agentes' : n > 8 ? 'Como máximo 8 agentes' : 'Junta sus personalidades en uno solo';
}

function renderAgentsPreview() {
  const box = $('#ag-preview');
  const p = agentsUi.preview;
  if (!p) return box.replaceChildren();
  const count = (s) => p.results.filter((r) => r.status === s).length;
  const pick = p.results.map((r) => r.status === 'nuevo');
  const go = el('button', { type: 'button', className: 'primary' });
  const update = () => { const n = pick.filter(Boolean).length; go.textContent = `Importar ${n} agente${n === 1 ? '' : 's'}`; go.disabled = !n; };
  const rows = p.results.map((r, i) => {
    const [label, cls] = AG_STATUS[r.status] ?? [r.status, ''];
    const cb = el('input', { type: 'checkbox', checked: pick[i], disabled: r.status !== 'nuevo', ariaLabel: `Importar ${r.name}` });
    cb.onchange = () => { pick[i] = cb.checked; update(); };
    return el('tr', { className: r.status === 'nuevo' ? '' : 'dim' },
      el('td', {}, cb),
      el('td', {}, el('b', { textContent: r.name }), el('div', { className: 'muted', textContent: r.description ?? '' })),
      el('td', { className: 'muted', textContent: r.source ?? '' }),
      el('td', {}, el('span', { className: `ag-st ${cls}`, textContent: label, title: r.reason ?? '' }), r.reason && r.status !== 'nuevo' ? el('div', { className: 'muted small', textContent: r.reason }) : ''));
  });
  go.onclick = guard(async () => {
    go.disabled = true;
    const chosen = p.results.map((r, i) => (pick[i] ? i : -1)).filter((i) => i >= 0);
    const body = p.from === 'equipo' ? { ids: chosen.map((i) => p.results[i].id) } : { agents: chosen.map((i) => p.items[i]) };
    const { results } = await post('/api/agents/import', body);
    const ok = results.filter((r) => r.status === 'importado');
    const skipped = results.length - ok.length;
    const names = ok.slice(0, 5).map((r) => r.name).join(', ') + (ok.length > 5 ? ` y ${ok.length - 5} más` : '');
    toast(ok.length ? `Importados ${ok.length}: ${names}${skipped ? ` · ${skipped} saltados (ya los tenías)` : ''}` : 'No se importó nada: ya los tenías', !ok.length);
    agentsUi.preview = null; renderAgentsPreview();
    await refreshState();
    renderAgentsCard();
  });
  const close = el('button', { type: 'button', textContent: 'Cancelar' });
  close.onclick = () => { agentsUi.preview = null; renderAgentsPreview(); };
  update();
  box.replaceChildren(el('div', { className: 'ag-preview' },
    el('h3', { textContent: p.from === 'equipo' ? 'Agentes encontrados en este equipo' : 'Vista previa de la importación' }),
    el('p', { className: 'hint', textContent: `${count('nuevo')} nuevos · ${count('igual') + count('repetido')} ya los tienes o están repetidos · ${count('conflicto')} con un nombre que ya usas (se respeta el tuyo)${count('invalido') ? ` · ${count('invalido')} no válidos` : ''}. Nada se guarda hasta que pulses Importar.` }),
    p.results.length ? el('div', { className: 'ag-table' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}), el('th', { textContent: 'Agente' }), el('th', { textContent: 'Origen' }), el('th', { textContent: 'Estado' }))), el('tbody', {}, ...rows)))
      : el('div', { className: 'empty', textContent: 'No se encontró ningún agente.' }),
    el('div', { className: 'btns' }, go, close)));
}

/** Lee los archivos elegidos: paquetes .json exportados o agentes .md sueltos. */
async function readAgentFiles(files) {
  const items = [];
  let size = 0;
  for (const f of files) {
    size += f.size;
    if (size > 900_000) throw new Error('Demasiados datos de una vez (máx. ~900 KB): importa en tandas');
    const text = await f.text();
    if (/\.json$/i.test(f.name)) {
      let b; try { b = JSON.parse(text); } catch { throw new Error(`${f.name} no es un JSON válido`); }
      if (b?.format !== 'oficina-agentes' || !Array.isArray(b.agents)) throw new Error(`${f.name} no es un paquete de agentes exportado desde la oficina`);
      for (const a of b.agents) if (typeof a?.content === 'string') items.push({ filename: `${a.name ?? 'agente'}.md`, content: a.content, source: f.name });
    } else items.push({ filename: f.name, content: text, source: f.name });
  }
  return items;
}

function setupAgentsIO() {
  $('#ag-search').oninput = renderAgentsCard;
  $('#ag-filter').onchange = renderAgentsCard;
  $('#ag-clear').onclick = () => { agentsUi.selected.clear(); renderAgentsCard(); };
  $('#ag-combine').onclick = guard(async () => {
    setSysTab('orquestacion');
    await loadOrch();
    if (!orch.data) return; // el aviso ya sale en esa pestaña y lo marcado se conserva
    supersUi.compose([...agentsUi.selected]);
    agentsUi.selected.clear();
  });
  $('#ag-export-sel').onclick = () => { location.href = `/api/agents/export?names=${encodeURIComponent([...agentsUi.selected].join(','))}`; };
  $('#ag-file').onchange = guard(async (e) => {
    const files = [...e.target.files];
    e.target.value = ''; // permite volver a elegir los mismos archivos
    if (!files.length) return;
    const items = await readAgentFiles(files);
    if (!items.length) throw new Error('Esos archivos no traen agentes');
    const { results } = await post('/api/agents/import', { agents: items, dry: true });
    agentsUi.preview = { from: 'archivos', items, results: results.map((r, i) => ({ ...r, source: items[i].source })) };
    renderAgentsPreview();
  });
  const scan = $('#ag-scan');
  scan.onclick = guard(async () => {
    scan.disabled = true; scan.textContent = '🔎 Buscando…';
    try {
      const r = await api('/api/agents/scan');
      const order = { nuevo: 0, conflicto: 1, repetido: 2, igual: 3 };
      agentsUi.preview = { from: 'equipo', results: r.agents.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.name.localeCompare(b.name)) };
      renderAgentsPreview();
    } finally { scan.disabled = false; scan.textContent = '🔎 Buscar en este equipo'; }
  });
}

// ---------- orquestación: individual · sincronizada (líder del mapa) · personalizada (super agentes) ----------
const orch = { data: null, error: null, stale: false };
const currentSkinId = () => appliedSkin?.id ?? 'clasico';
const apiPut = (path, body) => api(path, { method: 'PUT', body: JSON.stringify(body) });
/** Quién coordina un objetivo: el líder del mapa en modo sincronizada; si no, «coordinador». */
const coordName = (t) => (typeof t.orch === 'string' && t.orch.startsWith('synced:') ? (orch.data?.leaders.find((l) => l.id === t.orch.slice(7))?.name ?? 'líder') : 'coordinador');

async function loadOrch() {
  try {
    orch.data = await api(`/api/orchestration?skin=${encodeURIComponent(currentSkinId())}`);
    orch.error = null; orch.stale = false;
  } catch (e) {
    orch.stale = e.status === 404;
    orch.error = orch.stale ? (state.server?.can_restart ? 'El servidor de la oficina es anterior a este cambio y hay que reiniciarlo.' : OLD_SERVER) : `No se pudieron cargar los equipos: ${e.message}`;
  }
  renderOrch();
}

const currentLeader = () => orch.data?.leaders.find((l) => l.id === currentSkinId()) ?? orch.data?.leader ?? null;

/** ¿Trabaja ese agente en el modo activo de la oficina (Sistemas o Marketing)? */
const inThisSpace = (name) => { const a = orch.data?.agents.find((x) => x.name === name); return !a?.spaces || a.spaces.includes(state.space); };
const mySupers = (d) => d.supers.filter((s) => inThisSpace(s.name));

/** Las formas de organizar un equipo, en palabras de quien crea la misión. */
const orchWays = (d) => [
  ['individual', 'Un coordinador reparte el trabajo', 'Elige solo a los agentes que hacen falta. Lo normal para la mayoría de trabajos.'],
  ['synced', `${currentLeader()?.name ?? 'El líder del mapa'} lidera a todos`, 'Reparte entre más agentes y al final junta todo en un único resultado. Más completo, y gasta más. El líder cambia con el mapa.'],
  ['custom', 'Solo mis super agentes', `Reparte únicamente entre los que creaste: ${mySupers(d).map((x) => x.name).join(', ')}.`],
];

/** Pone las opciones en «¿Cómo se organiza?»: por defecto, la que usaste la última vez. */
function fillOrch(keep = $('#new-form').orch.value) {
  const sel = $('#new-form').orch; const d = orch.data;
  if (!d) { $('#obj-orch').textContent = orch.error ?? ''; return; }
  const none = !mySupers(d).length;
  sel.replaceChildren(...orchWays(d).map(([id, label]) => el('option', { value: id, disabled: id === 'custom' && none, textContent: id === 'custom' && none ? `${label} (créalos en Sistema → Super agentes)` : label })));
  sel.value = [...sel.options].some((o) => o.value === keep && !o.disabled) ? keep : d.mode === 'custom' && none ? 'individual' : d.mode;
  $('#obj-orch').textContent = orchWays(d).find(([id]) => id === sel.value)?.[2] ?? '';
}

function renderOrch() {
  const d = orch.data;
  const leader = d?.mode === 'synced' ? currentLeader() : null;
  fillOrch();
  $('#orch-error').replaceChildren(orch.error ?? '', ...(orch.stale && state.server?.can_restart ? [el('button', { type: 'button', className: 'primary', textContent: 'Reiniciar ahora', onclick: restartOffice })] : []));
  $('#orch-error').hidden = !orch.error;
  office?.update({ hq: leader ? { mode: 'synced', leader } : d?.mode === 'custom' && mySupers(d).length ? { mode: 'custom', supers: mySupers(d) } : null });
  if (d) supersUi.render();
}

const supersUi = createSupersUi({
  el, $, api, toast, confirmDialog,
  getData: () => orch.data,
  onChange: (data) => { Object.assign(orch.data, data); renderOrch(); refreshState().catch(() => {}); },
  giveTask: guard(giveMission),
  teamTask: () => openTeamDialog('custom'),
  openAgent: (name) => openAgent(name),
  stats: (name) => agentStats(name),
  usable: inThisSpace,
  spaceTitle: (name) => orch.data.agents.find((a) => a.name === name)?.spaces?.map((s) => SPACE_TITLES[s]).join(' y ') ?? '',
  canEditTools: (tools) => canEditTools(tools),
  skin: () => appliedSkin,
  space: () => state.space,
});

function setupOrchestration() {
  supersUi.setup();
  $('#new-form').orch.onchange = () => fillOrch();
  loadOrch(); // formas de organizar un equipo y líder en la oficina
}

const SYS_TAB_KEY = 'oficina.systab';
function setSysTab(tab) {
  const tabs = ['resumen', 'motores', 'ajustes', 'agentes', 'orquestacion', 'comunicaciones', 'registro'];
  if (!tabs.includes(tab)) tab = 'resumen';
  if ($('#view-system').dataset.tab !== tab) $('#view-system').scrollTop = 0; // cada sección empieza desde arriba
  $('#view-system').dataset.tab = tab;
  for (const b of document.querySelectorAll('.sys-tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  try { localStorage.setItem(SYS_TAB_KEY, tab); } catch { /* sin almacenamiento: vale solo esta sesión */ }
  if (tab === 'registro') renderLogs();
  if (tab === 'comunicaciones') renderComms();
  if (tab === 'agentes') renderAgentsCard();
  if (tab === 'orquestacion') loadOrch();
}

const SET_KEY = 'oficina.settab';
/** Tema abierto en Sistema → Ajustes: se ven solo sus tarjetas y se recuerda el último. */
function setSettingsTopic(topic) {
  const buttons = [...document.querySelectorAll('.set-nav button')];
  if (!buttons.some((b) => b.dataset.set === topic)) topic = 'general';
  if (topic === 'servidores' && noServers()) topic = 'general';
  for (const b of buttons) b.setAttribute('aria-current', String(b.dataset.set === topic));
  for (const c of document.querySelectorAll('.card-sys[data-set]')) c.hidden = c.dataset.set !== topic;
  $('#view-system').scrollTop = 0;
  try { localStorage.setItem(SET_KEY, topic); } catch { /* sin almacenamiento: vale solo esta sesión */ }
}

function setupSystem() {
  setupOfficeCard();
  setupAgentsIO();
  setupOrchestration();
  setupVault();
  for (const b of document.querySelectorAll('.sys-tabs button')) b.onclick = () => setSysTab(b.dataset.tab);
  for (const b of document.querySelectorAll('.set-nav button')) b.onclick = () => setSettingsTopic(b.dataset.set);
  let topic = null;
  try { topic = localStorage.getItem(SET_KEY); } catch { /* sin almacenamiento */ }
  setSettingsTopic(topic);
  let saved = null;
  try { saved = localStorage.getItem(SYS_TAB_KEY); } catch { /* sin almacenamiento */ }
  setSysTab(saved);
  $('#queue-toggle').onclick = guard(async () => { await post(`/api/queue/${state.system?.queue.paused ? 'resume' : 'pause'}`); await refreshSystem(); });
  $('#cancel-all').onclick = guard(async () => {
    if (!(await confirmDialog('Cancelar todo', 'Se detendrán todas las tareas en curso y en espera.'))) return;
    const r = await post('/api/queue/cancel-all');
    toast(`${r.cancelled} tarea(s) canceladas`, false);
    await refreshSystem();
  });
  $('#log-level').onchange = renderLogs;
}

// ---------- servidor de la oficina: reiniciar, detener y recargar sin abrir una consola ----------
const OLD_SERVER = 'El servidor en marcha es anterior a estos botones. Reinícialo a mano una última vez: ejecuta detener-oficina.cmd y luego iniciar-oficina.cmd.';
let closingOffice = false;

function renderOfficeCard() {
  const s = state.server;
  const p = $('#office-status');
  if (closingOffice) return; // el texto lo lleva la acción en curso
  p.className = !s || s.outdated ? 'warn' : '';
  p.textContent = !s ? OLD_SERVER
    : s.outdated ? (s.can_restart ? 'El código del servidor cambió desde que arrancó. Reinícialo para usar la versión nueva.' : 'El código del servidor cambió desde que arrancó. Ciérralo y ábrelo con iniciar-oficina.cmd para usar la versión nueva.')
      : !s.can_restart ? 'Al día. Para reiniciarla desde aquí, ábrela con iniciar-oficina.cmd.'
        : `Al día. En marcha desde ${new Date(s.started_at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}.`;
  $('#office-restart').disabled = !s?.can_restart;
  $('#office-restart').className = s?.outdated ? 'primary' : '';
  $('#office-stop').hidden = s?.launcher === 'docker';
  $('#office-stop').disabled = !s?.can_stop;
}

/** Reinicia o detiene la oficina y recarga la página cuando el servidor (o la pantalla de «Oficina detenida») responde. */
async function closeOffice(action) {
  if (closingOffice) return;
  const restart = action === 'restart';
  if (!restart && !(await confirmDialog('Detener la oficina', 'Las rutinas y Telegram dejarán de funcionar. En esta misma dirección quedará un botón para volver a encenderla.'))) return;
  const before = state.server?.started_at;
  try { await post(`/api/office/${action}`); } catch (e) {
    if (!e.data?.needsConfirm) throw e;
    if (!(await confirmDialog(restart ? 'Reiniciar con misiones en curso' : 'Detener con misiones en curso', `${e.message}. ¿Continuar?`))) return;
    await post(`/api/office/${action}`, { confirm: true });
  }
  await waitRestart(restart ? 'Reiniciando la oficina… la página se recargará sola.' : 'Deteniendo la oficina…', before);
}
/** Espera a que la oficina vuelva (o quede detenida) y recarga la página. */
async function waitRestart(msg, before = state.server?.started_at) {
  closingOffice = true;
  for (const b of document.querySelectorAll('#office-restart, #office-stop')) b.disabled = true;
  $('#office-status').textContent = msg; toast(msg, false);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    await new Promise((ok) => setTimeout(ok, 500));
    const now = await api('/api/office').catch(() => null); // sin respuesta: aún está cambiando
    if (now && (now.state === 'stopped' || (now.state === 'running' && now.started_at !== before))) return location.reload();
  }
  closingOffice = false; renderOfficeCard();
  throw new Error('La oficina no respondió en 30 segundos. Revisa data/oficina.log y ábrela con iniciar-oficina.cmd.');
}
const restartOffice = guard(() => closeOffice('restart'));

/** Avisa una vez si hace falta reiniciar, o si el servidor se reinició y esta pestaña sigue con la web anterior. */
let outdatedNotice = null;
let reloadNoticed = false;
function trackServer(next) {
  const prev = state.server;
  state.server = next ?? null;
  if (!closingOffice && prev && next && prev.started_at !== next.started_at && !reloadNoticed) {
    reloadNoticed = true;
    notice({ icon: '↻', title: 'La oficina se reinició', lines: ['Recarga la página para usar la versión nueva.'], actions: [['Recargar página', () => location.reload(), true]] });
  }
  if (next?.outdated && next.can_restart && !outdatedNotice) {
    outdatedNotice = notice({ icon: '↻', title: 'Hay cambios en el servidor', lines: ['Reinicia la oficina para usar la versión nueva.'], actions: [['Reiniciar ahora', () => { restartOffice(); }, true]] });
  } else if (!next?.outdated && outdatedNotice) { outdatedNotice.remove(); outdatedNotice = null; }
  renderOfficeCard();
}

function setupOfficeCard() {
  $('#office-restart').onclick = restartOffice;
  $('#office-stop').onclick = guard(() => closeOffice('stop'));
  $('#office-reload').onclick = () => location.reload();
}

// ---------- modos de la oficina: sistemas y marketing ----------
/** Datos de los modos y agentes que llegan del servidor. Uno anterior a esta función no los manda: queda solo sistemas. */
function applySpaces(spaces, agents = state.allAgents) {
  state.spaces = spaces ?? null;
  state.allAgents = agents;
  const next = spaces?.active ?? DEFAULT_SPACE;
  const mine = agents.filter((a) => !a.spaces || a.spaces.includes(next));
  state.agents = mine.length ? mine : agents;
  if (next !== state.space) {
    state.space = next; state.spaceDirty = true;
    closeAgent(); state.open = null; $('#drawer').hidden = true; // los paneles abiertos eran de la otra oficina
    if ($('#inbox-chat')) { inbox.open = null; inbox.sig = ''; inbox.chatSig = ''; $('#inbox-chat').hidden = true; $('#inbox-list').hidden = false; }
    for (const k of ['agent', 'project', 'status', 'q']) { boardFilter[k] = ''; $(`#f-${k}`).value = ''; }
    paintStage();
    if (noServers() && $('.set-nav button[data-set="servidores"][aria-current="true"]')) setSettingsTopic('general');
    filesUi.setSpace(next);
    renderOrch();
    agentsUi.selected.clear();
    if (document.querySelector('#view-system')?.dataset.tab === 'agentes') renderAgentsCard();
  }
  const example = $('#new-form').description;
  example.dataset.sistemas ??= example.placeholder;
  example.placeholder = noServers() ? 'Ej.: Quiero una campaña para el lanzamiento del mes que viene. Dime a quién apuntar, en qué redes y con qué mensajes.' : example.dataset.sistemas;
  for (const n of document.querySelectorAll('#new-form [data-space]')) n.hidden = n.dataset.space !== state.space; // modos de trabajo propios de cada oficina
  const mode = $('#new-form').mode;
  if (mode.selectedOptions[0]?.closest('[hidden]')) { mode.value = 'read'; mode.dispatchEvent(new Event('change', { bubbles: true })); }
  renderSpacesCard();
}

async function setSpaces(patch, message) {
  const r = await apiPut('/api/spaces', patch);
  await refreshState();
  toast(`${message}${r.created?.length ? ` · ${r.created.length} agentes nuevos creados` : ''}`, false);
}
const useSpace = (id) => setSpaces({ active: id }, `${SPACES[id].icon} Oficina en modo ${SPACES[id].label}`);

/** Conmutador de la cabecera (solo si hay más de un modo encendido), con lo pendiente en el otro modo. */
function paintSpaceSwitch() {
  const box = $('#space-switch');
  const on = state.spaces?.enabled ?? [];
  box.hidden = on.length < 2;
  const items = attentionItems([...state.tasks.values()]);
  const rows = on.map((id) => [id, id === state.space, id === state.space ? 0 : items.filter((i) => spaceOfTask(i.task) === id).length]);
  renderIfChanged(box, rows, () => rows.map(([id, active, n]) => {
    const b = el('button', { type: 'button', title: SPACES[id].tagline, onclick: guard(() => (active ? null : useSpace(id))) }, `${SPACES[id].icon} ${SPACES[id].label}`, ...(n ? [el('span', { className: 'badge', textContent: String(n), title: `${n} pendiente(s) en este modo` })] : []));
    b.setAttribute('aria-pressed', String(active));
    return b;
  }));
}

/** Sistema → Ajustes: encender, apagar y elegir los modos de la oficina. */
function renderSpacesCard() {
  const s = state.spaces;
  const live = (id) => [...state.tasks.values()].filter((t) => spaceOfTask(t) === id && ['running', 'queued'].includes(t.status)).length;
  const counts = s ? Object.fromEntries(s.list.map((x) => [x.id, live(x.id)])) : null;
  renderIfChanged($('#spaces-list'), [s, counts], () => (s ? s.list.map((x) => {
    const active = s.active === x.id;
    const last = x.enabled && s.enabled.length === 1;
    const sw = switchBtn(x.enabled, last ? 'Es el único modo encendido: enciende otro antes de apagarlo' : x.enabled ? `Apagar el modo ${x.label}` : `Encender el modo ${x.label}`, async () => {
      if (x.enabled && counts[x.id] && !(await confirmDialog(`Apagar ${x.label}`, `Hay ${counts[x.id]} misión(es) de este modo en curso o en espera. Seguirán hasta terminar, pero no las verás hasta volver a encenderlo.`))) return;
      await setSpaces({ enabled: { [x.id]: !x.enabled } }, `Modo ${x.label} ${x.enabled ? 'apagado' : 'encendido'}`);
    });
    sw.disabled = last;
    sw.setAttribute('aria-label', `Modo ${x.label}`);
    const missing = x.id === 'marketing' && x.enabled ? s.missing.length : 0;
    return el('div', { className: `space-row${x.enabled ? '' : ' off'}${active ? ' active' : ''}` },
      el('span', { className: 'sp-icon', textContent: x.icon }),
      el('div', { className: 'sp-info' }, el('b', { textContent: x.label }), el('span', { className: 'muted', textContent: x.tagline }),
        el('span', { className: 'muted', textContent: [`${x.agents} agentes`, counts[x.id] && `${counts[x.id]} misión(es) en curso`, missing && `faltan ${missing} por crear`].filter(Boolean).join(' · ') })),
      ...(missing ? [el('button', { type: 'button', textContent: 'Crear los que faltan', title: `Crea en tu carpeta de agentes: ${s.missing.join(', ')}. No reemplaza ninguno tuyo.`, onclick: guard(async () => { const r = await post('/api/spaces/agents'); await refreshState(); toast(`${r.created.length} agentes creados`, false); }) })] : []),
      active ? el('span', { className: 'chip ok', textContent: 'En uso' }) : el('button', { type: 'button', textContent: 'Usar este modo', disabled: !x.enabled, onclick: guard(() => useSpace(x.id)) }),
      sw);
  }) : [el('p', { className: 'hint', textContent: 'El servidor en marcha es anterior a esta función: reinicia la oficina (pestaña Resumen → Reiniciar).' })]));
}

const settingsUi = createSettingsUi({ el, $, api, apiPut, post, toast, guard, confirmDialog, switchBtn, fmtSize, waitRestart, goto: (tab) => $(`[data-tab="${tab}"]`).click() });

// ---------- archivos entregados ----------
let filesRev = 0; // cambia cuando llegan o se quitan archivos: los paneles abiertos se vuelven a pintar
const filesUi = createFilesUi({
  el, $, api, toast, guard, confirmDialog, fmtSize, agentPortrait, renderResult,
  when: (ts) => parseTs(ts).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  openTask: (id) => openDrawer(id), spaces: () => Object.values(SPACES),
});
function filesChanged() {
  filesRev++; filesUi.forget();
  inbox.chatSig = ''; agentUi.sig.last = '';
  if (state.view === 'files') filesUi.refresh();
  render();
}

// ---------- datos en vivo ----------
let office;
async function refreshState() {
  const s = await api('/api/state');
  const provSig = JSON.stringify([s.providers ?? [], s.engines_off ?? []]);
  const provChanged = provSig !== JSON.stringify([state.providers, state.enginesOff ?? []]);
  state.enginesOff = s.engines_off ?? [];
  state.messages = s.messages ?? state.messages;
  state.servers = s.servers ?? state.servers ?? [];
  applySpaces(s.spaces, s.agents);
  Object.assign(state, { projects: s.projects, providers: s.providers ?? [], stats: s.stats, settings: s.settings, templates: s.templates, schedules: s.schedules, costs: s.costs });
  const spaceChanged = state.spaceDirty; state.spaceDirty = false;
  trackServer(s.office);
  const before = state.tasks;
  state.tasks = new Map(s.tasks.map((t) => [t.id, t]));
  if (state.booted) for (const t of s.tasks) handleTransition(before.get(t.id)?.status, t); // por si el WebSocket se perdió un cambio
  state.booted = true;
  if (!state.modelInfo) refreshModels();
  if ((provChanged || spaceChanged) && openTaskDialog) { fillSelects(); fillBoardTools(); } // un proveedor nuevo aparece en el selector sin recargar
  render();
}

/**
 * Aviso que se queda en pantalla hasta cerrarlo (a diferencia del toast, que se va solo).
 * `actions`: [[texto, fn]]. Devuelve el nodo para poder cerrarlo desde fuera.
 */
function notice({ icon = 'ℹ', title, lines = [], actions = [], kind = '' }) {
  const box = el('div', { className: `notice ${kind}`, role: 'status' });
  const close = () => { box.classList.add('out'); setTimeout(() => box.remove(), 200); };
  box.append(
    el('div', { className: 'n-head' }, el('b', { textContent: `${icon} ${title}` }), el('button', { className: 'n-x', type: 'button', textContent: '✕', title: 'Cerrar', ariaLabel: 'Cerrar notificación', onclick: close })),
    ...lines.filter(Boolean).map((l) => (typeof l === 'string' ? el('div', { className: 'n-line', textContent: l }) : l)),
    ...(actions.length ? [el('div', { className: 'n-act' }, ...actions.map(([t, fn, primary]) => el('button', { type: 'button', className: primary ? 'primary' : '', textContent: t, onclick: guard(async () => { if ((await fn()) !== false) close(); }) })))] : []));
  $('#notices').prepend(box);
  while ($('#notices').children.length > 4) $('#notices').lastElementChild.remove(); // como mucho 4 a la vez
  return box;
}

/** El despachador creó un agente nuevo para una misión: avisar en la web y, si diste permiso, también en Windows. */
function noticeAgentCreated({ agent, task, reason }) {
  const edits = /\b(Edit|Write)\b/.test(agent.tools ?? '');
  const perms = edits ? 'puede leer y editar archivos del proyecto' : 'solo lectura (no edita archivos)';
  const wantsDesktop = 'Notification' in window && Notification.permission === 'default';
  notice({
    icon: '🤖', kind: 'agent', title: 'Nuevo agente creado',
    lines: [
      el('div', { className: 'n-name' }, el('strong', { textContent: agent.name }), span(` — ${agent.description}`)),
      `Permisos: ${perms}.`,
      `Lo creó el despachador para la misión #${task.id} «${task.title}»${reason ? `: ${reason}` : ''}.`,
      'Se guardó en tu carpeta de agentes y ya puedes elegirlo en las misiones nuevas.',
    ],
    actions: [
      ['Ver misión', () => openDrawer(task.id), true],
      ...(wantsDesktop ? [['Avisarme también en Windows', async () => { await Notification.requestPermission(); return false; }]] : []),
    ],
  });
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try { new Notification('🤖 Nuevo agente creado', { body: `${agent.name}: ${agent.description}`, tag: `agent-${agent.name}` }); } catch { /* algunos navegadores no lo permiten fuera de un service worker */ }
  }
}

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'task') {
      const prevStatus = state.tasks.get(m.task.id)?.status;
      state.tasks.set(m.task.id, m.task);
      handleTransition(prevStatus, m.task);
      if (m.files) filesChanged();
      if (m.message) onMessage(m.message);
      if (m.event && state.open === m.task.id) logLine(m.event);
      if (m.event && state.agentLive === m.task.id) appendLine($('#a-log'), m.event, state.tasks.get(m.task.id));
      render();
    } else if (m.type === 'log') {
      pushLog(m.entry);
    } else if (m.type === 'queue') {
      if (state.stats) state.stats.paused = m.paused;
      if (state.system) state.system.queue.paused = m.paused;
      render();
    } else if (m.type === 'approval') {
      refreshApprovals();
    } else if (m.type === 'deleted') {
      state.tasks.delete(m.id);
      if (state.open === m.id) state.open = null;
      render();
    } else if (m.type === 'spaces') {
      refreshState().catch(() => {}); // cambiaste de modo en otra pestaña
    } else if (m.type === 'files') {
      filesChanged();
      settingsUi.media().catch(() => {}); // lo gastado hoy
    } else if (m.type === 'backups') {
      settingsUi.backups().catch(() => {});
    } else if (m.type === 'trash') {
      refreshTrash();
    } else if (m.type === 'telegram') {
      refreshTelegram().catch(() => {});
    } else if (m.type === 'vault') {
      refreshVault();
    } else if (m.type === 'agents-changed') {
      refreshState().then(renderAgentsCard).catch(() => {}); // importados desde esta u otra pestaña
    } else if (m.type === 'agent-created') {
      noticeAgentCreated(m);
      refreshState().then(renderAgentsCard).catch(() => {}); // el agente nuevo aparece ya en las listas
    }
  };
  ws.onclose = () => setTimeout(connect, 1500); // reconexión simple
}

// ---------- skins ----------
let appliedSkin = null;
let baseTitle = document.title;
let attnCount = 0;

function paintBadge(n) {
  attnCount = n;
  const b = $('#attn-badge');
  b.hidden = !n; b.textContent = String(n);
  document.title = n ? `(${n}) ${baseTitle}` : baseTitle;
}

function paintStage() {
  if (!appliedSkin) return;
  const stage = stageFor(appliedSkin, state.space);
  paintUi(stage.ui);
  document.documentElement.dataset.space = state.space;
  $('#brand').textContent = stage.title;
  baseTitle = `${stage.title} · Oficina Virtual`;
  paintBadge(attnCount);
  office?.setSkin(stage);
}

function applySkin(sk, choice, announce) {
  if (sk !== appliedSkin) {
    appliedSkin = sk;
    paintStage();
    renderOrch(); // el líder cambia con el mapa
    if (state.agentOpen) renderAgent(); // el nombre de la sala cambia con el skin
  }
  if (announce) toast(`Skin: ${choice === 'auto' ? `Auto (${sk.name})` : sk.name}`, false);
}

// ---------- avisos y bandeja de atención ----------
const alerts = createAlerts({
  skinId: () => appliedSkin?.id,
  onOpen: (t) => (t.kind === 'objective' ? openDrawer(t.id) : openAgent(t.agent)),
});
const notified = new Set();
const waitingTasks = new Map(); // misiones que esperan tu instrucción: id -> { key, reminders }
const WAIT_REMINDERS = 2;

function handleTransition(prevStatus, task) {
  const ev = transition(prevStatus, task);
  if (!ev) return;
  const key = `${task.id}:${task.status}:${task.finished_at}`;
  if (notified.has(key)) return; // el WebSocket y el refresco periódico pueden ver el mismo cambio
  notified.add(key);
  if (ev.kind === 'question') { // la misión espera tu instrucción: suena siempre (salvo que lo apagues) y te lo recuerda
    if (alerts.waiting({ task, onClick: () => openDrawer(task.id) })) waitingTasks.set(task.id, { key, reminders: 0 });
    else alerts.fire(ev);
    if (!document.hidden) toast(`💬 ${KIND_LABEL.question}: #${task.id} ${task.title}`, false);
    return;
  }
  if (alerts.fire(ev) && !document.hidden) toast(`${KIND_LABEL[ev.kind]}: #${task.id} ${task.title}`, ev.kind === 'failed');
}

// Recordatorio: si sigue esperando tu instrucción, vuelve a sonar a los 3 y a los 6 minutos (no más, para no molestar).
setInterval(() => {
  for (const [id, w] of waitingTasks) {
    const t = state.tasks.get(id);
    if (!t || `${t.id}:${t.status}:${t.finished_at}` !== w.key || w.reminders >= WAIT_REMINDERS) { waitingTasks.delete(id); continue; } // ya respondiste, cambió o se acabaron los recordatorios
    w.reminders++;
    alerts.waiting({ task: t, reminder: true, onClick: () => openDrawer(id) });
    if (!document.hidden) toast(`💬 Sigue esperando tu instrucción: #${t.id} ${t.title}`, false);
  }
}, 3 * 60_000);

function setupAlerts() {
  const bell = $('#alerts-btn');
  const paint = () => { bell.setAttribute('aria-pressed', String(alerts.enabled)); bell.textContent = alerts.enabled ? '🔔 Avisos: sí' : '🔕 Avisos: no'; };
  bell.onclick = async () => {
    const on = alerts.setEnabled(!alerts.enabled);
    paint(); // el botón cambia ya; el permiso del navegador puede tardar en contestarse
    if (!on) return toast('Avisos desactivados', false);
    toast('Avisos activados con sonido', false);
    const perm = await alerts.ensurePermission();
    if (perm === 'granted') toast('Avisos activados: sonido y notificaciones del navegador', false);
    else if (perm !== 'default') toast('Las notificaciones del navegador no están permitidas: solo sonará (puedes habilitarlas en el candado de la barra de direcciones)', false);
  };
  paint();
  const waitBtn = $('#waiting-btn');
  const paintWait = () => { waitBtn.setAttribute('aria-pressed', String(alerts.waitingEnabled)); waitBtn.textContent = alerts.waitingEnabled ? '💬 Espera tu instrucción: suena' : '💬 Espera tu instrucción: en silencio'; };
  waitBtn.onclick = () => { const on = alerts.setWaitingEnabled(!alerts.waitingEnabled); paintWait(); toast(on ? 'Sonará cuando una misión espere tu instrucción' : 'Ya no sonará cuando una misión espere tu instrucción (seguirá en Atención)', false); };
  paintWait();
  document.addEventListener('pointerdown', () => alerts.unlock(), { once: true }); // el audio necesita un gesto antes de poder sonar
  let testing = false;
  $('#sound-test').onclick = async () => {
    if (testing) return;
    testing = true;
    try {
      for (const [kind, what] of Object.entries(SOUNDS)) {
        toast(`🔊 ${KIND_LABEL[kind] ?? kind}: ${what}`, false);
        alerts.preview(kind);
        await new Promise((r) => setTimeout(r, 1400));
      }
    } finally { testing = false; }
  };
}

const attn = { selected: new Set(), dirty: false };
$('#attention-list').addEventListener('focusout', () => setTimeout(() => { if (attn.dirty && !$('#attention-list').contains(document.activeElement)) renderAttention(); }));
const GROUPS = [['question', 'Te hacen una pregunta'], ['failed', 'Fallidas'], ['plan', 'Planes por lanzar'], ['review', 'Por revisar']];
const since = (ts) => { if (!ts) return ''; const m = Math.max(0, Math.round((Date.now() - parseTs(ts)) / 60000)); return m < 1 ? 'hace un momento' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`; };

function renderAttention(items = attentionItems(myTasks())) {
  const box = $('#attention-list');
  if (box.contains(document.activeElement) && document.activeElement.matches('textarea')) { attn.dirty = true; return; } // no pisar lo que se está escribiendo
  attn.dirty = false;
  for (const id of [...attn.selected]) if (!items.some((i) => i.task.id === id)) attn.selected.delete(id);
  const parts = [];
  for (const [kind, label] of GROUPS) {
    const group = items.filter((i) => i.kind === kind);
    if (!group.length) continue;
    parts.push(el('h3', { className: `attn-group ${kind}`, textContent: `${label} (${group.length})` }), ...group.map(attnCard));
  }
  box.replaceChildren(...(parts.length ? parts : [el('div', { className: 'attn-empty', textContent: 'Nada pendiente: todos tus agentes están al día.' })]));
  renderBulk(items);
}

function renderBulk(items) {
  const sel = items.filter((i) => attn.selected.has(i.task.id));
  const approvable = sel.filter((i) => i.kind === 'review' || i.kind === 'question');
  const retryable = sel.filter((i) => i.kind === 'failed');
  const all = el('button', { type: 'button', textContent: 'Seleccionar por revisar', disabled: !items.some((i) => i.kind === 'review') });
  all.onclick = () => { for (const i of items) if (i.kind === 'review') attn.selected.add(i.task.id); renderAttention(); };
  const approve = el('button', { type: 'button', className: 'primary', textContent: `Aprobar (${approvable.length})`, disabled: !approvable.length });
  approve.onclick = guard(async () => {
    for (const i of approvable) await api(`/api/tasks/${i.task.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
    attn.selected.clear();
    toast(`${approvable.length} misión(es) aprobada(s)`, false);
  });
  const retry = el('button', { type: 'button', textContent: `Reintentar (${retryable.length})`, disabled: !retryable.length });
  retry.onclick = guard(async () => {
    for (const i of retryable) await withConfirm(`/api/tasks/${i.task.id}/run`, `«${i.task.title}» puede editar archivos de tu proyecto. ¿Permitirlo?`);
    attn.selected.clear();
  });
  $('#attn-bulk').replaceChildren(all, approve, retry);
}

function attnCard({ kind, task: t }) {
  const card = el('article', { className: `attn ${kind}` });
  const head = el('div', { className: 'attn-head' });
  if (kind !== 'plan') {
    const cb = el('input', { type: 'checkbox', checked: attn.selected.has(t.id) });
    cb.setAttribute('aria-label', `Seleccionar #${t.id}`);
    cb.onchange = () => { cb.checked ? attn.selected.add(t.id) : attn.selected.delete(t.id); renderBulk(attentionItems(myTasks())); };
    head.append(cb);
  }
  head.append(el('strong', { textContent: `#${t.id} ${t.title}` }));
  const meta = el('div', { className: 'attn-meta', textContent: [t.schedule_id && '⏱ Rutina', t.kind === 'objective' ? coordName(t) : t.agent, t.project || 'sin proyecto', t.engine, since(t.finished_at ?? t.updated_at), t.review_of && `revisión de #${t.review_of}`, t.change_state === 'pending' && '✎ cambios por aplicar'].filter(Boolean).join(' · ') });
  const pending = kind === 'plan' ? children(t.id).filter((k) => ['backlog', 'failed'].includes(k.status)).length : 0;
  const text = kind === 'failed' ? (t.error || 'Falló sin detalle') : kind === 'plan' ? `${pending} paso(s) pendientes de lanzar` : (t.result || '');
  const body = text ? el('div', { className: `attn-body${kind === 'failed' ? ' err' : ''}`, textContent: text.length > 1500 ? text.slice(-1500) : text }) : null; // de una pregunta importa el final
  const act = el('div', { className: 'attn-actions' });
  const open = el('button', { type: 'button', textContent: kind === 'plan' ? 'Abrir plan' : 'Abrir' });
  open.onclick = () => openDrawer(t.id);
  if (kind === 'failed') {
    const retry = el('button', { type: 'button', className: 'primary', textContent: 'Reintentar' });
    retry.onclick = guard(() => withConfirm(`/api/tasks/${t.id}/run`, 'Esta misión puede editar archivos de tu proyecto o actuar sobre un servidor (lo fuerte te lo preguntará antes). ¿Permitirlo?'));
    const hangar = el('button', { type: 'button', textContent: 'Al Hangar' });
    hangar.onclick = guard(() => api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'backlog' }) }));
    act.append(retry, hangar, open);
  } else if (kind === 'plan') {
    act.append(open);
  } else {
    const ok = el('button', { type: 'button', textContent: 'Aprobar ✓' });
    ok.onclick = guard(() => api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) }));
    act.append(ok, open);
  }
  card.append(head, meta, ...(body ? [body] : []), act);
  if (kind === 'review' || kind === 'question') card.append(replyForm(t));
  return card;
}

// ---------- bandeja tipo chat (vista Oficina): lo que necesita tu atención, sin salir del mapa ----------
const INBOX_KEY = 'oficina.inbox';
const inbox = { filter: 'all', open: null, sig: '', chatSig: '', seen: new Set(), collapsed: false, dirty: false };
try { const s = JSON.parse(localStorage.getItem(INBOX_KEY) ?? '{}'); inbox.collapsed = !!s.collapsed; inbox.seen = new Set(s.seen ?? []); } catch { /* sin almacenamiento: vale esta sesión */ }
const saveInbox = () => { try { localStorage.setItem(INBOX_KEY, JSON.stringify({ collapsed: inbox.collapsed, seen: [...inbox.seen].slice(-300) })); } catch { /* sin almacenamiento */ } };
const INBOX_ORDER = { question: 0, failed: 1, plan: 2, review: 3 };

function setupInbox() {
  const aside = $('#inbox');
  const paintCollapsed = () => { aside.classList.toggle('collapsed', inbox.collapsed); $('#inbox-toggle').setAttribute('aria-expanded', String(!inbox.collapsed)); requestAnimationFrame(fitOffice); };
  $('#inbox-toggle').onclick = () => { inbox.collapsed = !inbox.collapsed; inbox.sig = ''; inbox.chatSig = ''; saveInbox(); paintCollapsed(); render(); };
  for (const b of document.querySelectorAll('.inbox-filters button')) {
    b.onclick = () => {
      inbox.filter = b.dataset.f;
      for (const x of document.querySelectorAll('.inbox-filters button')) x.setAttribute('aria-pressed', String(x === b));
      inbox.sig = ''; closeInboxChat();
    };
  }
  aside.addEventListener('focusout', () => { if (inbox.dirty) setTimeout(() => { if (!aside.contains(document.activeElement)) render(); }, 0); });
  paintCollapsed();
}

function closeInboxChat() { inbox.open = null; inbox.chatSig = ''; inbox.sig = ''; $('#inbox-chat').hidden = true; $('#inbox-list').hidden = false; render(); }

function renderInbox(items) {
  const aside = $('#inbox');
  const count = $('#inbox-count');
  count.hidden = !items.length; count.textContent = String(items.length);
  if (inbox.collapsed) return;
  if (aside.contains(document.activeElement) && document.activeElement.matches('textarea')) { inbox.dirty = true; return; } // no pisar lo que escribes
  inbox.dirty = false;
  const q = items.filter((i) => i.kind === 'question').length;
  $('#inbox-sub').textContent = items.length ? `${items.length} pendiente${items.length === 1 ? '' : 's'}${q ? ` · ${q} pregunta${q === 1 ? '' : 's'}` : ''}` : 'al día';
  if (inbox.open) { renderInboxChat(); return; }
  const shown = items.filter((i) => inbox.filter === 'all' || i.kind === inbox.filter)
    .sort((a, b) => INBOX_ORDER[a.kind] - INBOX_ORDER[b.kind] || String(b.task.finished_at ?? b.task.updated_at).localeCompare(String(a.task.finished_at ?? a.task.updated_at)));
  const sig = JSON.stringify(shown.map((i) => [i.kind, seenKey(i.task), inbox.seen.has(seenKey(i.task))]));
  const list = $('#inbox-list');
  if (sig === inbox.sig) { for (const tm of list.querySelectorAll('time')) tm.textContent = since(tm.dataset.ts); return; }
  inbox.sig = sig;
  if (!shown.length) { list.replaceChildren(el('div', { className: 'ib-empty', textContent: items.length ? 'Nada en este filtro.' : 'Nada pendiente: todos tus agentes están al día. ✨' })); return; }
  list.replaceChildren(...shown.map(({ kind, task: t }) => {
    const who = t.kind === 'objective' ? coordName(t) : t.agent;
    const pending = kind === 'plan' ? children(t.id).filter((k) => ['backlog', 'failed'].includes(k.status)).length : 0;
    const ts = t.finished_at ?? t.updated_at ?? '';
    const avatar = el('span', { className: 'ib-avatar' }, agentPortrait(who), el('span', { className: 'k', textContent: INBOX_KIND[kind].icon }));
    avatar.setAttribute('aria-hidden', 'true');
    const time = el('time', { textContent: since(ts) });
    time.dataset.ts = ts;
    const row = el('button', { type: 'button', className: `ib-item ${kind}${inbox.seen.has(seenKey(t)) ? '' : ' unread'}`, title: `${INBOX_KIND[kind].label} · #${t.id} ${t.title}` },
      avatar,
      el('span', { className: 'ib-main' },
        el('span', { className: 'ib-top' }, el('strong', { textContent: who }), time),
        el('span', { className: 'ib-title', textContent: `${INBOX_KIND[kind].label} · #${t.id} ${t.title}` }),
        el('span', { className: 'ib-prev', textContent: inboxPreview(kind, t, pending) })));
    row.setAttribute('role', 'listitem');
    row.onclick = () => (kind === 'plan' ? openDrawer(t.id) : openInboxChat(t.id));
    return row;
  }));
}

function openInboxChat(id) {
  inbox.open = id; inbox.chatSig = '';
  const t = state.tasks.get(id);
  if (t) { inbox.seen.add(seenKey(t)); saveInbox(); }
  $('#inbox-list').hidden = true; $('#inbox-chat').hidden = false;
  renderInboxChat();
}

async function renderInboxChat() {
  const box = $('#inbox-chat');
  const t = state.tasks.get(inbox.open);
  if (!t) { closeInboxChat(); return; }
  const sig = `${t.id}:${t.status}:${t.updated_at}:${t.change_state}`;
  if (sig === inbox.chatSig) return;
  inbox.chatSig = sig;
  if (['review', 'done', 'failed'].includes(t.status)) { inbox.seen.add(seenKey(t)); saveInbox(); }
  let events = [];
  const [evs, files] = await Promise.all([api(`/api/tasks/${t.id}/events`).catch(() => []), filesUi.filesOf(t)]); // sin historial: se muestra lo que hay
  events = evs;
  if (inbox.open !== t.id || inbox.chatSig !== sig) return; // cambió mientras cargaba
  const who = t.kind === 'objective' ? coordName(t) : t.agent;
  const back = el('button', { type: 'button', textContent: '←', title: 'Volver a la bandeja' });
  back.setAttribute('aria-label', 'Volver a la bandeja');
  back.onclick = closeInboxChat;
  const full = el('button', { type: 'button', textContent: '⤢', title: 'Abrir la misión completa (cambios, adjuntos, opciones)' });
  full.setAttribute('aria-label', 'Abrir la misión completa');
  full.onclick = () => openDrawer(t.id);
  const head = el('div', { className: 'ic-head' }, back, agentPortrait(who),
    el('div', { className: 'ic-who' }, el('strong', { textContent: `${who} · #${t.id}` }), el('span', { className: 'muted', textContent: `${t.title} · ${STATUS_ES[t.status] ?? t.status}${t.change_state === 'pending' ? ' · ✎ cambios por aplicar' : ''}` })),
    full);
  const thread = el('div', { className: 'ic-thread' });
  thread.setAttribute('role', 'log');
  thread.setAttribute('aria-label', `Conversación con ${who}`);
  const talk = chatThread(t, events);
  const given = filesByAnswer(t.kind === 'objective' ? files.map((f) => ({ ...f, turn: Infinity })) : files, talk.filter((b) => b.who === 'agent').length);
  let answer = 0;
  for (const b of talk) {
    const long = b.text.length > 600; // las respuestas largas se pliegan: «Ver todo» las abre dentro de la burbuja
    const bubble = el('div', { className: `bubble ${b.who}${long ? ' long' : ''}` },
      ...(b.first ? [el('span', { className: 'tag', textContent: 'instrucciones' })] : []),
      // lo que escribe el agente llega en Markdown; tus mensajes se muestran tal cual los escribiste
      b.who === 'agent' ? renderResult(el('div', { className: 'b-text' }), b.text) : el('div', { className: 'b-text', textContent: b.text }));
    if (long) {
      const more = el('button', { type: 'button', className: 'b-more', textContent: 'Ver todo ▾' });
      more.setAttribute('aria-expanded', 'false');
      more.onclick = () => {
        const open = bubble.classList.toggle('open');
        more.textContent = open ? 'Ver menos ▴' : 'Ver todo ▾';
        more.setAttribute('aria-expanded', String(open));
      };
      bubble.append(more);
    }
    thread.append(bubble);
    if (b.who === 'agent') { const mine = given[answer]; given[answer++] = []; if (mine?.length) thread.append(filesUi.strip(mine)); } // los archivos van justo debajo de la respuesta que los trajo
  }
  const rest = given.flat();
  if (rest.length) thread.append(filesUi.strip(rest));
  const act = el('div', { className: 'ic-actions' });
  if (t.status === 'failed') {
    const retry = el('button', { type: 'button', className: 'primary', textContent: 'Reintentar' });
    retry.onclick = guard(() => withConfirm(`/api/tasks/${t.id}/run`, 'Esta misión puede editar archivos de tu proyecto o actuar sobre un servidor (lo fuerte te lo preguntará antes). ¿Permitirlo?'));
    act.append(retry);
  } else if (t.status === 'review') {
    const ok = el('button', { type: 'button', textContent: 'Aprobar ✓', title: 'Darla por terminada' });
    ok.onclick = guard(async () => { await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) }); toast(`#${t.id} aprobada`, false); closeInboxChat(); });
    act.append(ok);
  }
  if (t.change_state === 'pending') {
    const ch = el('button', { type: 'button', textContent: 'Ver cambios', title: 'Revisa y aplica los cambios en la misión completa' });
    ch.onclick = () => openDrawer(t.id);
    act.append(ch);
  }
  const reply = ['review', 'failed', 'done'].includes(t.status) ? el('div', { className: 'ic-reply' }, replyForm(t)) : null;
  const ta = reply?.querySelector('textarea');
  if (ta) { ta.rows = 2; ta.placeholder = 'Responde al agente… (Enter envía · Shift+Enter nueva línea)'; }
  box.replaceChildren(head, thread, ...(act.childElementCount ? [act] : []), ...(reply ? [reply] : []));
  thread.scrollTop = thread.scrollHeight;
}

office = createOffice($('#office'), {
  onSelectAgent: (name) => openAgent(name),
  onSelectLeader: () => openTeamDialog(),
});
initAgentPortraits(() => state.agentOpen);
setupSkins(applySkin);
setupAlerts();
setupInbox();
filesUi.setup();
await refreshState();
setupForms();
showView('office');
office.start();
connect();
// Tarea que llega de una reunión (botón 🤖): abre «Nueva misión» ya escrita; no se crea nada hasta que la confirmes.
if (location.hash.startsWith('#mision=')) {
  try {
    const { description } = JSON.parse(decodeURIComponent(location.hash.slice(8)));
    openTaskDialog((f) => { f.description.value = String(description ?? ''); state.syncHint(f); f.agent.value = 'auto'; updateWho(true); syncAdvSummary(); });
  } catch { toast('No se pudo leer la tarea de la reunión'); }
  history.replaceState(null, '', location.pathname + location.search); // al recargar no se vuelve a abrir
}
setInterval(() => refreshState().catch(() => {}), 5000);
setInterval(() => refreshModels(), 10_000); // la cabecera muestra si LM Studio está activo, en cualquier vista
window.__office = { state, office }; // depuración desde la consola
