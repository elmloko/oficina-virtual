// Audio de las reuniones: PCM de 16 bits, 16 kHz, mono (~115 MB por hora) en data/reuniones/<id>.pcm.
// Se escribe según llega (si algo se corta no se pierde lo anterior) y se sirve como .wav, con saltos para oír desde un momento.
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

const HEAD = 44;
function wavHeader(bytes, rate) {
  const h = Buffer.alloc(HEAD);
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40);
  return h;
}

/** Rango pedido («bytes=a-b», «bytes=a-», «bytes=-n») → [inicio, fin] incluidos; null = todo; false = imposible. */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from <= to ? [from, to] : false;
}

export function createAudioStore(dir, { rate = 16000 } = {}) {
  const file = (id) => join(dir, `${Number(id)}.pcm`);
  const bytes = (id) => (existsSync(file(id)) ? Math.floor(statSync(file(id)).size / 2) * 2 : 0);
  return {
    bytes,
    /** Escribe en su posición: un hueco queda en silencio y un reenvío no duplica nada. */
    write(id, sample, pcm) {
      mkdirSync(dir, { recursive: true });
      const fd = openSync(file(id), existsSync(file(id)) ? 'r+' : 'w');
      try { writeSync(fd, pcm, 0, pcm.length, sample * 2); } finally { closeSync(fd); }
    },
    remove: (id) => rmSync(file(id), { force: true }),
    serve(req, res, id, name) {
      const data = bytes(id); const size = HEAD + data;
      const range = parseRange(req.headers.range, size);
      if (range === false) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      const [from, to] = range ?? [0, size - 1];
      res.writeHead(range ? 206 : 200, {
        'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1, 'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(`${name}.wav`)}`, ...(range && { 'Content-Range': `bytes ${from}-${to}/${size}` }),
      });
      if (from < HEAD) res.write(wavHeader(data, rate).subarray(from, Math.min(HEAD, to + 1)));
      if (to < HEAD) return res.end();
      const s = createReadStream(file(id), { start: Math.max(0, from - HEAD), end: to - HEAD });
      s.on('error', () => res.destroy()); res.on('close', () => s.destroy());
      s.pipe(res);
    },
  };
}
