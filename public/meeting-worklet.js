// Hilo de audio: mezcla el micrófono (entrada 0) y, si se comparte, el sonido de la PC (entrada 1) en bloques de 1 segundo de PCM
// de 16 bits. Cada 100 ms anota de dónde venía la voz: 0 silencio, 1 micrófono, 2 PC.
const QUIET = 0.003; // volumen medio por debajo del cual se considera silencio
const PC_OVER_MIC = 0.3; // con altavoces el micrófono también oye la PC: basta con que la PC suene a un tercio para contar como PC

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(sampleRate); this.n = 0; this.peak = 0; this.ticks = 0;
    this.block = sampleRate / 10; this.src = ''; this.mic = 0; this.pc = 0; this.hasPc = false;
    this.port.onmessage = ({ data }) => {
      if (data.pc != null) { this.hasPc = data.pc; return; }
      this.emit(); this.port.postMessage({ flushed: true }); // al terminar: lo que quede
    };
  }
  mark(size) {
    const mic = Math.sqrt(this.mic / size); const pc = Math.sqrt(this.pc / size);
    this.src += pc > QUIET && pc > mic * PC_OVER_MIC ? 2 : mic > QUIET ? 1 : 0;
    this.mic = this.pc = 0;
  }
  emit() {
    if (!this.n) return;
    if (this.n % this.block) this.mark(this.n % this.block);
    const pcm = this.buf.slice(0, this.n);
    this.port.postMessage({ pcm, src: this.hasPc ? this.src : '' }, [pcm.buffer]);
    this.n = 0; this.src = '';
  }
  process([micIn, pcIn]) {
    const mic = micIn?.[0]; const pc = pcIn?.[0];
    const len = mic?.length ?? pc?.length ?? 0;
    for (let i = 0; i < len; i++) {
      const a = mic ? mic[i] : 0; const b = pc ? pc[i] : 0;
      const v = Math.max(-1, Math.min(1, a + b));
      this.peak = Math.max(this.peak, Math.abs(v));
      this.mic += a * a; this.pc += b * b;
      this.buf[this.n++] = v * 32767;
      if (this.n % this.block === 0) this.mark(this.block);
      if (this.n === this.buf.length) this.emit();
    }
    if (++this.ticks % 12 === 0) { this.port.postMessage({ level: this.peak }); this.peak = 0; }
    return true;
  }
}
registerProcessor('capture', Capture);
