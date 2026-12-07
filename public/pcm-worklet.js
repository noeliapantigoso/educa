// AudioWorklet: convierte el audio del micrófono (Float32, sampleRate del contexto) a PCM16 mono y lo envía en bloques.
class CapturaPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.tam = 0;
    this.objetivo = Math.round(sampleRate * 0.1); // ~100 ms por bloque
  }
  process(inputs) {
    const canal = inputs[0]?.[0];
    if (!canal) return true;
    this.buffer.push(new Float32Array(canal));
    this.tam += canal.length;
    if (this.tam >= this.objetivo) {
      const todo = new Float32Array(this.tam);
      let off = 0;
      for (const b of this.buffer) { todo.set(b, off); off += b.length; }
      const pcm = new Int16Array(todo.length);
      for (let i = 0; i < todo.length; i++) {
        const s = Math.max(-1, Math.min(1, todo[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
      this.buffer = [];
      this.tam = 0;
    }
    return true;
  }
}
registerProcessor("captura-pcm", CapturaPCM);
