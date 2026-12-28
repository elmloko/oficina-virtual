// «¿Cuándo?» de una rutina: lo que se elige en el formulario ↔ la programación que guarda el servidor. Puro, sin DOM.
export const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const DEFAULT_TIME = '08:00';
const WEEK = [1, 2, 3, 4, 5];
const isWeek = (days) => days?.length === 5 && WEEK.every((d) => days.includes(d));
const everyDay = (days) => !days?.length || days.length === 7;

/** { freq: 'daily'|'week'|'days'|'interval', time, days, every, unit: 'min'|'h' } → { spec } o { error }. */
export function specOf({ freq, time, days = [], every, unit }) {
  if (freq === 'interval') {
    const minutes = Number(every) * (unit === 'h' ? 60 : 1);
    return Number.isInteger(minutes) && minutes >= 5 && minutes <= 10_080 ? { spec: { type: 'interval', minutes } } : { error: 'El intervalo va de 5 minutos a 7 días' };
  }
  if (!time) return { error: 'Elige la hora' };
  if (freq === 'days' && !days.length) return { error: 'Marca al menos un día' };
  const picked = freq === 'week' ? WEEK : freq === 'days' ? [...days].sort() : [];
  return { spec: { type: 'daily', time, ...(picked.length ? { days: picked } : {}) } };
}

/** Lo contrario: cómo se ve en el formulario una programación ya guardada (o la de una plantilla). */
export function fieldsOf(spec) {
  const base = { freq: 'daily', time: DEFAULT_TIME, days: [], every: 1, unit: 'h' };
  if (spec?.type === 'interval') return { ...base, freq: 'interval', ...(spec.minutes % 60 ? { every: spec.minutes, unit: 'min' } : { every: spec.minutes / 60, unit: 'h' }) };
  if (!spec) return base;
  return { ...base, time: spec.time, freq: everyDay(spec.days) ? 'daily' : isWeek(spec.days) ? 'week' : 'days', days: spec.days ?? [] };
}

export function describeSpec(s) {
  if (s.type === 'interval') { const h = s.minutes % 60 === 0; const n = h ? s.minutes / 60 : s.minutes; return `cada ${n === 1 ? '' : `${n} `}${h ? 'hora' : 'minuto'}${n === 1 ? '' : 's'}`; }
  const names = (s.days ?? []).map((d) => DAY_NAMES[d]);
  const days = everyDay(s.days) ? 'todos los días' : isWeek(s.days) ? 'de lunes a viernes' : `cada ${names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names[0]}`;
  return `${days} a las ${s.time}`;
}
