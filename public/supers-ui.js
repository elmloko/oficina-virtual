// Constructor de super agentes (Sistema → Super agentes): plantillas, buscador de personalidades, vista previa y tarjetas.
import { groupBySpace, spaceTabs, SPACE_TITLES } from './agents-view.js';
import { COSTUME_NAMES, COLORS, getSuperSprite } from './super-look.js';

export const TEMPLATES = [
  { icon: '💻', label: 'Desarrollo', name: 'desarrollo', theme: 'Desarrollo de funcionalidades de extremo a extremo', sources: ['backend', 'frontend', 'dba', 'tester'], costume: 'pilot', color: '#4a8ae8' },
  { icon: '🏗️', label: 'Infraestructura', name: 'infraestructura', theme: 'Servidores, nube y redes', sources: ['cloud', 'iac', 'netsec', 'windows-admin'], costume: 'astromech', color: '#ff9a3c' },
  { icon: '📈', label: 'Monitoreo', name: 'monitoreo', theme: 'Logs, alertas, rendimiento y costos', sources: ['sre', 'performance', 'cost-optimizer'], costume: 'scout', color: '#4ab868' },
  { icon: '📝', label: 'Documentos', name: 'documentos', theme: 'Documentación e informes', sources: ['docs', 'reporter', 'translator'], costume: 'protocol', color: '#e8c84a' },
  { icon: '🔎', label: 'Consultas', name: 'consultas', theme: 'Responder consultas e investigar', sources: ['researcher', 'analyst', 'summarizer'], costume: 'sage', color: '#8a68e0', readonly: true },
  { icon: '🚀', label: 'DevOps', name: 'devops-pro', theme: 'CI/CD, contenedores y despliegues', sources: ['devops', 'cicd', 'k8s'], costume: 'trooper', color: '#e0553a' },
];
/** Plantillas del modo marketing. */
export const MARKETING_TEMPLATES = [
  { icon: '📣', label: 'Campañas', name: 'campanas', theme: 'Campañas de principio a fin', sources: ['estratega-marketing', 'publicidad', 'analista-marketing'], costume: 'officer', color: '#ff9a3c' },
  { icon: '📱', label: 'Redes y contenido', name: 'redes-contenido', theme: 'Contenido y redes sociales', sources: ['contenido', 'redes-sociales', 'community-manager', 'seo'], costume: 'scout', color: '#3ac8c0' },
  { icon: '🎨', label: 'Estudio creativo', name: 'estudio-creativo', theme: 'Imágenes, guiones y video', sources: ['creador-imagenes', 'creador-videos', 'guionista', 'brand'], costume: 'sage', color: '#d85aa8' },
  { icon: '🎯', label: 'Anuncios pagados', name: 'anuncios-pagados', theme: 'Publicidad en todas las plataformas', sources: ['google-ads', 'meta-ads', 'tiktok-ads', 'remarketing'], costume: 'officer', color: '#ff6b5a' },
  { icon: '🚀', label: 'Lanzamiento', name: 'lanzamiento', theme: 'Lanzar un producto', sources: ['lanzamientos', 'relaciones-publicas', 'promociones', 'copy-ventas'], costume: 'scout', color: '#ffc94a' },
  { icon: '🔎', label: 'Mercado y medición', name: 'mercado-medicion', theme: 'Cliente, competencia y resultados', sources: ['investigador-mercado', 'competencia', 'cliente-ideal', 'medicion-web'], costume: 'sage', color: '#7cc4ff' },
];
export const TONES = { '': 'Normal', directo: 'Directo', didactico: 'Didáctico', estricto: 'Estricto', creativo: 'Creativo' };
const MAX = 8;
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const blank = () => ({ name: '', theme: '', description: '', focus: '', sources: [], costume: '', color: '', tone: '', readonly: false });

