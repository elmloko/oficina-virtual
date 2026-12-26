// Modelos de voz de «Reunión»: se descargan una sola vez (~700 MB) a data/modelos-voz. Después todo funciona sin internet.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ASR = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main';
const REL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
// Parakeet v3 (NVIDIA): 25 idiomas europeos, español incluido, con puntuación. La huella sha256 evita usar una descarga dañada o cambiada.
export const VOICE_MODELS = [
  { name: 'encoder.int8.onnx', url: `${ASR}/encoder.int8.onnx`, size: 653312901, sha256: '75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f' },
  { name: 'decoder.int8.onnx', url: `${ASR}/decoder.int8.onnx`, size: 11845274, sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5' },
  { name: 'joiner.int8.onnx', url: `${ASR}/joiner.int8.onnx`, size: 6355277, sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98' },
  { name: 'tokens.txt', url: `${ASR}/tokens.txt`, size: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  { name: 'silero_vad.onnx', url: `${REL}/asr-models/silero_vad.onnx`, size: 643854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
  { name: 'wespeaker_en_voxceleb_resnet34_LM.onnx', url: `${REL}/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx`, size: 26530589, sha256: 'ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b' },
];

export function createVoiceModels(dir, { files = VOICE_MODELS, fetchFn = fetch, onProgress = () => {} } = {}) {
  const has = (f) => { const p = join(dir, f.name); return existsSync(p) && statSync(p).size === f.size; };
  const total = files.reduce((n, f) => n + f.size, 0);
  let job = null; let done = 0; let error = null;
  const status = () => ({ ready: !job && files.every(has), downloading: !!job, done, total, error });

  async function run() {
    await mkdir(dir, { recursive: true });
    done = files.filter(has).reduce((n, f) => n + f.size, 0);
    let told = 0;
    for (const f of files.filter((x) => !has(x))) {
      const part = join(dir, `${f.name}.part`); // solo toma su nombre final si llegó completo y es el esperado
      const hash = createHash('sha256');
      try {
        const res = await fetchFn(f.url);
        if (!res.ok) throw new Error(`${f.name}: el servidor respondió ${res.status}`);
        const meter = new Transform({ transform(chunk, _enc, cb) {
          hash.update(chunk); done += chunk.length;
          if (Date.now() - told > 500) { told = Date.now(); onProgress(status()); }
          cb(null, chunk);
        } });
        await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(part));
        if (hash.digest('hex') !== f.sha256) throw new Error(`${f.name}: la descarga llegó dañada, vuelve a intentarlo`);
        await rename(part, join(dir, f.name));
      } catch (e) { await rm(part, { force: true }); throw e; }
    }
  }
  /** Empieza la descarga (o devuelve la que ya está en marcha). */
  const download = () => (job ??= (error = null, run()).catch((e) => { error = e.message; }).finally(() => { job = null; onProgress(status()); }));
  return { status, download };
}
