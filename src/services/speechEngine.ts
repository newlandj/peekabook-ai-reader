import type { PhonicsChunk, WordToken } from '../types/book';
import { normalizeWord } from './phonicsEngine';

export type SpeechSpeed = 'slow' | 'normal';
export type SupertonicVoiceId = 'F1' | 'F2' | 'F3' | 'M1' | 'M2' | 'M3';
export type TtsVoiceOption = SupertonicVoiceId | 'device';

export const SUPERTONIC_VOICES: { id: SupertonicVoiceId; label: string }[] = [
  { id: 'F1', label: 'Clara · Warm Storyteller' },
  { id: 'F2', label: 'Sunny · Gentle & Bright' },
  { id: 'F3', label: 'Maya · Expressive' },
  { id: 'M1', label: 'Oliver · Calm Storyteller' },
  { id: 'M2', label: 'Arthur · Warm & Deep' },
  { id: 'M3', label: 'Leo · Friendly' },
];

export interface TtsStatusSnapshot {
  state: 'idle' | 'loading' | 'ready' | 'error';
  progress: number | null;
  error?: string;
}

let activePlaybackId = 0;
let sharedAudioCtx: AudioContext | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
let activeTimelineTimer: number | null = null;
let activeResolvePlay: (() => void) | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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

// --- Supertonic 2 On-Device Neural TTS Manager ---

interface CachedTtsAudio {
  samples: Float32Array;
  sampleRate: number;
}

let sharedTtsWorker: Worker | null = null;
let ttsJobCounter = 0;
let ttsSnapshot: TtsStatusSnapshot = { state: 'idle', progress: null };
const ttsListeners = new Set<(snap: TtsStatusSnapshot) => void>();
const ttsAudioCache = new Map<string, CachedTtsAudio>();
const pendingTtsJobs = new Map<
  number,
  {
    cacheKey: string;
    resolve: (audio: CachedTtsAudio) => void;
    reject: (err: Error) => void;
  }
>();
const inFlightCacheLookups = new Map<string, Promise<CachedTtsAudio>>();

function emitTtsStatus(next: TtsStatusSnapshot): void {
  ttsSnapshot = next;
  ttsListeners.forEach((cb) => cb(next));
}

export function getTtsStatus(): TtsStatusSnapshot {
  return ttsSnapshot;
}

export function subscribeTtsStatus(cb: (snap: TtsStatusSnapshot) => void): () => void {
  ttsListeners.add(cb);
  cb(ttsSnapshot);
  return () => {
    ttsListeners.delete(cb);
  };
}

export async function isSupertonicCachedInBrowser(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    return keys.some(
      (req) => req.url.includes('Supertonic-TTS-2-ONNX') && req.url.includes('voice_decoder')
    );
  } catch {
    return false;
  }
}

function getOrCreateTtsWorker(): Worker {
  if (!sharedTtsWorker) {
    sharedTtsWorker = new Worker(new URL('../workers/tts.worker.ts', import.meta.url), {
      type: 'module',
    });
    sharedTtsWorker.addEventListener('message', (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'PROGRESS'; progress: number }
        | { type: 'READY' }
        | { type: 'AUDIO'; jobId: number; audio: Float32Array; sampleRate: number }
        | { type: 'ERROR'; jobId?: number; error: string };

      if (msg.type === 'PROGRESS') {
        if (ttsSnapshot.state !== 'ready') {
          emitTtsStatus({ state: 'loading', progress: msg.progress });
        }
        return;
      }

      if (msg.type === 'READY') {
        emitTtsStatus({ state: 'ready', progress: null });
        return;
      }

      if (msg.type === 'AUDIO') {
        const pending = pendingTtsJobs.get(msg.jobId);
        if (pending) {
          pendingTtsJobs.delete(msg.jobId);
          const item: CachedTtsAudio = {
            samples: msg.audio,
            sampleRate: msg.sampleRate,
          };
          // Keep LRU cache bounded
          if (ttsAudioCache.size > 80) {
            const firstKey = ttsAudioCache.keys().next().value;
            if (firstKey) ttsAudioCache.delete(firstKey);
          }
          ttsAudioCache.set(pending.cacheKey, item);
          pending.resolve(item);
        }
        return;
      }

      if (msg.type === 'ERROR') {
        if (typeof msg.jobId === 'number') {
          const pending = pendingTtsJobs.get(msg.jobId);
          if (pending) {
            pendingTtsJobs.delete(msg.jobId);
            pending.reject(new Error(msg.error));
          }
        } else {
          emitTtsStatus({ state: 'error', progress: null, error: msg.error });
        }
      }
    });
  }
  return sharedTtsWorker;
}