/** deps: { el, $, api, toast, confirmDialog, getData, onChange(data), giveTask(name), teamTask(), openAgent(name), stats(name), usable(name), spaceTitle(name), canEditTools, skin() } */
export function createSupersUi(deps) {
  const { el, $ } = deps;
  let draft = blank();
  let editing = null;
  let query = '';
  let view = ''; // '' = agentes de los dos modos
  let open = false; // el constructor solo se ve al crear o editar; sin super agentes, siempre
  const form = () => $('#sup-form');
  const field = (n) => form().elements[n];

  const portrait = (s, cls) => {
    const c = el('canvas', { width: 16, height: 22, className: cls });
    c.getContext('2d').drawImage(getSuperSprite(s, undefined, deps.skin()), 0, 0);
    return c;
  };
  const pressed = (b, on) => { b.setAttribute('aria-pressed', String(on)); return b; };
  const button = (cls, text, onclick, props = {}) => { const b = el('button', { type: 'button', className: cls, textContent: text, ...props }); b.onclick = onclick; return b; };

  /** Vuelca el borrador a los campos (al usar una plantilla, editar o limpiar). */
  function load(next, editName = null) {
    draft = { ...blank(), ...next, sources: [...(next.sources ?? [])] };
    editing = editName;
    for (const n of ['name', 'theme', 'description', 'focus']) field(n).value = draft[n];
    field('readonly').checked = draft.readonly;
    field('name').readOnly = !!editing;
    form().querySelector('.form-error').textContent = '';
    render();
  }

  /** Abre el constructor con lo que se le pase y lo lleva a la vista. */
  function build(next, editName = null) {
    open = true;
    load(next, editName);
    $('#sup-builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function close() { open = false; load(blank()); }

  function toggleSource(name) {
    const i = draft.sources.indexOf(name);
    if (i >= 0) draft.sources.splice(i, 1);
    else if (draft.sources.length >= MAX) return deps.toast(`Como máximo ${MAX} personalidades`);
    else draft.sources.push(name);
    renderPick(); renderPreview();
  }

  function renderTemplates(d) {
    const have = new Set(d.agents.map((a) => a.name));
    $('#sup-templates').replaceChildren(
      ...(deps.space() === 'marketing' ? MARKETING_TEMPLATES : TEMPLATES).map((t) => ({ ...t, sources: t.sources.filter((s) => have.has(s)) })).filter((t) => t.sources.length >= 2).map((t) => {
        const taken = d.supers.some((s) => s.name === t.name);
        return button('sup-tpl', `${t.icon} ${t.label}`, () => load({ ...t, name: taken ? `${t.name}-2` : t.name }), { title: `Junta: ${t.sources.join(', ')}` });
      }),
      button('sup-tpl', '✨ En blanco', () => load(blank())),
    );
  }

  function renderPick() {
    const d = deps.getData();
    const q = query.trim().toLowerCase();
    const list = d.agents.filter((a) => a.name !== editing && a.name !== draft.name && (!q || `${a.name} ${a.description}`.toLowerCase().includes(q)));
    $('#sup-chosen').replaceChildren(el('b', { textContent: `${draft.sources.length}/${MAX}` }),
      ...(draft.sources.length ? draft.sources.map((n) => button('sup-chip on', `${n} ✕`, () => toggleSource(n), { title: `Quitar ${n}` })) : [el('span', { className: 'muted', textContent: 'Elige al menos 2 personalidades' })]));
    $('#sup-spaces').replaceChildren(...spaceTabs(el, list, view, (id) => { view = id; $('#sup-pick').scrollTop = 0; renderPick(); }));
    const sections = groupBySpace(list, { active: deps.space(), view });
    $('#sup-pick').replaceChildren(...sections.flatMap((s) => [el('h4', { className: 'ag-space-title', textContent: s.title }), ...s.groups.map(({ dept, agents }) => {
      const title = el('h4', { textContent: dept.label });
      title.style.color = dept.color;
      return el('div', { className: 'sup-group' }, title, el('div', { className: 'sup-chips' }, ...agents.map((a) => pressed(button('sup-chip', a.name, () => toggleSource(a.name), { title: a.description }), draft.sources.includes(a.name)))));
    })]));
    if (!sections.length) $('#sup-pick').replaceChildren(el('div', { className: 'muted', textContent: 'Ningún agente coincide con la búsqueda.' }));
  }

  function renderLook() {
    const pick = (key, value) => () => { draft[key] = value; renderLook(); renderPreview(); };
    $('#sup-costumes').replaceChildren(
      pressed(button('sup-costume', 'Auto', pick('costume', ''), { title: 'El traje de su departamento' }), !draft.costume),
      ...Object.entries(COSTUME_NAMES).map(([id, label]) => {
        const b = pressed(button('sup-costume', '', pick('costume', id), { title: label, ariaLabel: label }), draft.costume === id);
        b.append(portrait({ name: draft.name, costume: id, color: draft.color }, 'sup-mini'));
        return b;
      }));
    $('#sup-colors').replaceChildren(
      pressed(button('sup-color none', '∅', pick('color', ''), { title: 'Color original' }), !draft.color),
      ...COLORS.map((c) => { const b = pressed(button('sup-color', '', pick('color', c), { ariaLabel: `Color ${c}` }), draft.color === c); b.style.background = c; return b; }));
    $('#sup-tones').replaceChildren(...Object.entries(TONES).map(([id, label]) => pressed(button('sup-chip', label, pick('tone', id)), draft.tone === id)));
  }

  /** Mismo criterio que el servidor: el modo activo, salvo que todas las personalidades sean del otro. Al editar no cambia. */
  function worksIn(d) {
    if (editing) return deps.spaceTitle(editing);
    const from = d.agents.filter((a) => draft.sources.includes(a.name)).map((a) => a.spaces ?? [deps.space()]);
    return SPACE_TITLES[!from.length || from.some((s) => s.includes(deps.space())) ? deps.space() : from[0][0]];
  }

  function renderPreview() {
    const d = deps.getData();
    const tools = d.agents.filter((a) => draft.sources.includes(a.name)).map((a) => a.tools);
    const edits = !draft.readonly && tools.some((t) => deps.canEditTools(t));
    $('#sup-preview').replaceChildren(portrait(draft, 'sup-big'),
      el('b', { textContent: draft.name || slug(draft.theme) || 'nuevo-super-agente' }),
      el('span', { textContent: draft.theme || 'Sin tema todavía' }),
      el('span', { className: `sup-perm${edits ? ' edit' : ''}`, textContent: edits ? '✎ Puede editar archivos' : '👁 Solo lectura' }),
      el('span', { className: 'muted', textContent: `Trabajará en ${worksIn(d)}` }),
      el('span', { className: 'muted', textContent: draft.sources.length ? draft.sources.join(' + ') : 'Sin personalidades' }));
    $('#sup-save').textContent = editing ? 'Guardar cambios' : 'Crear super agente';
    $('#sup-cancel').textContent = editing ? 'Cancelar edición' : 'Cerrar';
    $('#sup-cancel').hidden = !editing && !mine(d).length;
  }

  /** Los del modo activo van primero y son los que forman equipo en él. */
  const mine = (d) => d.supers.filter((s) => deps.usable(s.name));

  function renderList(d) {
    $('#sup-count').textContent = `(${d.supers.length})`;
    $('#sup-builder').hidden = !open && mine(d).length > 0;
    $('#sup-new').hidden = !$('#sup-builder').hidden;
    $('#sup-team').hidden = !mine(d).length;
    $('#sup-list').replaceChildren(...(d.supers.length ? [...mine(d), ...d.supers.filter((s) => !deps.usable(s.name))].map((s) => {
      const del = button('danger', 'Borrar', async () => {
        if (!(await deps.confirmDialog('Borrar super agente', `Se borrará «${s.name}» de tu carpeta de agentes. Los agentes que lo componen no se tocan.`))) return;
        try {
          deps.onChange(await deps.api(`/api/orchestration/supers/${s.name}`, { method: 'DELETE' }));
          if (editing === s.name) close();
          deps.toast(`${s.name} borrado`, false);
        } catch (e) { deps.toast(e.message); }
      });
      return el('article', { className: 'sup-card' }, portrait(s, 'sup-avatar'),
        el('div', { className: 'sup-card-body' }, button('ag-name', s.name, () => deps.openAgent(s.name), { title: 'Ver sus misiones' }), el('span', { textContent: s.theme }),
          el('span', { className: 'muted', textContent: `${deps.spaceTitle(s.name)} · ${deps.stats(s.name)}` }),
          el('div', { className: 'sup-chips' }, ...s.sources.map((n) => el('span', { className: 'sup-tag', textContent: n }))),
          el('span', { className: `sup-perm${deps.canEditTools(s.tools) ? ' edit' : ''}`, textContent: deps.canEditTools(s.tools) ? '✎ puede editar' : '👁 solo lectura' })),
        el('div', { className: 'sup-card-actions' },
          button('primary', '▶ Dar misión', () => deps.giveTask(s.name)),
          button('', 'Editar', () => build({ ...s, description: s.description.startsWith('Super agente de ') ? '' : s.description }, s.name)),
          button('', 'Duplicar', () => { build({ ...s, name: `${s.name}-copia` }); field('name').focus({ preventScroll: true }); }),
          del));
    }) : [el('div', { className: 'empty', textContent: 'Aún no tienes super agentes. Pulsa una plantilla y luego «Crear super agente».' })]));
  }

  function render() {
    const d = deps.getData();
    if (!d) return;
    renderTemplates(d); renderPick(); renderLook(); renderPreview(); renderList(d);
  }

  function setup() {
    const f = form();
    for (const n of ['name', 'theme', 'description', 'focus']) field(n).addEventListener('input', () => { draft[n] = field(n).value; if (n === 'name' || n === 'theme') renderPreview(); });
    field('readonly').onchange = () => { draft.readonly = field('readonly').checked; renderPreview(); };
    $('#sup-search').addEventListener('input', (e) => { query = e.target.value; renderPick(); });
    $('#sup-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    $('#sup-cancel').onclick = close;
    $('#sup-new').onclick = () => build(blank());
    $('#sup-team').onclick = () => deps.teamTask();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const err = f.querySelector('.form-error'); err.textContent = '';
      const name = (draft.name.trim() || slug(draft.theme));
      if (draft.sources.length < 2) { err.textContent = 'Elige al menos 2 personalidades'; return; }
      try {
        const path = editing ? `/api/orchestration/supers/${editing}` : '/api/orchestration/supers';
        deps.onChange(await deps.api(path, { method: editing ? 'PUT' : 'POST', body: JSON.stringify({ ...draft, name }) }));
        deps.toast(`Super agente «${name}» ${editing ? 'actualizado' : 'creado'}`, false);
        close();
      } catch (x) { err.textContent = x.message; }
    };
  }

  /** Desde Sistema → Agentes: un super agente nuevo con los que marcaste. */
  const compose = (sources) => build({ ...blank(), sources });

  return { setup, render, compose };
}
