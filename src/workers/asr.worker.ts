import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';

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

const MODEL_ID = 'onnx-community/whisper-tiny.en';

let transcriberPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
const fileProgress = new Map<string, { loaded: number; total: number }>();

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

async function getTranscriber(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const device = await detectBestDevice();
      const progress_callback = (info: {
        status?: string;
        file?: string;
        loaded?: number;
        total?: number;
      }) => {
        if (info.file && typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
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

      const createAsrPipeline = pipeline as unknown as (
        task: 'automatic-speech-recognition',
        model: string,
        options: Record<string, unknown>
      ) => Promise<AutomaticSpeechRecognitionPipeline>;

      try {
        return await createAsrPipeline('automatic-speech-recognition', MODEL_ID, {
          device,
          dtype: {
            encoder_model: 'fp32',
            decoder_model_merged: 'q4',
          },
          progress_callback,
        });
      } catch {
        // Fallback cleanly to WASM q8 if WebGPU fails on specific hardware
        return await createAsrPipeline('automatic-speech-recognition', MODEL_ID, {
          device: 'wasm',
          dtype: 'q8',
          progress_callback,
        });
      }
    })();
  }
  return transcriberPromise;
}

self.addEventListener('message', async (event: MessageEvent) => {
  const data = event.data as
    | { type: 'LOAD' }
    | { type: 'RUN'; audio: Float32Array; jobId: number; utteranceId: number };

  if (data.type === 'LOAD') {
    try {
      await getTranscriber();
      self.postMessage({ type: 'READY' });
    } catch (err) {
      transcriberPromise = null;
      self.postMessage({
        type: 'ERROR',
        error: err instanceof Error ? err.message : 'Failed to load on-device voice model.',
      });
    }
    return;
  }

  if (data.type === 'RUN') {
    try {
      const transcriber = await getTranscriber();
      const result = await transcriber(data.audio);
      const rawText = Array.isArray(result) ? result[0]?.text ?? '' : result.text ?? '';
      const cleanText = rawText
        .replace(/\[.*?\]|\(.*?\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      self.postMessage({
        type: 'COMPLETE',
        text: cleanText,
        jobId: data.jobId,
        utteranceId: data.utteranceId,
      });
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        jobId: data.jobId,
        error: err instanceof Error ? err.message : 'Transcription failed.',
      });
    }
  }
});