export function preloadSupertonicVoice(voiceId: SupertonicVoiceId = 'F1'): void {
  if (typeof Worker === 'undefined') return;
  if (ttsSnapshot.state === 'ready' || ttsSnapshot.state === 'loading') return;
  emitTtsStatus({ state: 'loading', progress: 0 });
  const worker = getOrCreateTtsWorker();
  worker.postMessage({ type: 'LOAD', voiceId });
}

function synthesizeWithSupertonic(
  text: string,
  voiceId: SupertonicVoiceId,
  speedNum: number,
  steps = 5
): Promise<CachedTtsAudio> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new Error('Web Workers are unavailable in this browser.'));
  }

  const cacheKey = `${voiceId}|${speedNum.toFixed(2)}|${steps}|${text}`;
  const cached = ttsAudioCache.get(cacheKey);
  if (cached) {
    ttsAudioCache.delete(cacheKey);
    ttsAudioCache.set(cacheKey, cached);
    return Promise.resolve(cached);
  }

  const existingInFlight = inFlightCacheLookups.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  if (ttsSnapshot.state === 'idle' || ttsSnapshot.state === 'error') {
    emitTtsStatus({ state: 'loading', progress: 0 });
  }

  const worker = getOrCreateTtsWorker();
  const jobId = ++ttsJobCounter;

  const promise = new Promise<CachedTtsAudio>((resolve, reject) => {
    pendingTtsJobs.set(jobId, { cacheKey, resolve, reject });
    worker.postMessage({
      type: 'SYNTH',
      jobId,
      text,
      voiceId,
      speed: speedNum,
      steps,
    });
  }).finally(() => {
    inFlightCacheLookups.delete(cacheKey);
  });

  inFlightCacheLookups.set(cacheKey, promise);
  return promise;
}

function estimateWordWeight(word: WordToken): number {
  const clean = word.normalized.replace(/[^a-z]/g, '');
  const vowelGroups = (clean.match(/[aeiouy]+/g) ?? []).length;
  const syllables = Math.max(1, vowelGroups);
  const punctPause = /[,;:]$/.test(word.text) ? 1.4 : /[.!?]$/.test(word.text) ? 0.6 : 0;
  return Math.max(1.5, syllables * 1.9 + clean.length * 0.35 + punctPause);
}

function playPcmAudio(
  audio: CachedTtsAudio,
  sessionId: number,
  wordTimeline?: {
    words: WordToken[];
    onWordIndex: (idx: number) => void;
  }
): Promise<void> {
  return new Promise((resolve) => {
    if (sessionId !== activePlaybackId) {
      resolve();
      return;
    }

    const ctx = getAudioContext();
    if (!ctx) {
      resolve();
      return;
    }

    const playNow = () => {
      if (sessionId !== activePlaybackId) {
        resolve();
        return;
      }

      const { samples, sampleRate } = audio;
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      buf.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.connect(ctx.destination);
      activeBufferSource = source;

      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (activeBufferSource === source) activeBufferSource = null;
        if (activeTimelineTimer !== null) {
          window.clearInterval(activeTimelineTimer);
          activeTimelineTimer = null;
        }
        if (activeResolvePlay === finish) activeResolvePlay = null;
        resolve();
      };
      activeResolvePlay = finish;

      if (wordTimeline && wordTimeline.words.length > 0) {
        // Detect leading/trailing silence boundaries so word highlights align with speech
        let firstActiveSample = 0;
        let lastActiveSample = samples.length - 1;
        const thresh = 0.012;
        while (firstActiveSample < samples.length && Math.abs(samples[firstActiveSample]) < thresh) {
          firstActiveSample++;
        }
        while (lastActiveSample > firstActiveSample && Math.abs(samples[lastActiveSample]) < thresh) {
          lastActiveSample--;
        }

        const startSec = firstActiveSample / sampleRate;
        const endSec = Math.max(startSec + 0.15, lastActiveSample / sampleRate);
        const spokenDuration = endSec - startSec;

        const weights = wordTimeline.words.map(estimateWordWeight);
        const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
        const ranges: { start: number; end: number; wordIndex: number }[] = [];
        let acc = startSec;
        wordTimeline.words.forEach((w, idx) => {
          const dur = (weights[idx] / totalWeight) * spokenDuration;
          ranges.push({ start: acc, end: acc + dur, wordIndex: w.index });
          acc += dur;
        });

        const startedAtCtx = ctx.currentTime;
        let lastEmittedWord = -1;

        wordTimeline.onWordIndex(wordTimeline.words[0].index);
        lastEmittedWord = wordTimeline.words[0].index;

        activeTimelineTimer = window.setInterval(() => {
          if (sessionId !== activePlaybackId) {
            finish();
            return;
          }
          const elapsed = ctx.currentTime - startedAtCtx;
          const hit =
            ranges.find((r) => elapsed >= r.start && elapsed < r.end) ??
            (elapsed >= endSec ? ranges[ranges.length - 1] : ranges[0]);
          if (hit && hit.wordIndex !== lastEmittedWord) {
            lastEmittedWord = hit.wordIndex;
            wordTimeline.onWordIndex(hit.wordIndex);
          }
        }, 35);
      }

      source.onended = finish;
      source.start();
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(playNow)
        .catch(() => playNow());
    } else {
      playNow();
    }
  });
}

