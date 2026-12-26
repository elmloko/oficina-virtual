// Proceso aparte que escucha: detecta cuándo hay voz, la transcribe y calcula la huella de quien habla. Todo en este equipo (CPU).
// Va separado del servidor para no bloquearlo y para devolver la memoria (~1 GB) cuando no hay reunión. Lo maneja meetings.js.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { normalizeVec, splitSentences } from './voices.js';

const RATE = 16000;
const WINDOW = 512; // tamaño de bloque que exige el detector de voz
const PREROLL = 10; // bloques (~0,3 s) anteriores a que el detector note la voz: ahí empieza la primera palabra
const PARTIAL_MS = 1000; // cada cuánto se adelanta el texto de lo que aún se está diciendo
const dir = process.argv[2];
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');

const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.int8.onnx'), joiner: join(dir, 'joiner.int8.onnx') },
    tokens: join(dir, 'tokens.txt'), modelType: 'nemo_transducer', numThreads: 4, provider: 'cpu', debug: 0,
  },
});
const extractor = new sherpa.SpeakerEmbeddingExtractor({ model: join(dir, 'wespeaker_en_voxceleb_resnet34_LM.onnx'), numThreads: 2, debug: 0 });

const sessions = new Map(); // reunión → { vad, base, rest, cur: bloques de lo que se está diciendo, heard: ¿hay voz ahora?, next: cuándo toca otro adelanto }

function session(id, offset) {
  let s = sessions.get(id);
  if (!s) {
    const vad = new sherpa.Vad({
      sileroVad: { model: join(dir, 'silero_vad.onnx'), threshold: 0.5, minSpeechDuration: 0.25, minSilenceDuration: 0.35, maxSpeechDuration: 15, windowSize: WINDOW },
      sampleRate: RATE, numThreads: 1, debug: 0,
    }, 60);
    s = { vad, base: offset, rest: new Float32Array(0), cur: [], heard: false, next: 0 };
    sessions.set(id, s);
  }
  return s;
}

function voiceprint(samples) {
  const st = extractor.createStream();
  st.acceptWaveform({ sampleRate: RATE, samples });
  st.inputFinished();
  return extractor.isReady(st) ? normalizeVec(extractor.compute(st, false)) : null;
}

function transcribe(samples) {
  const st = recognizer.createStream();
  st.acceptWaveform({ sampleRate: RATE, samples });
  recognizer.decode(st);
  return recognizer.getResult(st);
}

/** Texto provisional de lo que se está diciendo, para no esperar a que termine la frase. Si el equipo va lento, se espacia solo. */
function partial(id, s) {
  if (!s.heard || Date.now() < s.next) return;
  const t = Date.now();
  const samples = new Float32Array(s.cur.length * WINDOW);
  s.cur.forEach((b, i) => samples.set(b, i * WINDOW));
  const text = transcribe(samples).text.trim();
  s.next = Date.now() + Math.max(PARTIAL_MS, (Date.now() - t) * 3);
  if (text) process.send({ type: 'partial', id, text });
}

/** Transcribe lo que el detector ya cerró y lo manda frase a frase. */
function drain(id, s) {
  while (!s.vad.isEmpty()) {
    const { start, samples } = s.vad.front(false);
    s.vad.pop();
    s.cur = [];
    const from = (s.base + start) / RATE;
    const lines = [];
    for (const p of splitSentences(transcribe(samples), samples.length / RATE)) {
      const emb = voiceprint(samples.slice(Math.floor(p.start * RATE), Math.ceil(p.end * RATE)));
      if (emb) lines.push({ start: from + p.start, end: from + p.end, text: p.text, emb });
    }
    process.send(lines.length ? { type: 'lines', id, lines } : { type: 'partial', id, text: '' }); // era un ruido: se retira lo adelantado
  }
}

function feed(id, offset, pcm) {
  const s = session(id, offset);
  const all = new Float32Array(s.rest.length + pcm.length);
  all.set(s.rest);
  for (let i = 0; i < pcm.length; i++) all[s.rest.length + i] = pcm[i] / 32768;
  let i = 0;
  for (; i + WINDOW <= all.length; i += WINDOW) {
    const block = all.subarray(i, i + WINDOW);
    s.vad.acceptWaveform(block);
    s.cur.push(block);
    s.heard = s.vad.isDetected();
    if (!s.heard) s.cur = s.cur.slice(-PREROLL);
    drain(id, s);
  }
  s.rest = all.slice(i);
}

process.on('message', (m) => {
  try {
    if (m.type === 'audio') { feed(m.id, m.offset, m.pcm); if (!m.file) partial(m.id, sessions.get(m.id)); }
    if (m.type === 'flush' || m.type === 'cut') {
      const s = sessions.get(m.id);
      sessions.delete(m.id);
      if (s) { s.vad.flush(); drain(m.id, s); }
    }
    if (m.type === 'drop') sessions.delete(m.id);
  } catch (e) { process.send({ type: 'error', error: e.message }); }
  if (m.type === 'audio' && m.file) process.send({ type: 'fed', id: m.id }); // archivo importado: ya se puede mandar el siguiente trozo
  if (m.type === 'flush') process.send({ type: 'flushed', id: m.id }); // también si falló: quien espera no se queda colgado
});
process.on('disconnect', () => process.exit(0)); // la oficina se cerró
process.send({ type: 'ready' });
