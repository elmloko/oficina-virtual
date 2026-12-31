// Rutinas programadas. spec: {type:'daily', time:'HH:MM' | times:['HH:MM', …], days?:[0-6]} | {type:'interval', minutes:N}.
// Las rutinas desatendidas siempre corren en modo solo lectura (nunca editan sin que estés presente).
// Sobre un servidor van en modo infraestructura para poder entrar, pero /api/infra/exec solo les deja leer.
import { isServerRef } from './registry.js';
import { levelOf } from './modes.js';

/** Las horas del día de una rutina: una (`time`) o varias (`times`). */
const timesOf = (spec) => spec.times ?? [spec.time];
const at = (day, time) => { const d = new Date(day); const [h, m] = time.split(':').map(Number); d.setHours(h, m, 0, 0); return d; };

export function validateSpec(spec) {
  if (!spec || typeof spec !== 'object') return 'Programación inválida';
  if (spec.type === 'interval') {
    return Number.isInteger(spec.minutes) && spec.minutes >= 5 && spec.minutes <= 60 * 24 * 7 ? null : 'Intervalo: entre 5 min y 7 días';
  }
  if (spec.type === 'daily') {
    if (spec.times !== undefined && !(Array.isArray(spec.times) && spec.times.length >= 1 && spec.times.length <= 12)) return 'Entre 1 y 12 horarios';
    if (!timesOf(spec).every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t ?? ''))) return 'Hora inválida (HH:MM)';
    if (spec.days !== undefined && !(Array.isArray(spec.days) && spec.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return 'Días inválidos (0=domingo..6)';
    return null;
  }
  return 'Tipo de programación desconocido';
}

/** ¿Le toca correr a esta rutina en `now`? Usa la hora local de `now`. */
export function isDue(schedule, now = new Date()) {
  if (!schedule.enabled) return false;
  const last = new Date(schedule.last_run);
  const { spec } = schedule;
  if (spec.type === 'interval') return now - last >= spec.minutes * 60_000;
  if (spec.days?.length && !spec.days.includes(now.getDay())) return false;
  return timesOf(spec).some((t) => { const slot = at(now, t); return now >= slot && last < slot; }); // si se pasaron varias con la oficina cerrada, corre una vez
}

/** Próxima ejecución prevista (Date). Si ya le toca, devuelve `now`. null si está pausada. */
export function nextRun(schedule, now = new Date()) {
  if (!schedule.enabled) return null;
  const last = new Date(schedule.last_run);
  const { spec } = schedule;
  if (spec.type === 'interval') return new Date(Math.max(now.getTime(), last.getTime() + spec.minutes * 60_000));
  if (isDue(schedule, now)) return new Date(now);
  for (let i = 0; i < 8; i++) {
    const day = new Date(now);
    day.setDate(day.getDate() + i);
    if (spec.days?.length && !spec.days.includes(day.getDay())) continue;
    const slot = timesOf(spec).map((t) => at(day, t)).filter((d) => d > now).sort((a, b) => a - b)[0];
    if (slot) return slot;
  }
  return null;
}

/** Modo con el que corre sola: el de la misión de la que salió si solo lee (revisar, resumir…); si no, solo lectura. */
const runMode = (s) => (isServerRef(s.project) ? 'infra' : s.mode && levelOf(s.mode) === 'read' ? s.mode : 'read');

export function createScheduler({ db, runner, emit, now = () => new Date(), logger: log = { info() {}, warn() {}, error() {} } }) {
  let timer = null;

  function runSchedule(s) {
    log.info(`Rutina «${s.name}» lanzada`);
    const task = db.createTask({ title: s.title, description: s.description, project: s.project, agent: s.agent, engine: s.engine, model: s.model, mode: runMode(s), schedule_id: s.id, space: s.space });
    db.audit('schedule.run', task.id, `${s.name}`);
    emit(task.id);
    try { runner.enqueue(task.id); } catch (e) { db.addEvent(task.id, 'error', e.message); log.warn(`Rutina «${s.name}»: no se pudo encolar (${e.message})`); }
    return task;
  }

  function tick() {
    const fired = [];
    for (const s of db.schedules()) {
      if (!isDue(s, now())) continue;
      db.updateSchedule(s.id, { last_run: now().toISOString() }); // antes de ejecutar: evita doble disparo
      fired.push(runSchedule(s));
    }
    return fired;
  }

  return {
    tick, runSchedule,
    start(ms = 30_000) { timer = setInterval(tick, ms); timer.unref?.(); },
    stop() { clearInterval(timer); },
  };
}