// --- Browser SpeechSynthesis Fallback ---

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
  if (activeTimelineTimer !== null) {
    window.clearInterval(activeTimelineTimer);
    activeTimelineTimer = null;
  }
  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
    } catch {
      // Ignore already-stopped source
    }
    activeBufferSource = null;
  }
  if (activeResolvePlay) {
    activeResolvePlay();
    activeResolvePlay = null;
  }
  if (sharedTtsWorker && pendingTtsJobs.size > 0) {
    for (const [jobId, job] of pendingTtsJobs.entries()) {
      sharedTtsWorker.postMessage({ type: 'CANCEL', jobId });
      job.reject(new Error('Cancelled'));
    }
    pendingTtsJobs.clear();
  }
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
    const safetyMs = Math.max(1800, text.length * 160);
    setTimeout(finish, safetyMs);

    window.speechSynthesis.speak(utterance);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function speakTextSmart(
  text: string,
  options: {
    voiceOption: TtsVoiceOption;
    speedNum: number;
    deviceRate: number;
    sessionId: number;
    steps?: number;
    wordTimeline?: {
      words: WordToken[];
      onWordIndex: (idx: number) => void;
    };
  }
): Promise<void> {
  if (options.sessionId !== activePlaybackId) return;

  if (options.voiceOption !== 'device') {
    try {
      const audio = await synthesizeWithSupertonic(
        text,
        options.voiceOption,
        options.speedNum,
        options.steps ?? 5
      );
      if (options.sessionId !== activePlaybackId) return;
      await playPcmAudio(audio, options.sessionId, options.wordTimeline);
      return;
    } catch {
      if (options.sessionId !== activePlaybackId) return;
      // Seamless fallback to device speechSynthesis if worker/offline fails
    }
  }

  if (options.wordTimeline && options.wordTimeline.words.length > 0) {
    for (const w of options.wordTimeline.words) {
      if (options.sessionId !== activePlaybackId) return;
      options.wordTimeline.onWordIndex(w.index);
      const clean = w.text.replace(/[^a-zA-Z0-9'-]/g, '') || w.text;
      await speakUtterance(clean, options.deviceRate, options.sessionId, 1.05);
      if (options.sessionId !== activePlaybackId) return;
      await sleep(/[.!?]$/.test(w.text) ? 240 : 80);
    }
  } else {
    await speakUtterance(text, options.deviceRate, options.sessionId, 1.04);
  }
}

export async function speakPhonicsAndWord(
  word: WordToken,
  options: {
    speed: SpeechSpeed;
    voiceOption?: TtsVoiceOption;
    onChunkActive: (chunkIndex: number | null) => void;
    onWholeWordActive?: (active: boolean) => void;
    onDone: () => void;
  }
): Promise<void> {
  stopAllSpeech();
  getAudioContext();
  const sessionId = activePlaybackId;
  const voiceOption = options.voiceOption ?? 'F1';
  const wordSpeedNum = options.speed === 'slow' ? 0.9 : 1.02;
  const chunkSpeedNum = options.speed === 'slow' ? 0.85 : 0.96;
  const chunkRate = options.speed === 'slow' ? 0.72 : 0.85;
  const wordRate = options.speed === 'slow' ? 0.78 : 0.92;
  const cleanSpeak = word.text.replace(/[^a-zA-Z0-9'-]/g, '') || word.text;
  const wordPrompt = voiceOption === 'device' ? cleanSpeak : `${cleanSpeak}.`;

  // Pre-synthesize phonics chunks in the background while the whole word loads/plays
  if (voiceOption !== 'device' && word.phonicsChunks.length > 1) {
    void (async () => {
      try {
        await synthesizeWithSupertonic(wordPrompt, voiceOption, wordSpeedNum, 5);
        for (const ch of word.phonicsChunks) {
          if (sessionId !== activePlaybackId) break;
          await synthesizeWithSupertonic(`${ch.soundSpeak}.`, voiceOption, chunkSpeedNum, 5);
        }
      } catch {
        // Fallback handled during playback
      }
    })();
  }

  // 1. Always say the whole word first
  options.onChunkActive(null);
  options.onWholeWordActive?.(true);
  await speakTextSmart(wordPrompt, {
    voiceOption,
    speedNum: wordSpeedNum,
    deviceRate: wordRate,
    sessionId,
    steps: 5,
  });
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

  await sleep(220);

  // 2. Then sound out each phonics chunk sequentially
  for (let i = 0; i < word.phonicsChunks.length; i++) {
    if (sessionId !== activePlaybackId) return;
    options.onChunkActive(i);
    const chunkPrompt =
      voiceOption === 'device'
        ? word.phonicsChunks[i].soundSpeak
        : `${word.phonicsChunks[i].soundSpeak}.`;
    await speakTextSmart(chunkPrompt, {
      voiceOption,
      speedNum: chunkSpeedNum,
      deviceRate: chunkRate,
      sessionId,
      steps: 5,
    });
    if (sessionId !== activePlaybackId) return;
    await sleep(160);
  }

  if (sessionId === activePlaybackId) {
    options.onChunkActive(null);
    options.onWholeWordActive?.(false);
    options.onDone();
  }
}

export async function speakSinglePhonicsChunk(
  chunk: PhonicsChunk,
  speed: SpeechSpeed,
  voiceOption: TtsVoiceOption = 'F1'
): Promise<void> {
  stopAllSpeech();
  getAudioContext();
  const sessionId = activePlaybackId;
  const prompt = voiceOption === 'device' ? chunk.soundSpeak : `${chunk.soundSpeak}.`;
  await speakTextSmart(prompt, {
    voiceOption,
    speedNum: speed === 'slow' ? 0.85 : 0.96,
    deviceRate: speed === 'slow' ? 0.7 : 0.82,
    sessionId,
    steps: 5,
  });
}

export async function speakSingleWordOnly(
  word: WordToken,
  speed: SpeechSpeed,
  voiceOption: TtsVoiceOption = 'F1'
): Promise<void> {
  stopAllSpeech();
  getAudioContext();
  const sessionId = activePlaybackId;
  const cleanSpeak = word.text.replace(/[^a-zA-Z0-9'-]/g, '') || word.text;
  const prompt = voiceOption === 'device' ? cleanSpeak : `${cleanSpeak}.`;
  await speakTextSmart(prompt, {
    voiceOption,
    speedNum: speed === 'slow' ? 0.9 : 1.02,
    deviceRate: speed === 'slow' ? 0.74 : 0.9,
    sessionId,
    steps: 5,
  });
}

function groupWordsIntoSentences(words: WordToken[]): WordToken[][] {
  const sentences: WordToken[][] = [];
  let cur: WordToken[] = [];
  for (const w of words) {
    cur.push(w);
    const endsSentence = /[.!?]["')\]]*$/.test(w.text);
    const tooLongAtBreak = w.lineBreakAfter && cur.length >= 10;
    if (endsSentence || tooLongAtBreak) {
      sentences.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) {
    sentences.push(cur);
  }
  return sentences;
}

export async function readWholePageAloud(
  words: WordToken[],
  startIndex: number,
  options: {
    speed: SpeechSpeed;
    voiceOption?: TtsVoiceOption;
    onWordIndex: (idx: number) => void;
    onDone: () => void;
  }
): Promise<void> {
  stopAllSpeech();
  getAudioContext();
  const sessionId = activePlaybackId;
  const voiceOption = options.voiceOption ?? 'F1';
  const speedNum = options.speed === 'slow' ? 0.9 : 1.04;
  const deviceRate = options.speed === 'slow' ? 0.72 : 0.88;

  const remaining = words.slice(startIndex);
  const sentences = groupWordsIntoSentences(remaining);

  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    if (sessionId !== activePlaybackId) return;
    const sentenceWords = sentences[sIdx];
    const sentenceText = sentenceWords.map((w) => w.text).join(' ');

    // Pre-synthesize the next sentence while this sentence synthesizes/plays
    const nextSentenceWords = sentences[sIdx + 1];
    if (voiceOption !== 'device' && nextSentenceWords) {
      const nextText = nextSentenceWords.map((w) => w.text).join(' ');
      void synthesizeWithSupertonic(sentenceText, voiceOption, speedNum, 6)
        .then(() => {
          if (sessionId === activePlaybackId) {
            return synthesizeWithSupertonic(nextText, voiceOption, speedNum, 6);
          }
          return undefined;
        })
        .catch(() => {});
    }

    await speakTextSmart(sentenceText, {
      voiceOption,
      speedNum,
      deviceRate,
      sessionId,
      steps: 6,
      wordTimeline: {
        words: sentenceWords,
        onWordIndex: options.onWordIndex,
      },
    });

    if (sessionId !== activePlaybackId) return;
    if (sIdx < sentences.length - 1) {
      await sleep(210);
    }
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
          if (consumedByUtterance.size > 12) {
            const oldestKey = consumedByUtterance.keys().next().value;
            if (typeof oldestKey === 'number') consumedByUtterance.delete(oldestKey);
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


