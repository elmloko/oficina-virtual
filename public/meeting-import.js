// Importar una grabación: el navegador la decodifica (mp3, m4a, wav, ogg, webm, mp4…) y se manda por trozos, igual que el micrófono.
export const RATE = 16000;
const CHUNK_SEC = 20; // cada trozo se responde cuando ya está transcrito: así avanza la barra y no se acumula

/** Mezcla los canales y pasa a PCM de 16 bits. */
export function toPcm(channels) {
  const out = new Int16Array(channels[0].length);
  for (let i = 0; i < out.length; i++) {
    let v = 0; for (const c of channels) v += c[i];
    out[i] = Math.max(-1, Math.min(1, v / channels.length)) * 32767;
  }
  return out;
}

export async function decodeFile(file) {
  let buf;
  try { buf = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer()); } // ya lo entrega a 16 kHz
  catch (e) { throw new Error(e.name === 'NotReadableError' || e.name === 'RangeError' ? 'El archivo es demasiado grande para leerlo de una vez: divídelo en partes.' : 'No se pudo leer ese archivo: no tiene audio o Chrome no conoce su formato. Prueba con mp3, m4a o wav.'); }
  return toPcm(Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)));
}

/** `send(offset, trozo)` manda cada parte; `onProgress(0-100)`; `stopped()` corta entre trozos. */
export async function sendPcm(pcm, { send, onProgress, stopped }) {
  for (let o = 0; o < pcm.length && !stopped(); o += CHUNK_SEC * RATE) {
    const part = pcm.slice(o, o + CHUNK_SEC * RATE);
    await send(o, part);
    onProgress(Math.round(((o + part.length) / pcm.length) * 100));
  }
}
