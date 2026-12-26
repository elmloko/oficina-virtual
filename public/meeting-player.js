// Reproductor de la grabación: una fila de color por voz, velocidad y saltos. Avisa del segundo que suena para resaltar el texto.
import { clock, lineAt, spans } from './meeting-text.js';

export function createPlayer({ color, name, onTime }) {
  const $ = (s) => document.querySelector(s);
  const audio = $('#audio'); const track = $('#pl-track'); const seek = $('#pl-seek');
  let lines = []; let total = 0; let dragging = false;

  const show = (t = audio.currentTime) => {
    $('#pl-time').textContent = clock(t);
    $('#pl-head').style.left = `${total ? Math.min(100, (t / total) * 100) : 0}%`;
    if (!dragging) seek.value = t;
    seek.setAttribute('aria-valuetext', clock(t));
  };
  const jump = (t) => { audio.currentTime = Math.max(0, Math.min(total, t)); show(audio.currentTime); };
  const toggle = () => (audio.paused ? audio.play() : audio.pause());

  audio.ontimeupdate = () => { show(); onTime(audio.currentTime); };
  audio.onplay = audio.onpause = () => {
    $('#pl-play').textContent = audio.paused ? '▶' : '❚❚';
    $('#pl-play').setAttribute('aria-label', audio.paused ? 'Reproducir' : 'Pausar');
    onTime(audio.currentTime);
  };
  seek.oninput = () => { dragging = true; show(Number(seek.value)); };
  seek.onchange = () => { dragging = false; jump(Number(seek.value)); };
  $('#pl-play').onclick = toggle;
  $('#pl-back').onclick = () => jump(audio.currentTime - 10);
  $('#pl-fwd').onclick = () => jump(audio.currentTime + 10);
  $('#pl-speed').onchange = () => { audio.playbackRate = audio.defaultPlaybackRate = Number($('#pl-speed').value); };
  track.onpointermove = (ev) => { // quién habla bajo el puntero
    const r = track.getBoundingClientRect(); const t = ((ev.clientX - r.left) / r.width) * total;
    const l = lineAt(lines, t);
    track.title = `${clock(t)}${l && l.end >= t ? ` · ${name(l.speaker)}` : ''}`;
  };

  return {
    get ready() { return !$('#player').hidden; },
    get playing() { return !audio.paused; },
    toggle, jump,
    skip: (s) => jump(audio.currentTime + s),
    async playFrom(t) { jump(t); await audio.play(); },
    /** `src` vacío: no hay grabación que oír. `marks`: segundos que se señalan (las tareas). */
    load(src, seconds, newLines, marks = []) {
      lines = newLines; total = seconds;
      $('#player').hidden = !src;
      if (src) {
        const lanes = [...new Set(lines.map((l) => l.speaker))].sort((a, b) => a - b);
        const bar = (cls, start, width, style) => { const i = document.createElement('i'); i.className = cls; i.style.left = `${(start / total) * 100}%`; i.style.width = `${width}%`; Object.entries(style).forEach(([k, v]) => i.style.setProperty(k, v)); return i; };
        $('#pl-spans').replaceChildren(
          ...spans(lines).map((s) => bar('mt-span', s.start, ((s.end - s.start) / total) * 100, { '--who': color(s.speaker), top: `${(lanes.indexOf(s.speaker) / lanes.length) * 100}%`, height: `${100 / lanes.length}%` })),
          ...marks.map((t) => bar('mt-tick', t, 0, {})));
        seek.max = Math.floor(total);
        $('#pl-total').textContent = clock(total);
      }
      if (audio.dataset.src === src) return;
      audio.dataset.src = src;
      if (src) audio.src = src; else { audio.pause(); audio.removeAttribute('src'); audio.load(); }
      show(0);
    },
  };
}
