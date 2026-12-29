/** Convierte una línea de herramienta del registro (`Nombre {json}`) en algo legible: qué hizo y con qué. */

/** Lee un campo de texto aunque el JSON venga cortado (el servidor lo recorta a 300 caracteres). */
function field(json, name) {
  const m = json.match(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)("?)`));
  if (!m) return '';
  const raw = m[1].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
  return m[2] ? raw : `${raw}…`;
}

/** Del comando que pasa por infra-exec solo importa lo que corre en el servidor. */
function remote(command) {
  const m = command.match(/infra-exec\.mjs["']?\s+(?:--servidor\s+("[^"]*"|\S+)\s+)?([\s\S]+)$/);
  if (!m) return command;
  const unquote = (s) => s.replace(/^["']|["'](?=…?$)/g, '');
  return `${m[1] ? `${unquote(m[1])} $ ` : ''}${unquote(m[2])}`;
}

/** Devuelve { title, detail }: `detail` es el comando o la ruta completa, vacío si no aporta nada. */
export function toolSummary(text) {
  const m = String(text).match(/^(\S+) (\{[\s\S]*)$/);
  if (!m) return { title: String(text), detail: '' };
  const [, name, json] = m;
  const detail = remote(field(json, 'command'))
    || ['file_path', 'pattern', 'url', 'query', 'path', 'skill', 'prompt'].map((k) => field(json, k)).find(Boolean)
    || '';
  const what = field(json, 'description');
  if (what) return { title: `${name} · ${what}`, detail };
  return detail ? { title: `${name} · ${detail}`, detail: '' } : { title: name, detail: json === '{}' ? '' : json };
}
