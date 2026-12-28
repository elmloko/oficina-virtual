// Tarjetas de Sistema → Ajustes: «Imágenes y videos con IA» y «Copias de seguridad».
const usd = (n) => `$${n.toFixed(n && n < 0.1 ? 3 : 2)}`;
const OLD = 'El servidor en marcha es anterior a esta función: reinicia la oficina (pestaña Resumen → Reiniciar).';

/** deps: { el, $, api, apiPut, post, toast, guard, confirmDialog, switchBtn, fmtSize, goto(tab), waitRestart(mensaje) } */
export function createSettingsUi(deps) {
  const { el, $, api, apiPut, post, toast, guard, confirmDialog, switchBtn } = deps;
  const button = (text, fn, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick: guard(fn) });
  const row = (icon, title, text, ...acts) => el('div', { className: 'space-row' }, el('span', { className: 'sp-icon', textContent: icon }),
    el('div', { className: 'sp-info' }, el('b', { textContent: title }), el('span', { className: 'muted', textContent: text })), ...acts);
  const toggle = (on, label, fn) => { const b = switchBtn(on, label, fn); b.setAttribute('aria-label', label); b.setAttribute('aria-checked', String(on)); return b; };
  const load = async (box, path) => { try { return await api(path); } catch (e) { box.replaceChildren(el('p', { className: 'hint', textContent: e.status === 404 ? OLD : e.message })); return null; } };

  // ---------- imágenes y videos ----------
  async function media(status) {
    const box = $('#media-box');
    const s = status ?? await load(box, '/api/media');
    if (!s) return;
    const save = async (patch) => media(await apiPut('/api/media', patch));
    if (!s.configured) {
      return box.replaceChildren(row('🔑', 'Falta la clave de OpenRouter', 'Créala en openrouter.ai/keys y ponla en Motores y modelos. Con esa sola clave funcionan imágenes y videos.', button('Ir a Motores', () => deps.goto('motores'), 'primary')));
    }
    const pick = (kind, list, price) => {
      const sel = el('select', {}, ...list.map((m) => el('option', { value: m.id, textContent: `${m.label} (${price(m)})` })));
      sel.value = s[`${kind}_model`];
      sel.onchange = guard(() => save({ [`${kind}_model`]: sel.value }));
      return sel;
    };
    const cap = el('input', { type: 'number', min: '0', max: '500', step: '0.5', value: String(s.daily_usd) });
    cap.onchange = guard(async () => { try { await save({ daily_usd: cap.value }); toast('Tope guardado', false); } catch (e) { cap.value = String(s.daily_usd); throw e; } });
    const money = row('💵', `Gastado hoy: ${usd(s.spent_today)} de ${usd(s.daily_usd)}`, 'Saldo en OpenRouter: consultando…');
    box.replaceChildren(el('div', { className: 'spaces-list' },
      row('🎨', 'Generar imágenes y videos', s.enabled ? 'Encendido: los agentes de marketing los piden y tú pulsas «Generar» en el chat.' : 'Apagado: los agentes solo entregan SVG, HTML, guiones y prompts.', toggle(s.enabled, 'Generar imágenes y videos', () => save({ enabled: !s.enabled }))),
      row('⚡', 'Imágenes sin preguntar', s.auto_images ? 'Se generan y se cobran solas al terminar la misión, hasta el tope diario. Los videos siempre se preguntan.' : 'Cada imagen espera tu clic y muestra su precio.', toggle(s.auto_images, 'Imágenes sin preguntar', async () => {
        if (!s.auto_images && !(await confirmDialog('Imágenes sin preguntar', `Las imágenes se generarán y se cobrarán en OpenRouter sin confirmación, hasta ${usd(s.daily_usd)} al día.`))) return;
        await save({ auto_images: !s.auto_images });
      })), money),
    el('div', { className: 'set-row media-set' },
      el('label', {}, 'Modelo de imagen', pick('image', s.image_models, (m) => `~${usd(m.usd)}`)),
      el('label', {}, 'Modelo de video', pick('video', s.video_models, (m) => `~${usd(m.perSecond)}/s`)),
      el('label', {}, 'Tope diario (USD)', cap)));
    const note = money.querySelector('.muted');
    api('/api/media/balance').then((b) => { note.textContent = b.usd < 0.01 ? 'Saldo en OpenRouter: $0.00. Recárgalo en openrouter.ai/credits para poder generar.' : `Saldo en OpenRouter: $${b.usd.toFixed(2)}`; }, (e) => { note.textContent = `No se pudo leer el saldo: ${e.message}`; });
  }

  // ---------- copias de seguridad ----------
  const KIND = { auto: 'automática', manual: 'hecha por ti', previa: 'antes de restaurar' };
  async function backups(status) {
    const box = $('#backup-box');
    const s = status ?? await load(box, '/api/backups');
    if (!s) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && !status) return; // no pisar la ruta que estás escribiendo
    const dir = el('input', { value: s.dir, spellcheck: false });
    dir.setAttribute('aria-label', 'Carpeta de las copias');
    const form = el('form', { className: 'tg-form' }, dir, el('button', { textContent: 'Cambiar carpeta' }));
    form.onsubmit = guard(async (e) => { e.preventDefault(); const r = await apiPut('/api/backups', { dir: dir.value }); toast('Carpeta guardada', false); await backups(r); });
    const now = button('Copiar ahora', async () => {
      now.disabled = true; now.textContent = 'Copiando…';
      try { const r = await post('/api/backups'); toast('Copia de seguridad hecha', false); await backups(r); } finally { now.disabled = false; now.textContent = 'Copiar ahora'; }
    }, 'primary');
    const when = (at) => new Date(at).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
    const last = s.list[0];
    box.replaceChildren(el('div', { className: 'spaces-list' },
      row('💾', last ? `Última copia: ${when(last.at)}` : 'Todavía no hay copias', s.last_error ? `✖ La última falló: ${s.last_error}` : s.auto ? 'Una al día mientras la oficina esté abierta. Se conservan las 7 últimas automáticas.' : 'Solo se copia cuando pulsas «Copiar ahora». El interruptor activa una copia diaria.', now, toggle(s.auto, 'Copia automática diaria', async () => backups(await apiPut('/api/backups', { auto: !s.auto }))))),
    form,
    ...(s.list.length ? [el('ul', { className: 'backup-list' }, ...s.list.map((b) => el('li', {}, el('span', {}, el('b', { textContent: when(b.at) }), el('span', { className: 'muted', textContent: ` · ${KIND[b.kind] ?? b.kind} · ${b.tasks} misiones · ${b.files} archivos · ${deps.fmtSize(b.size)}${b.zipped ? ` en .zip (${deps.fmtSize(b.bytes)} sin comprimir)` : ''}${b.keys ? ' · con claves' : ''}` })),
      button('Restaurar', async () => {
        if (!(await confirmDialog('Restaurar esta copia', `La oficina volverá a como estaba el ${when(b.at)} y se reiniciará; las misiones en curso se cancelan. Antes se guarda una copia de lo que tienes ahora, por si quieres deshacerlo.`))) return;
        await post(`/api/backups/${b.id}/restore`, { confirm: true });
        await deps.waitRestart('Restaurando la copia… la página se recargará sola.');
      }))))] : []));
  }

  return { media, backups, refresh: () => Promise.all([media(), backups()]).catch(() => {}) };
}
