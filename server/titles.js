// Título automático de misiones y objetivos: el usuario escribe un solo texto y aquí se saca la etiqueta.
// Es local (instantáneo y sin gastar); si de todos modos se consulta a Claude, se usa el título que él proponga.
export const TITLE_MAX = 80;

const GREETING = /^(?:hola|buen[oa]s(?: d[ií]as| tardes| noches)?|por favor|porfa(?:vor)?|oye|mira(?=,))(?![\p{L}\p{N}])[\s,.:;!¡]*/iu;
// «Quiero revisar…» → «Revisar…». Con «que» no se toca: «Quiero que revises» quedaría mal cortado.
const WISH = /^(?:(?:yo )?(?:quiero|quisiera|necesito|me gustar[ií]a)|(?:me )?(?:puedes|podr[ií]as))\s+(?=\p{L}+(?:ar|er|ir|ír)(?:me|nos|se)?(?:l[aeo]s?)?(?![\p{L}\p{N}]))/iu;

/** Recorta sin partir palabras. */
function cut(s, max) {
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  const sp = head.lastIndexOf(' ');
  return `${(sp > max / 2 ? head.slice(0, sp) : head).replace(/[\s,;:.–-]+$/u, '')}…`;
}

/** Etiqueta corta a partir de lo que pidió el usuario: su primera frase con contenido. '' si no hay texto. */
export function titleFrom(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.replace(/^[\s#>*•-]+/u, '').replace(/\s+/g, ' ').trim());
  for (const line of lines) {
    let s = line;
    for (let prev = null; prev !== s;) { prev = s; s = s.replace(GREETING, ''); }
    s = s.replace(WISH, '').split(/(?<=[.!?])\s+/u)[0].replace(/[\s.,;:]+$/u, '');
    if (/[\p{L}\p{N}]/u.test(s)) return cut(s[0].toUpperCase() + s.slice(1), TITLE_MAX);
  }
  return lines.find(Boolean)?.slice(0, TITLE_MAX) ?? '';
}

/** Título propuesto por la IA, en una línea y con tope; '' si no sirve. */
export const cleanTitle = (t) => (typeof t === 'string' ? cut(t.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["«]+|["».]+$/g, ''), TITLE_MAX) : '');
