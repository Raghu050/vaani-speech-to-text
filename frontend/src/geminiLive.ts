import { createGeminiLiveToken } from "./api";

interface GeminiTranscriptionCallbacks {
  onReady: () => void;
  onAudioChunk: (chunk: ArrayBuffer) => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
}

export type TranscriptionMode = "VERBATIM" | "SMART";

export interface TranscriptionOptions {
  mode: TranscriptionMode;
  customVocabulary: string[];
}

interface GeminiLiveMessage {
  setupComplete?: unknown;
  error?: { message?: string };
  serverContent?: {
    interimInputTranscription?: { text?: string | null } | null;
    inputTranscription?: { text?: string | null } | null;
    turnComplete?: boolean;
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

export class GeminiLiveTranscriber {
  private readonly callbacks: GeminiTranscriptionCallbacks;
  private socket: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private audioSource: MediaStreamAudioSourceNode | null = null;
  private audioFilter: BiquadFilterNode | null = null;
  private audioProcessor: AudioWorkletNode | null = null;
  private muteGain: GainNode | null = null;
  private ready = false;
  private stopping = false;
  private setupTimeout: number | null = null;
  private flushTimeout: number | null = null;
  private resolveFlush: (() => void) | null = null;
  private audioFlushTimeout: number | null = null;
  private resolveAudioFlush: (() => void) | null = null;

  private constructor(callbacks: GeminiTranscriptionCallbacks) {
    this.callbacks = callbacks;
  }

  static async connect(
    languageCode: string,
    callbacks: GeminiTranscriptionCallbacks,
    signal?: AbortSignal,
    options: TranscriptionOptions = { mode: "VERBATIM", customVocabulary: [] },
  ) {
    const transcriber = new GeminiLiveTranscriber(callbacks);
    try {
      await transcriber.start(languageCode, signal, options);
      return transcriber;
    } catch (cause) {
      await transcriber.dispose();
      throw cause;
    }
  }

  private async start(
    languageCode: string,
    signal: AbortSignal | undefined,
    options: TranscriptionOptions,
  ) {
    if (signal?.aborted) throw new DOMException("Transcription connection was canceled.", "AbortError");
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture is unavailable. Use Chrome or Edge on localhost or HTTPS.");
    }

    const context = new AudioContext();
    this.audioContext = context;
    const audioReady = Promise.all([
      context.audioWorklet.addModule("/pcm-capture-processor.js"),
      context.resume(),
    ]);
    void audioReady.catch(() => undefined);

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    if (signal?.aborted) throw new DOMException("Transcription connection was canceled.", "AbortError");
    const [, { token, model }] = await Promise.all([
      audioReady,
      createGeminiLiveToken(languageCode, signal),
    ]);
    if (signal?.aborted) throw new DOMException("Transcription connection was canceled.", "AbortError");
    const endpoint = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
    const socket = new WebSocket(`${endpoint}?access_token=${encodeURIComponent(token)}`);
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    let rejectSetup: (cause: Error) => void = () => undefined;
    const onAbort = () => {
      rejectSetup(new DOMException("Transcription connection was canceled.", "AbortError"));
      void this.dispose();
    };
    try {
      await new Promise<void>((resolve, reject) => {
        rejectSetup = reject;
        signal?.addEventListener("abort", onAbort, { once: true });
        this.setupTimeout = window.setTimeout(
          () => reject(new Error("Gemini Live did not finish connecting. Check model access and network connectivity.")),
          15000,
        );
        socket.onopen = () => {
          const modelName = model.startsWith("models/") ? model : `models/${model}`;
          socket.send(JSON.stringify({
            setup: {
              model: modelName,
              generationConfig: { responseModalities: ["TEXT"] },
              inputAudioTranscription: {
                languageCodes: languageCode === "auto" ? [] : [languageCode],
                mode: options.mode,
                ...(options.customVocabulary.length
                  ? { customVocabulary: options.customVocabulary }
                  : {}),
              },
            },
          }));
        };
        socket.onmessage = (event) => {
          void this.handleMessage(event, resolve, reject);
        };
        socket.onerror = () => {
          const error = new Error("Could not connect to Gemini Live. Check the API key, model access, and network.");
          if (!this.ready) reject(error);
          else {
            this.callbacks.onError(error.message);
            void this.dispose();
          }
        };
        socket.onclose = (event) => {
          if (this.stopping) return;
          const reason = event.reason || "Gemini Live connection closed unexpectedly.";
          if (!this.ready) reject(new Error(reason));
          else this.callbacks.onError(reason);
          void this.dispose();
        };
        if (signal?.aborted) onAbort();
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async handleMessage(
    event: MessageEvent,
    resolveSetup: () => void,
    rejectSetup: (cause: Error) => void,
  ) {
    let payload: string;
    if (typeof event.data === "string") {
      payload = event.data;
    } else if (event.data instanceof ArrayBuffer) {
      payload = new TextDecoder().decode(event.data);
    } else if (event.data instanceof Blob) {
      payload = await event.data.text();
    } else {
      const error = new Error("Gemini returned an unsupported live transcription frame.");
      if (!this.ready) rejectSetup(error);
      else {
        this.callbacks.onError(error.message);
        await this.dispose();
      }
      return;
    }

    let message: GeminiLiveMessage;
    try {
      message = JSON.parse(payload) as GeminiLiveMessage;
    } catch {
      const error = new Error("Gemini returned an unreadable live transcription response.");
      if (!this.ready) rejectSetup(error);
      else {
        this.callbacks.onError(error.message);
        await this.dispose();
      }
      return;
    }

    if (message.error) {
      const error = new Error(message.error.message || "Gemini could not transcribe this audio.");
      if (!this.ready) rejectSetup(error);
      else this.callbacks.onError(error.message);
      await this.dispose();
      return;
    }

    if (message.setupComplete && !this.ready) {
      try {
        await this.startAudioCapture();
        this.ready = true;
        if (this.setupTimeout !== null) window.clearTimeout(this.setupTimeout);
        this.setupTimeout = null;
        this.callbacks.onReady();
        resolveSetup();
      } catch (cause) {
        rejectSetup(cause instanceof Error ? cause : new Error("Could not start microphone capture."));
      }
    }

    const serverContent = message.serverContent;
    const interim = serverContent?.interimInputTranscription?.text;
    if (typeof interim === "string") this.callbacks.onInterim(interim);

    const finalText = serverContent?.inputTranscription?.text;
    if (typeof finalText === "string") this.callbacks.onFinal(finalText);
    if (typeof finalText === "string" || serverContent?.turnComplete) this.completeFlush();
  }

  private async startAudioCapture() {
    if (!this.stream || !this.socket || !this.audioContext) {
      throw new Error("Microphone session ended before setup completed.");
    }
    const socket = this.socket;
    const context = this.audioContext;

    const source = context.createMediaStreamSource(this.stream);
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.min(7500, context.sampleRate * 0.45);
    filter.Q.value = Math.SQRT1_2;
    const processor = new AudioWorkletNode(context, "pcm-capture-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    const muteGain = context.createGain();
    muteGain.gain.value = 0;
    processor.port.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
      if (this.stopping) return;
      if (!(event.data instanceof ArrayBuffer)) {
        if (event.data === "flushed") this.completeAudioFlush();
        return;
      }
      this.callbacks.onAudioChunk(event.data.slice(0));
      if (socket.readyState !== WebSocket.OPEN) return;
      const audio = {
        data: arrayBufferToBase64(event.data),
        mimeType: "audio/pcm;rate=16000",
      };
      socket.send(JSON.stringify({ realtimeInput: { audio } }));
    };

    source.connect(filter);
    filter.connect(processor);
    processor.connect(muteGain);
    muteGain.connect(context.destination);
    this.audioSource = source;
    this.audioFilter = filter;
    this.audioProcessor = processor;
    this.muteGain = muteGain;
  }

  async stop() {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.ready) {
      await this.dispose();
      return;
    }

    try {
      await this.flushAudioInput();
      if (socket.readyState !== WebSocket.OPEN) return;
      const flush = new Promise<void>((resolve) => {
        this.resolveFlush = resolve;
        this.flushTimeout = window.setTimeout(() => this.completeFlush(), 2500);
      });
      this.stopping = true;
      socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      await this.releaseAudioCapture();
      await flush;
    } finally {
      await this.dispose();
    }
  }

  async dispose() {
    this.stopping = true;
    if (this.setupTimeout !== null) window.clearTimeout(this.setupTimeout);
    if (this.flushTimeout !== null) window.clearTimeout(this.flushTimeout);
    if (this.audioFlushTimeout !== null) window.clearTimeout(this.audioFlushTimeout);
    this.setupTimeout = null;
    this.flushTimeout = null;
    this.audioFlushTimeout = null;
    this.completeFlush();
    this.completeAudioFlush();

    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Transcription stopped");
    await this.releaseAudioCapture();
  }

  private completeFlush() {
    if (this.flushTimeout !== null) window.clearTimeout(this.flushTimeout);
    this.flushTimeout = null;
    const resolve = this.resolveFlush;
    this.resolveFlush = null;
    resolve?.();
  }

  private flushAudioInput() {
    const processor = this.audioProcessor;
    if (!processor) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.resolveAudioFlush = resolve;
      this.audioFlushTimeout = window.setTimeout(() => this.completeAudioFlush(), 500);
      processor.port.postMessage("flush");
    });
  }

  private completeAudioFlush() {
    if (this.audioFlushTimeout !== null) window.clearTimeout(this.audioFlushTimeout);
    this.audioFlushTimeout = null;
    const resolve = this.resolveAudioFlush;
    this.resolveAudioFlush = null;
    resolve?.();
  }

  private async releaseAudioCapture() {
    this.audioProcessor?.port.close();
    this.audioProcessor?.disconnect();
    this.audioSource?.disconnect();
    this.audioFilter?.disconnect();
    this.muteGain?.disconnect();
    this.audioProcessor = null;
    this.audioSource = null;
    this.audioFilter = null;
    this.muteGain = null;

    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;

    const context = this.audioContext;
    this.audioContext = null;
    if (context && context.state !== "closed") await context.close();
  }
}
