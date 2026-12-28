// Escribe y lee archivos .zip normales (los abre Windows con doble clic), sin dependencias y sin cargar los archivos en memoria.
// Pasa a ZIP64 cuando un archivo o el total supera 4 GB. Al extraer se comprueba el CRC de cada archivo.
import { crc32, createDeflateRaw, createInflateRaw } from 'node:zlib';
import { pipeline } from 'node:stream';
import { mkdir, open, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MAX32 = 0xffffffff;
const BIG = 0xf0000000; // con margen: el archivo puede crecer mientras se lee
/** Ya vienen comprimidos: se guardan tal cual para no perder tiempo. */
const PACKED = /\.(zip|gz|7z|rar|png|jpe?g|webp|gif|avif|mp4|webm|mov|mkv|mp3|m4a|ogg|opus|docx|xlsx|pptx|woff2)$/i;

const dosTime = (d) => (d.getFullYear() < 1980 ? [0, 0x21] : [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]);
const fromDos = (t, d) => new Date(1980 + (d >> 9), ((d >> 5) & 15) - 1, d & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2);
/** Campo extra ZIP64 con números de 8 bytes. */
function extra64(...values) {
  const b = Buffer.alloc(4 + values.length * 8);
  b.writeUInt16LE(1, 0); b.writeUInt16LE(values.length * 8, 2);
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + i * 8));
  return b;
}
/** Parte común de la cabecera local y la del índice, desde «versión necesaria» hasta el largo del campo extra. */
function common(e, big, extraLen) {
  const b = Buffer.alloc(26);
  const [time, date] = dosTime(e.mtime);
  b.writeUInt16LE(big ? 45 : 20, 0); b.writeUInt16LE(0x0800, 2); // nombres en UTF-8
  b.writeUInt16LE(e.method, 4); b.writeUInt16LE(time, 6); b.writeUInt16LE(date, 8); b.writeUInt32LE(e.crc, 10);
  b.writeUInt32LE(big ? MAX32 : e.packed, 14); b.writeUInt32LE(big ? MAX32 : e.size, 18);
  b.writeUInt16LE(Buffer.byteLength(e.name), 22); b.writeUInt16LE(extraLen, 24);
  return b;
}
const sig = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** `zip64: true` fuerza el formato grande (para probarlo sin archivos de 4 GB). */
export async function createZip(file, { zip64 = false } = {}) {
  const out = await open(file, 'wx');
  const entries = [];
  let pos = 0;
  const write = async (buf) => { for (let n = 0; n < buf.length;) { const { bytesWritten } = await out.write(buf, n, buf.length - n, pos); n += bytesWritten; pos += bytesWritten; } };
  const local = (e) => {
    const x = e.big ? extra64(e.size, e.packed) : Buffer.alloc(0);
    return Buffer.concat([sig(0x04034b50), common(e, e.big, x.length), Buffer.from(e.name), x]);
  };

  async function add(name, chunks, { mtime, big }) {
    const e = { name, mtime, big: big || zip64, method: PACKED.test(name) ? 0 : 8, crc: 0, size: 0, packed: 0, offset: pos };
    await write(local(e));
    const start = pos;
    async function* raw() { for await (const c of chunks) { e.crc = crc32(c, e.crc); e.size += c.length; yield c; } }
    for await (const c of e.method ? pipeline(raw, createDeflateRaw(), () => {}) : raw()) await write(c);
    e.packed = pos - start;
    if (!e.big && (e.size >= MAX32 || e.packed >= MAX32)) throw new Error(`${name} creció demasiado mientras se copiaba`);
    const end = pos; pos = e.offset; await write(local(e)); pos = end; // ya se conocen los tamaños y el CRC
    entries.push(e);
    return e.size;
  }
  return {
    addBuffer: (name, buf, mtime = new Date()) => add(name, [buf], { mtime }),
    /** Devuelve los bytes leídos, o null si el archivo ya no existe. */
    async addFile(name, path) {
      let fh;
      try { fh = await open(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      try {
        const st = await fh.stat();
        return await add(name, fh.createReadStream({ autoClose: false }), { mtime: st.mtime, big: st.size >= BIG });
      } finally { await fh.close(); }
    },
    async finish() {
      const start = pos;
      for (const e of entries) {
        const big = e.big || e.offset >= MAX32;
        const x = big ? extra64(e.size, e.packed, e.offset) : Buffer.alloc(0);
        const tail = Buffer.alloc(14); // comentario, disco y atributos: nada
        tail.writeUInt32LE(big ? MAX32 : e.offset, 10);
        await write(Buffer.concat([sig(0x02014b50), Buffer.from([big ? 45 : 20, 0]), common(e, big, x.length), tail, Buffer.from(e.name), x]));
      }
      const [size, n] = [pos - start, entries.length];
      const big = zip64 || n >= 0xffff || start >= MAX32 || size >= MAX32;
      if (big) {
        const b = Buffer.alloc(76); // fin del índice ZIP64 (56) y su localizador (20)
        b.writeUInt32LE(0x06064b50, 0); b.writeBigUInt64LE(44n, 4); b.writeUInt16LE(45, 12); b.writeUInt16LE(45, 14);
        b.writeBigUInt64LE(BigInt(n), 24); b.writeBigUInt64LE(BigInt(n), 32); b.writeBigUInt64LE(BigInt(size), 40); b.writeBigUInt64LE(BigInt(start), 48);
        b.writeUInt32LE(0x07064b50, 56); b.writeBigUInt64LE(BigInt(pos), 64); b.writeUInt32LE(1, 72);
        await write(b);
      }
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(big ? 0xffff : n, 8); end.writeUInt16LE(big ? 0xffff : n, 10);
      end.writeUInt32LE(big ? MAX32 : size, 12); end.writeUInt32LE(big ? MAX32 : start, 16);
      await write(end);
    },
    close: () => out.close(),
  };
}

/** Abre un .zip hecho con createZip. Hay que llamar a close(). */
export async function openZip(file) {
  const fh = await open(file);
  const read = async (at, len) => {
    const b = Buffer.alloc(len);
    for (let n = 0; n < len;) { const { bytesRead } = await fh.read(b, n, len - n, at + n); if (!bytesRead) throw new Error('el archivo .zip está incompleto'); n += bytesRead; }
    return b;
  };
  try {
    const { size: total } = await fh.stat();
    const end = total >= 22 ? await read(total - 22, 22) : null;
    if (end?.readUInt32LE(0) !== 0x06054b50) throw new Error('el archivo .zip está dañado o incompleto');
    let [n, size, start] = [end.readUInt16LE(10), end.readUInt32LE(12), end.readUInt32LE(16)];
    if (n === 0xffff || start === MAX32 || size === MAX32) {
      const b = total >= 98 ? await read(total - 98, 56) : null;
      if (b?.readUInt32LE(0) !== 0x06064b50) throw new Error('el archivo .zip está dañado');
      [n, size, start] = [32, 40, 48].map((o) => Number(b.readBigUInt64LE(o)));
    }
    if (start + size > total) throw new Error('el archivo .zip está dañado');
    const dir = await read(start, size);
    const entries = [];
    for (let p = 0, i = 0; i < n; i++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('el índice del .zip está dañado');
      const [nl, xl, cl] = [28, 30, 32].map((o) => dir.readUInt16LE(p + o));
      const e = { name: dir.toString('utf8', p + 46, p + 46 + nl), method: dir.readUInt16LE(p + 10), mtime: fromDos(dir.readUInt16LE(p + 12), dir.readUInt16LE(p + 14)), crc: dir.readUInt32LE(p + 16), packed: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42) };
      if (e.offset === MAX32) [e.size, e.packed, e.offset] = [4, 12, 20].map((o) => Number(dir.readBigUInt64LE(p + 46 + nl + o)));
      entries.push(e);
      p += 46 + nl + xl + cl;
    }
    async function* content(e) {
      const h = await read(e.offset, 30);
      const from = e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
      async function* packed() { for (let at = 0; at < e.packed;) { const c = await read(from + at, Math.min(1 << 18, e.packed - at)); at += c.length; yield c; } }
      let [crc, size] = [0, 0];
      for await (const c of e.method ? pipeline(packed, createInflateRaw(), () => {}) : packed()) { crc = crc32(c, crc); size += c.length; yield c; }
      if (crc !== e.crc || size !== e.size) throw new Error(`${e.name} está dañado en la copia`);
    }
    const find = (name) => { const e = entries.find((x) => x.name === name); if (!e) throw new Error(`falta ${name} en la copia`); return e; };
    async function extract(name, to) {
      const e = find(name);
      await mkdir(dirname(to), { recursive: true });
      const f = await open(to, 'w');
      try { for await (const c of content(e)) await f.writeFile(c); } finally { await f.close(); }
      await utimes(to, e.mtime, e.mtime);
    }
    return {
      names: entries.map((e) => e.name),
      async read(name) { const out = []; for await (const c of content(find(name))) out.push(c); return Buffer.concat(out); },
      extract,
      async extractAll(to) {
        for (const { name } of entries) {
          if (/[\\:]|^\/|(^|\/)\.\.(\/|$)/.test(name)) throw new Error(`ruta no permitida en la copia: ${name}`); // nada fuera de la carpeta
          await extract(name, join(to, name));
        }
      },
      close: () => fh.close(),
    };
  } catch (e) { await fh.close(); throw e; }
}
