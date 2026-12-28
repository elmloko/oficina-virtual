// Une varios clips en un solo MP4 con ffmpeg (en este equipo, sin internet). Los clips pueden tener distinto tamaño, códec
// o no tener sonido: todos se ajustan al tamaño del primero y los mudos llevan silencio.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extOf } from './attachments.js';

export const MAX_CLIPS = 20;
const MAX_OUT = 500 * 1024 * 1024;
const FORMAT = { mp4: 'mov', mov: 'mov', webm: 'matroska' }; // formato fijo: un archivo disfrazado (p. ej. una lista que apunta a otros archivos) no se abre
export const isVideo = (name) => Object.hasOwn(FORMAT, extOf(name));
export const NO_FFMPEG = 'Para unir videos hace falta ffmpeg, un programa gratuito. Instálalo con «winget install Gyan.FFmpeg», reinicia la oficina y vuelve a intentarlo (o indica su ruta en FFMPEG_BIN, en .env).';

const input = (c) => ['-protocol_whitelist', 'file', '-f', FORMAT[extOf(c.name)], '-i', c.path];
/** Solo lo que un programa necesita para arrancar: ninguna clave de la oficina. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|systemroot|windir|temp|tmp|tmpdir|home)$/i.test(k)));

function run(bin, args, { spawnFn, timeoutMs }) {
  return new Promise((ok, fail) => {
    const child = spawnFn(bin, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: cleanEnv() });
    let err = ''; let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, timeoutMs);
    child.stderr.on('data', (d) => { err = (err + d).slice(-20_000); });
    child.on('error', (e) => { clearTimeout(timer); fail(new Error(e.code === 'ENOENT' ? NO_FFMPEG : `No se pudo abrir ffmpeg: ${e.message}`)); });
    child.on('close', (code) => { clearTimeout(timer); if (late) fail(new Error('Unir los videos tardó demasiado: prueba con menos clips')); else ok({ code, err }); });
  });
}

/** Lee lo que ffmpeg cuenta de un clip: tamaño, duración y si tiene sonido. */
export function parseInfo(err) {
  const v = /Stream #.*Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(err);
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
  if (!v || !d) return null;
  return { w: Number(v[1]), h: Number(v[2]), seconds: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]), audio: /Stream #.*Audio:/.test(err) };
}

export function joinArgs(clips, out) {
  const even = (n) => n - (n % 2);
  const w = even(clips[0].w); const h = even(clips[0].h);
  const sound = clips.some((c) => c.audio);
  const parts = clips.map((c, i) => `[${i}:v:0]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`);
  if (sound) clips.forEach((c, i) => parts.push(c.audio ? `[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${c.seconds},aformat=sample_fmts=fltp[a${i}]`));
  parts.push(`${clips.map((_, i) => `[v${i}]${sound ? `[a${i}]` : ''}`).join('')}concat=n=${clips.length}:v=1:a=${sound ? 1 : 0}[v]${sound ? '[a]' : ''}`);
  return ['-y', ...clips.flatMap(input), '-filter_complex', parts.join(';'), '-map', '[v]', ...(sound ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', '-f', 'mp4', out];
}

/** `clips`: [{ name, path }] en orden. Devuelve el MP4 como Buffer. */
export async function joinVideos(clips, { bin, spawnFn = spawn, timeoutMs = 5 * 60_000 }) {
  if (!bin) throw new Error(NO_FFMPEG);
  const info = [];
  for (const c of clips) {
    const i = parseInfo((await run(bin, input(c), { spawnFn, timeoutMs: 30_000 })).err); // sin salida: ffmpeg solo describe el archivo
    if (!i) throw new Error(`«${c.name}» no se puede leer como video`);
    info.push({ ...c, ...i });
  }
  const dir = await mkdtemp(join(tmpdir(), 'oficina-video-'));
  try {
    const out = join(dir, 'unido.mp4');
    const { code, err } = await run(bin, joinArgs(info, out), { spawnFn, timeoutMs });
    if (code !== 0) throw new Error(`ffmpeg no pudo unir los videos: ${err.trim().split('\n').at(-1)?.slice(0, 200) ?? `código ${code}`}`);
    if ((await stat(out)).size > MAX_OUT) throw new Error('El video unido pesa más de 500 MB');
    return await readFile(out);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
