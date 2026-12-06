import { env, pipeline, type TextToAudioPipeline } from '@huggingface/transformers';

env.allowLocalModels = false;

if (env.backends?.onnx?.wasm) {
  const baseUrl = new URL(import.meta.env.BASE_URL || '/', self.location.origin).href;
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const suffix = hasWebGPU ? '.asyncify' : '';
  env.backends.onnx.wasm.wasmPaths = {
    mjs: new URL(`ort/ort-wasm-simd-threaded${suffix}.mjs`, baseUrl).href,
    wasm: new URL(`ort/ort-wasm-simd-threaded${suffix}.wasm`, baseUrl).href,
  };
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;
}

const MODEL_ID = 'onnx-community/Supertonic-TTS-2-ONNX';

let ttsPromise: Promise<TextToAudioPipeline> | null = null;
let activeDevice: 'webgpu' | 'wasm' = 'wasm';
const fileProgress = new Map<string, { loaded: number; total: number }>();
const voiceCache = new Map<string, Float32Array>();
const cancelledIds = new Set<number>();

async function detectBestDevice(): Promise<'webgpu' | 'wasm'> {
  try {
    const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown | null> } };
    if (nav.gpu) {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) return 'webgpu';
    }
  } catch {
    // Fallback to WASM
  }
  return 'wasm';
}

async function createSupertonicPipeline(forceWasm = false): Promise<TextToAudioPipeline> {
  const preferredDevice = forceWasm ? 'wasm' : await detectBestDevice();
  const progress_callback = (info: {
    status?: string;
    file?: string;
    loaded?: number;
    total?: number;
  }) => {
    if (
      info.file &&
      typeof info.loaded === 'number' &&
      typeof info.total === 'number' &&
      info.total > 0
    ) {
      fileProgress.set(info.file, { loaded: info.loaded, total: info.total });
      let loadedSum = 0;
      let totalSum = 0;
      for (const v of fileProgress.values()) {
        loadedSum += v.loaded;
        totalSum += v.total;
      }
      const pct = totalSum > 0 ? Math.min(99, Math.round((loadedSum / totalSum) * 100)) : 0;
      self.postMessage({ type: 'PROGRESS', progress: pct });
    }
  };

  const createTtsPipeline = pipeline as unknown as (
    task: 'text-to-speech',
    model: string,
    options: Record<string, unknown>
  ) => Promise<TextToAudioPipeline>;

  try {
    activeDevice = preferredDevice;
    return await createTtsPipeline('text-to-speech', MODEL_ID, {
      device: preferredDevice,
      dtype: 'fp32',
      progress_callback,
    });
  } catch {
    if (preferredDevice !== 'wasm') {
      activeDevice = 'wasm';
      return await createTtsPipeline('text-to-speech', MODEL_ID, {
        device: 'wasm',
        dtype: 'fp32',
        progress_callback,
      });
    }
    throw new Error('Could not initialize on-device Supertonic TTS model.');
  }
}

async function getTtsPipeline(): Promise<TextToAudioPipeline> {
  if (!ttsPromise) {
    ttsPromise = createSupertonicPipeline(false);
  }
  return ttsPromise;
}

async function getSpeakerEmbedding(voiceId: string): Promise<Float32Array> {
  const safeId = /^(F[1-5]|M[1-5])$/.test(voiceId) ? voiceId : 'F1';
  const cached = voiceCache.get(safeId);
  if (cached) return cached;

  const url = `https://huggingface.co/${MODEL_ID}/resolve/main/voices/${safeId}.bin`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Could not download voice ${safeId}`);
  }
  const buf = await resp.arrayBuffer();
  const vec = new Float32Array(buf);
  voiceCache.set(safeId, vec);
  return vec;
}

let synthQueue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as
    | { type: 'LOAD'; voiceId?: string }
    | { type: 'CANCEL'; jobId: number }
    | {
        type: 'SYNTH';
        jobId: number;
        text: string;
        voiceId: string;
        speed: number;
        steps: number;
      };

  if (data.type === 'CANCEL') {
    cancelledIds.add(data.jobId);
    return;
  }

  if (data.type === 'LOAD') {
    synthQueue = synthQueue.then(async () => {
      try {
        await Promise.all([
          getTtsPipeline(),
          getSpeakerEmbedding(data.voiceId || 'F1'),
        ]);
        self.postMessage({ type: 'READY' });
      } catch (err) {
        ttsPromise = null;
        self.postMessage({
          type: 'ERROR',
          error:
            err instanceof Error ? err.message : 'Failed to load on-device Supertonic voice.',
        });
      }
    });
    return;
  }

  if (data.type === 'SYNTH') {
    synthQueue = synthQueue.then(async () => {
      if (cancelledIds.has(data.jobId)) {
        cancelledIds.delete(data.jobId);
        return;
      }

      try {
        let tts = await getTtsPipeline();
        const speaker = await getSpeakerEmbedding(data.voiceId || 'F1');

        if (cancelledIds.has(data.jobId)) {
          cancelledIds.delete(data.jobId);
          return;
        }

        const cleanInput = data.text.trim();
        const wrappedInput = `<en>${cleanInput}</en>`;

        let rawAudio;
        try {
          rawAudio = await tts(wrappedInput, {
            speaker_embeddings: speaker,
            num_inference_steps: data.steps,
            speed: data.speed,
          });
        } catch (inferErr) {
          // If WebGPU runtime fails mid-inference on a specific browser/GPU, cleanly retry once on WASM
          if (activeDevice === 'webgpu') {
            ttsPromise = createSupertonicPipeline(true);
            tts = await ttsPromise;
            rawAudio = await tts(wrappedInput, {
              speaker_embeddings: speaker,
              num_inference_steps: data.steps,
              speed: data.speed,
            });
          } else {
            throw inferErr;
          }
        }

        if (cancelledIds.has(data.jobId)) {
          cancelledIds.delete(data.jobId);
          return;
        }

        const rawSamples = Array.isArray(rawAudio.audio) ? rawAudio.audio[0] : rawAudio.audio;
        const samples = new Float32Array(rawSamples);
        self.postMessage({ type: 'READY' });
        const workerScope = self as unknown as {
          postMessage: (message: unknown, transfer?: Transferable[]) => void;
        };
        workerScope.postMessage(
          {
            type: 'AUDIO',
            jobId: data.jobId,
            audio: samples,
            sampleRate: rawAudio.sampling_rate,
          },
          [samples.buffer]
        );
      } catch (err) {
        self.postMessage({
          type: 'ERROR',
          jobId: data.jobId,
          error: err instanceof Error ? err.message : 'Supertonic synthesis failed.',
        });
      }
    });
  }
});
