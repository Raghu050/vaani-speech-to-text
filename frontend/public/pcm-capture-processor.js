class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = [];
    this.position = 0;
    this.step = sampleRate / 16000;
    this.chunk = new Int16Array(1600);
    this.chunkLength = 0;
    this.port.onmessage = (event) => {
      if (event.data !== "flush") return;
      if (this.chunkLength > 0) {
        const partialChunk = this.chunk.slice(0, this.chunkLength);
        this.port.postMessage(partialChunk.buffer, [partialChunk.buffer]);
        this.chunk = new Int16Array(1600);
        this.chunkLength = 0;
      }
      this.port.postMessage("flushed");
    };
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;

    const frameCount = channels[0].length;
    for (let frame = 0; frame < frameCount; frame += 1) {
      let sample = 0;
      for (let channel = 0; channel < channels.length; channel += 1) {
        sample += channels[channel][frame];
      }
      this.samples.push(sample / channels.length);
    }

    while (this.position + 1 < this.samples.length) {
      const start = Math.floor(this.position);
      const fraction = this.position - start;
      const sample = this.samples[start] * (1 - fraction) + this.samples[start + 1] * fraction;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.chunk[this.chunkLength] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this.chunkLength += 1;
      this.position += this.step;

      if (this.chunkLength === this.chunk.length) {
        const completedChunk = this.chunk;
        this.port.postMessage(completedChunk.buffer, [completedChunk.buffer]);
        this.chunk = new Int16Array(1600);
        this.chunkLength = 0;
      }
    }

    const consumed = Math.floor(this.position);
    if (consumed > 0) {
      this.samples.splice(0, consumed);
      this.position -= consumed;
    }
    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
