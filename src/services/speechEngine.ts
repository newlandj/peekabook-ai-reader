import type { PhonicsChunk, WordToken } from '../types/book';
import { normalizeWord } from './phonicsEngine';

export type SpeechSpeed = 'slow' | 'normal';

let activePlaybackId = 0;
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playSoftTapTone(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.06);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
  } catch {
    // Ignore audio context restriction errors
  }
}

export function playCelebrationChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const start = ctx.currentTime + idx * 0.09;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.08, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });
  } catch {
    // Ignore audio context restriction errors
  }
}

function selectWarmEnglishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  const preferredNames = [
    'Samantha',
    'Google US English',
    'Karen',
    'Daniel',
    'Jenny',
    'Aria',
    'Moira',
    'Tessa',
  ];

  for (const pref of preferredNames) {
    const hit = voices.find((v) => v.name.includes(pref) && v.lang.startsWith('en'));
    if (hit) return hit;
  }
  return (
    voices.find((v) => v.lang === 'en-US') ??
    voices.find((v) => v.lang.startsWith('en')) ??
    voices[0]
  );
}

export function stopAllSpeech(): void {
  activePlaybackId += 1;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function speakUtterance(
  text: string,
  rate: number,
  sessionId: number,
  pitch = 1.04
): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve();
      return;
    }
    if (sessionId !== activePlaybackId) {
      resolve();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    const voice = selectWarmEnglishVoice();
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || 'en-US';
    utterance.rate = rate;
    utterance.pitch = pitch;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };

    utterance.onend = finish;
    utterance.onerror = finish;
    // Safety timeout in case mobile browsers drop onend occasionally
    const safetyMs = Math.max(1800, text.length * 160);
    setTimeout(finish, safetyMs);

    window.speechSynthesis.speak(utterance);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function speakPhonicsAndWord(
  word: WordToken,
  options: {
    speed: SpeechSpeed;
    onChunkActive: (chunkIndex: number | null) => void;
    onWholeWordActive?: (active: boolean) => void;
    onDone: () => void;
  }
): Promise<void> {
  stopAllSpeech();
  const sessionId = activePlaybackId;
  const chunkRate = options.speed === 'slow' ? 0.72 : 0.85;
  const wordRate = options.speed === 'slow' ? 0.78 : 0.92;
  const cleanSpeak = word.text.replace(/[^a-zA-Z0-9'-]/g, '') || word.text;

  // 1. Always say the whole word first
  options.onChunkActive(null);
  options.onWholeWordActive?.(true);
  await speakUtterance(cleanSpeak, wordRate, sessionId, 1.04);
  if (sessionId !== activePlaybackId) return;
  options.onWholeWordActive?.(false);

  // Single-chunk words ("a", "I") don't need a second pass
  if (word.phonicsChunks.length <= 1) {
    if (sessionId === activePlaybackId) {
      options.onChunkActive(null);
      options.onDone();
    }
    return;
  }

  await sleep(240);

  // 2. Then sound out each phonics chunk sequentially
  for (let i = 0; i < word.phonicsChunks.length; i++) {
    if (sessionId !== activePlaybackId) return;
    options.onChunkActive(i);
    await speakUtterance(word.phonicsChunks[i].soundSpeak, chunkRate, sessionId, 1.06);
    if (sessionId !== activePlaybackId) return;
    await sleep(170);
  }

  if (sessionId === activePlaybackId) {
    options.onChunkActive(null);
    options.onWholeWordActive?.(false);
    options.onDone();
  }
}

export async function speakSinglePhonicsChunk(
  chunk: PhonicsChunk,
  speed: SpeechSpeed
): Promise<void> {
  stopAllSpeech();
  const sessionId = activePlaybackId;
  await speakUtterance(chunk.soundSpeak, speed === 'slow' ? 0.7 : 0.82, sessionId, 1.06);
}

export async function speakSingleWordOnly(
  word: WordToken,
  speed: SpeechSpeed
): Promise<void> {
  stopAllSpeech();
  const sessionId = activePlaybackId;
  const cleanSpeak = word.text.replace(/[^a-zA-Z0-9'-]/g, '') || word.text;
  await speakUtterance(cleanSpeak, speed === 'slow' ? 0.74 : 0.9, sessionId, 1.05);
}

export async function readWholePageAloud(
  words: WordToken[],
  startIndex: number,
  options: {
    speed: SpeechSpeed;
    onWordIndex: (idx: number) => void;
    onDone: () => void;
  }
): Promise<void> {
  stopAllSpeech();
  const sessionId = activePlaybackId;
  const rate = options.speed === 'slow' ? 0.72 : 0.88;

  for (let i = startIndex; i < words.length; i++) {
    if (sessionId !== activePlaybackId) return;
    options.onWordIndex(i);
    const clean = words[i].text.replace(/[^a-zA-Z0-9'-]/g, '') || words[i].text;
    await speakUtterance(clean, rate, sessionId, 1.05);
    if (sessionId !== activePlaybackId) return;
    const pauseMs = /[.!?]$/.test(words[i].text) ? 280 : 90;
    await sleep(pauseMs);
  }

  if (sessionId === activePlaybackId) {
    options.onDone();
  }
}

// --- Fuzzy Voice Follow-Along Matcher ---

const HOMOPHONES: Record<string, string[]> = {
  to: ['two', 'too'],
  two: ['to', 'too'],
  too: ['to', 'two'],
  for: ['four'],
  four: ['for'],
  see: ['sea'],
  sea: ['see'],
  red: ['read'],
  read: ['red'],
  one: ['won'],
  won: ['one'],
  sun: ['son'],
  son: ['sun'],
  blue: ['blew'],
  blew: ['blue'],
  no: ['know'],
  know: ['no'],
  by: ['bye', 'buy'],
  bye: ['by', 'buy'],
  are: ['our'],
  here: ['hear'],
  hear: ['here'],
  there: ['their', "they're"],
  their: ['there', "they're"],
  wood: ['would'],
  would: ['wood'],
  tail: ['tale'],
  tale: ['tail'],
  sail: ['sale'],
  night: ['knight'],
  bear: ['bare'],
  ate: ['eight'],
  eight: ['ate'],
  be: ['bee'],
  bee: ['be'],
  in: ['inn'],
  hi: ['high'],
  eye: ['i'],
  i: ['eye'],
};

function consonantSkeleton(s: string): string {
  return s.replace(/[aeiouyw]/g, '').replace(/(.)\1+/g, '$1');
}

function editDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0)
  );
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[a.length][b.length];
}

export function doesSpokenMatchTarget(spokenRaw: string, targetNormalized: string): boolean {
  const spoken = normalizeWord(spokenRaw).replace(/'/g, '');
  const target = targetNormalized.replace(/'/g, '');
  if (!spoken || !target) return false;
  if (spoken === target) return true;
  if (HOMOPHONES[target]?.includes(spoken)) return true;

  // Handle common toddler approximations ("wabbit" for "rabbit", "fwog" for "frog")
  const toddlerFixed = spoken.replace(/^w/, 'r').replace(/w/g, 'l');
  if (toddlerFixed === target) return true;

  if (target.length >= 3 && spoken.length >= 3 && spoken[0] === target[0]) {
    if (editDistance(spoken, target) <= 1) return true;
  }

  if (target.length >= 4) {
    if (editDistance(spoken, target) <= 1) return true;
    const skelA = consonantSkeleton(spoken);
    const skelB = consonantSkeleton(target);
    if (skelB.length >= 2 && skelA === skelB) return true;
  }
  return false;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const mics = all.filter((d) => d.kind === 'audioinput');
    return mics.map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${idx + 1}`,
    }));
  } catch {
    return [];
  }
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof Worker !== 'undefined'
  );
}

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === 16000) {
    return new Float32Array(input);
  }
  const ratio = inputRate / 16000;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

function concatFloat32(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

let sharedWorker: Worker | null = null;
let sharedModelReady = false;

function getSharedAsrWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('../workers/asr.worker.ts', import.meta.url), {
      type: 'module',
    });
  }
  return sharedWorker;
}

export class VoiceFollowAlongController {
  private active = false;
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private zeroGain: GainNode | null = null;
  private workerMessageHandler: ((ev: MessageEvent) => void) | null = null;

  async start(callbacks: {
    deviceId?: string;
    tryMatchToken: (token: string) => boolean;
    onHeardTranscript: (heardText: string) => void;
    onLevel: (level: number) => void;
    onModelProgress?: (progress: number | null) => void;
    onDeviceInfo: (info: {
      activeLabel: string;
      activeDeviceId: string;
      devices: AudioInputDeviceInfo[];
    }) => void;
    onStatus: (
      status: 'listening' | 'unsupported' | 'denied' | 'error',
      message?: string
    ) => void;
  }): Promise<void> {
    this.stop();

    if (!isSpeechRecognitionSupported()) {
      callbacks.onStatus(
        'unsupported',
        'Microphone capture or Web Workers are unavailable in this browser. Tap any word or use Next Word.'
      );
      return;
    }

    this.active = true;

    // 1. Create AudioContext synchronously during user gesture
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) {
      this.active = false;
      callbacks.onStatus('unsupported', 'Web Audio API is unavailable in this browser.');
      return;
    }

    let ctx: AudioContext;
    try {
      ctx = new Ctx({ sampleRate: 16000 });
    } catch {
      ctx = new Ctx();
    }
    this.audioCtx = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    // 2. Acquire selected microphone MediaStream
    try {
      const audioConstraints: MediaTrackConstraints | boolean =
        callbacks.deviceId && callbacks.deviceId !== 'default'
          ? {
              deviceId: { exact: callbacks.deviceId },
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            }
          : {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            };

      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });
    } catch (err) {
      if (!this.active) return;
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'OverconstrainedError' && callbacks.deviceId) {
        await this.start({ ...callbacks, deviceId: undefined });
        return;
      }
      this.active = false;
      this.cleanupMedia();
      callbacks.onStatus(
        errName === 'NotAllowedError' || errName === 'PermissionDeniedError' ? 'denied' : 'error',
        errName === 'NotAllowedError' || errName === 'PermissionDeniedError'
          ? 'Microphone access was blocked. Allow microphone permission or tap words directly.'
          : 'Could not open the selected microphone. Check your audio input device.'
      );
      return;
    }

    if (!this.active) {
      this.cleanupMedia();
      return;
    }

    // Report exact active mic name & full device list
    const track = this.micStream.getAudioTracks()[0];
    const settings = track?.getSettings?.();
    const devices = await listAudioInputDevices();
    const activeDeviceId = settings?.deviceId || callbacks.deviceId || 'default';
    const matchedDev = devices.find((d) => d.deviceId === activeDeviceId);
    const activeLabel =
      track?.label || matchedDev?.label || devices[0]?.label || 'Default Microphone';
    callbacks.onDeviceInfo({ activeLabel, activeDeviceId, devices });

    // 3. Connect local Whisper Tiny Web Worker
    const worker = getSharedAsrWorker();
    let workerBusy = false;
    let jobCounter = 0;
    let utteranceId = 1;
    const consumedByUtterance = new Map<number, number>();

    callbacks.onModelProgress?.(sharedModelReady ? null : 0);

    this.workerMessageHandler = (ev: MessageEvent) => {
      if (!this.active) return;
      const msg = ev.data as
        | { type: 'PROGRESS'; progress: number }
        | { type: 'READY' }
        | { type: 'COMPLETE'; text: string; jobId: number; utteranceId: number }
        | { type: 'ERROR'; error: string; jobId?: number };

      if (msg.type === 'PROGRESS') {
        callbacks.onModelProgress?.(msg.progress);
        return;
      }
      if (msg.type === 'READY') {
        sharedModelReady = true;
        callbacks.onModelProgress?.(null);
        return;
      }
      if (msg.type === 'COMPLETE') {
        workerBusy = false;
        sharedModelReady = true;
        callbacks.onModelProgress?.(null);

        if (msg.text) {
          callbacks.onHeardTranscript(msg.text);
          const tokens = msg.text
            .split(/\s+/)
            .map((t) => normalizeWord(t))
            .filter(Boolean);

          const startFrom = consumedByUtterance.get(msg.utteranceId) ?? 0;
          for (let tIdx = startFrom; tIdx < tokens.length; tIdx++) {
            if (callbacks.tryMatchToken(tokens[tIdx])) {
              consumedByUtterance.set(msg.utteranceId, tIdx + 1);
            }
          }
        }
        return;
      }
      if (msg.type === 'ERROR') {
        workerBusy = false;
        if (typeof msg.jobId !== 'number') {
          this.active = false;
          this.cleanupMedia();
          callbacks.onModelProgress?.(null);
          callbacks.onStatus(
            'error',
            `On-device voice model error: ${msg.error}. You can tap any word or use Next Word.`
          );
        }
      }
    };

    worker.addEventListener('message', this.workerMessageHandler);
    if (!sharedModelReady) {
      worker.postMessage({ type: 'LOAD' });
    }

    // 4. Stream 16kHz mono PCM with VAD chunking directly into Whisper worker
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const source = ctx.createMediaStreamSource(this.micStream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;

    this.sourceNode = source;
    this.processor = processor;
    this.zeroGain = zeroGain;

    const preRollChunks: Float32Array[] = [];
    let utteranceChunks: Float32Array[] = [];
    let utteranceSampleCount = 0;
    let inSpeech = false;
    let lastSpeechMs = 0;
    let lastInferMs = 0;
    let samplesAtLastInfer = 0;

    const SPEECH_RMS_THRESHOLD = 0.015;
    const SILENCE_COMMIT_MS = 550;
    const STREAM_INTERVAL_MS = 850;
    const MAX_UTTERANCE_SAMPLES = 16000 * 5.5;
    const MIN_RUN_SAMPLES = 16000 * 0.35;

    const dispatchInference = (samples: Float32Array, uttId: number) => {
      if (!sharedModelReady || workerBusy || samples.length < MIN_RUN_SAMPLES) return false;
      workerBusy = true;
      jobCounter += 1;
      worker.postMessage(
        {
          type: 'RUN',
          audio: samples,
          jobId: jobCounter,
          utteranceId: uttId,
        },
        [samples.buffer]
      );
      return true;
    };

    processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      const raw = ev.inputBuffer.getChannelData(0);

      let sum = 0;
      for (let i = 0; i < raw.length; i++) {
        const v = raw[i];
        sum += v * v;
      }
      const rms = Math.sqrt(sum / raw.length);
      callbacks.onLevel(Math.min(1, rms * 5.5));

      const chunk16k = downsampleTo16k(raw, ctx.sampleRate);
      const now = performance.now();

      if (rms > SPEECH_RMS_THRESHOLD) {
        if (!inSpeech) {
          inSpeech = true;
          utteranceChunks = [...preRollChunks];
          utteranceSampleCount = utteranceChunks.reduce((acc, c) => acc + c.length, 0);
          samplesAtLastInfer = 0;
          lastInferMs = now;
        }
        lastSpeechMs = now;
      }

      if (inSpeech) {
        utteranceChunks.push(chunk16k);
        utteranceSampleCount += chunk16k.length;

        // Roll forward if a child reads continuously without pausing
        if (utteranceSampleCount > MAX_UTTERANCE_SAMPLES) {
          const combined = concatFloat32(utteranceChunks);
          const tail = combined.slice(combined.length - 16000 * 1.2);
          utteranceChunks = [tail];
          utteranceSampleCount = tail.length;
          utteranceId += 1;
          samplesAtLastInfer = 0;
        }

        const silenceElapsed = now - lastSpeechMs;
        if (silenceElapsed >= SILENCE_COMMIT_MS) {
          // Final pass for this spoken phrase
          inSpeech = false;
          if (utteranceSampleCount > samplesAtLastInfer && sharedModelReady) {
            const audioCopy = concatFloat32(utteranceChunks);
            dispatchInference(audioCopy, utteranceId);
          }
          utteranceChunks = [];
          utteranceSampleCount = 0;
          samplesAtLastInfer = 0;
          utteranceId += 1;
        } else if (
          now - lastInferMs >= STREAM_INTERVAL_MS &&
          utteranceSampleCount >= MIN_RUN_SAMPLES &&
          utteranceSampleCount > samplesAtLastInfer
        ) {
          const audioCopy = concatFloat32(utteranceChunks);
          if (dispatchInference(audioCopy, utteranceId)) {
            lastInferMs = now;
            samplesAtLastInfer = utteranceSampleCount;
          }
        }
      } else {
        preRollChunks.push(chunk16k);
        if (preRollChunks.length > 2) {
          preRollChunks.shift();
        }
      }
    };

    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(ctx.destination);

    callbacks.onStatus('listening');
  }

  private cleanupMedia(): void {
    if (this.workerMessageHandler && sharedWorker) {
      sharedWorker.removeEventListener('message', this.workerMessageHandler);
      this.workerMessageHandler = null;
    }
    if (this.processor) {
      try {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      } catch {
        // Ignore
      }
      this.processor = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode = null;
    }
    if (this.zeroGain) {
      try {
        this.zeroGain.disconnect();
      } catch {
        // Ignore
      }
      this.zeroGain = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }

  stop(): void {
    this.active = false;
    this.cleanupMedia();
  }
}


