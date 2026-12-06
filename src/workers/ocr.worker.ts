import * as ort from 'onnxruntime-web/wasm';
import type { BboxNorm } from '../types/book';

const baseUrl = new URL(import.meta.env.BASE_URL || '/', self.location.origin).href;
ort.env.wasm.wasmPaths = {
  mjs: new URL('ort/ort-wasm-simd-threaded.mjs', baseUrl).href,
  wasm: new URL('ort/ort-wasm-simd-threaded.wasm', baseUrl).href,
};
ort.env.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;

const CACHE_NAME = 'peekabook-paddleocr-v5';
const DET_URL =
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main/detection/PP-OCRv5_mobile_det_infer.onnx';
const REC_URL =
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main/recognition/multi/en/v5/en_PP-OCRv5_mobile_rec_infer.onnx';
const DICT_URL =
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main/recognition/multi/en/v5/ppocrv5_en_dict.txt';

interface PaddleWordOut {
  text: string;
  conf: number;
  bbox: BboxNorm;
}

interface PaddleLineOut {
  words: PaddleWordOut[];
}

interface DetectedLineBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
  score: number;
}

interface LoadedModels {
  det: ort.InferenceSession;
  rec: ort.InferenceSession;
  vocab: string[];
}

let modelsPromise: Promise<LoadedModels> | null = null;
const downloadProgress = new Map<string, { loaded: number; total: number }>();

function emitProgress(jobId: number | undefined, progress: number, status: string): void {
  self.postMessage({
    type: 'PROGRESS',
    jobId,
    progress: Math.max(0, Math.min(100, Math.round(progress))),
    status,
  });
}

async function fetchWithCache(
  url: string,
  estimatedBytes: number,
  jobId?: number
): Promise<ArrayBuffer> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        return await cached.arrayBuffer();
      }
    }
  } catch {
    // CacheStorage unavailable; fall through to network fetch
  }

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to download OCR model (${resp.status})`);
  }

  const headerLen = Number(resp.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : estimatedBytes;
  downloadProgress.set(url, { loaded: 0, total });

  let buf: ArrayBuffer;
  if (resp.body) {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        downloadProgress.set(url, { loaded: received, total: Math.max(total, received) });

        let sumLoaded = 0;
        let sumTotal = 0;
        for (const item of downloadProgress.values()) {
          sumLoaded += item.loaded;
          sumTotal += item.total;
        }
        const pct = sumTotal > 0 ? Math.min(72, Math.round((sumLoaded / sumTotal) * 72)) : 15;
        emitProgress(jobId, Math.max(10, pct), 'Downloading PaddleOCR models...');
      }
    }

    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buf = merged.buffer;
  } else {
    buf = await resp.arrayBuffer();
  }

  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        url,
        new Response(buf.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );
    }
  } catch {
    // Ignore cache write quota errors
  }

  return buf;
}

async function ensureModels(jobId?: number): Promise<LoadedModels> {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      downloadProgress.set(DET_URL, { loaded: 0, total: 4_750_000 });
      downloadProgress.set(REC_URL, { loaded: 0, total: 7_860_000 });
      downloadProgress.set(DICT_URL, { loaded: 0, total: 1_500 });

      const [detBuf, recBuf, dictBuf] = await Promise.all([
        fetchWithCache(DET_URL, 4_750_000, jobId),
        fetchWithCache(REC_URL, 7_860_000, jobId),
        fetchWithCache(DICT_URL, 1_500, jobId),
      ]);

      emitProgress(jobId, 76, 'Starting PaddleOCR engine...');

      const dictText = new TextDecoder('utf-8').decode(dictBuf).replace(/\r\n/g, '\n');
      const dictLines = dictText.split('\n').filter((line) => line.length > 0);
      // PaddleOCR CTC vocabulary: [0] = <blank>, [1..N] = dict lines, [N+1] = ' ' (space)
      const vocab = ['', ...dictLines, ' '];

      const [det, rec] = await Promise.all([
        ort.InferenceSession.create(new Uint8Array(detBuf), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        }),
        ort.InferenceSession.create(new Uint8Array(recBuf), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        }),
      ]);

      return { det, rec, vocab };
    })().catch((err) => {
      modelsPromise = null;
      throw err;
    });
  }

  return modelsPromise;
}

function buildDetInputBgr(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  detW: number,
  detH: number,
  padW: number,
  padH: number
): Float32Array {
  const out = new Float32Array(1 * 3 * padH * padW);
  out.fill(1);
  const planeSize = padH * padW;
  const inv255 = 1 / 255;

  if (srcW === detW && srcH === detH) {
    for (let y = 0; y < detH; y++) {
      const srcRow = y * srcW;
      const dstRow = y * padW;
      for (let x = 0; x < detW; x++) {
        const p = (srcRow + x) * 4;
        const dst = dstRow + x;
        out[dst] = src[p + 2] * inv255;
        out[planeSize + dst] = src[p + 1] * inv255;
        out[2 * planeSize + dst] = src[p] * inv255;
      }
    }
    return out;
  }

  const scaleX = srcW / detW;
  const scaleY = srcH / detH;
  const x0Lut = new Uint16Array(detW);
  const x1Lut = new Uint16Array(detW);
  const fxLut = new Float32Array(detW);
  for (let x = 0; x < detW; x++) {
    const sx = Math.max(0, Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5));
    const x0 = Math.floor(sx);
    x0Lut[x] = x0;
    x1Lut[x] = x0 + 1 < srcW ? x0 + 1 : srcW - 1;
    fxLut[x] = sx - x0;
  }

  for (let y = 0; y < detH; y++) {
    const sy = Math.max(0, Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = y0 + 1 < srcH ? y0 + 1 : srcH - 1;
    const fy = sy - y0;
    const invFy = 1 - fy;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * padW;

    for (let x = 0; x < detW; x++) {
      const x0 = x0Lut[x];
      const x1 = x1Lut[x];
      const fx = fxLut[x];
      const invFx = 1 - fx;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const p00 = (row0 + x0) * 4;
      const p10 = (row0 + x1) * 4;
      const p01 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;
      const dst = dstRow + x;

      out[dst] = (src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11) * inv255;
      out[planeSize + dst] =
        (src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11) * inv255;
      out[2 * planeSize + dst] =
        (src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11) * inv255;
    }
  }

  return out;
}

function buildRecInputBgr(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  box: DetectedLineBox,
  innerW: number,
  recH: number,
  padPx: number,
  recW: number
): Float32Array {
  const plane = recH * recW;
  const out = new Float32Array(1 * 3 * plane);
  const inv255 = 1 / 255;

  // Estimate border background color from the 4 box corners so padding blends into paper OR dark art
  const cornerPts = [
    [box.x0, box.y0],
    [box.x1 - 1, box.y0],
    [box.x0, box.y1 - 1],
    [box.x1 - 1, box.y1 - 1],
  ];
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  for (const [px, py] of cornerPts) {
    const cx = Math.max(0, Math.min(srcW - 1, Math.round(px)));
    const cy = Math.max(0, Math.min(srcH - 1, Math.round(py)));
    const idx = (cy * srcW + cx) * 4;
    bgR += src[idx];
    bgG += src[idx + 1];
    bgB += src[idx + 2];
  }
  const fBgB = (bgB / 4) * inv255;
  const fBgG = (bgG / 4) * inv255;
  const fBgR = (bgR / 4) * inv255;

  out.fill(fBgB, 0, plane);
  out.fill(fBgG, plane, 2 * plane);
  out.fill(fBgR, 2 * plane, 3 * plane);

  const useOriented =
    Math.abs(box.angle) >= 0.045 && Math.abs(box.angle) <= 0.65 && box.w > box.h * 1.8;
  const cosA = useOriented ? Math.cos(box.angle) : 1;
  const sinA = useOriented ? Math.sin(box.angle) : 0;

  const spanU = box.w;
  const spanV = box.h;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let y = 0; y < recH; y++) {
    const vLocal = ((y + 0.5) / recH - 0.5) * spanV;
    const baseCx = box.cx - vLocal * sinA;
    const baseCy = box.cy + vLocal * cosA;
    const dstRow = y * recW + padPx;

    for (let x = 0; x < innerW; x++) {
      const uLocal = ((x + 0.5) / innerW - 0.5) * spanU;
      const sx = baseCx + uLocal * cosA;
      const sy = baseCy + uLocal * sinA;

      const xClamped = sx < 0 ? 0 : sx > maxX ? maxX : sx;
      const yClamped = sy < 0 ? 0 : sy > maxY ? maxY : sy;

      const x0 = Math.floor(xClamped);
      const y0 = Math.floor(yClamped);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = xClamped - x0;
      const fy = yClamped - y0;
      const invFx = 1 - fx;
      const invFy = 1 - fy;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const p00 = (y0 * srcW + x0) * 4;
      const p10 = (y0 * srcW + x1) * 4;
      const p01 = (y1 * srcW + x0) * 4;
      const p11 = (y1 * srcW + x1) * 4;
      const dst = dstRow + x;

      out[dst] = (src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11) * inv255;
      out[plane + dst] =
        (src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11) * inv255;
      out[2 * plane + dst] =
        (src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11) * inv255;
    }
  }

  return out;
}

/**
 * Splits a tall component if DBNet merged two stacked horizontal text lines across a clear gap.
 */
function splitStackedComponentIfNeeded(
  prob: Float32Array,
  padW: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  detW: number,
  detH: number,
  score: number
): Array<{ minX: number; maxX: number; minY: number; maxY: number; angle: number; score: number }> {
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;

  if (bh > 26 && bw / bh < 6.5) {
    const rowMax = new Float32Array(bh);
    for (let y = minY; y <= maxY; y++) {
      let maxP = 0;
      for (let x = minX; x <= maxX; x++) {
        const v = prob[y * padW + x];
        if (v > maxP) maxP = v;
      }
      rowMax[y - minY] = maxP;
    }

    // Look for a deep trough separating two strong text bands
    let bestSplit = -1;
    let lowestValley = 0.34;
    for (let ry = 6; ry < bh - 6; ry++) {
      if (rowMax[ry] < lowestValley) {
        let topPeak = 0;
        let botPeak = 0;
        for (let k = 0; k < ry; k++) if (rowMax[k] > topPeak) topPeak = rowMax[k];
        for (let k = ry + 1; k < bh; k++) if (rowMax[k] > botPeak) botPeak = rowMax[k];
        if (topPeak > 0.65 && botPeak > 0.65) {
          lowestValley = rowMax[ry];
          bestSplit = minY + ry;
        }
      }
    }

    if (bestSplit > minY + 4 && bestSplit < maxY - 4) {
      return [
        ...splitStackedComponentIfNeeded(
          prob,
          padW,
          minX,
          maxX,
          minY,
          bestSplit - 1,
          detW,
          detH,
          score
        ),
        ...splitStackedComponentIfNeeded(
          prob,
          padW,
          minX,
          maxX,
          bestSplit + 1,
          maxY,
          detW,
          detH,
          score
        ),
      ];
    }
  }

  return [{ minX, maxX, minY, maxY, angle: 0, score }];
}

let scratchVisited = new Uint8Array(0);
let scratchStack = new Int32Array(0);

function extractTextBoxesFromProbMap(
  prob: Float32Array,
  detW: number,
  detH: number,
  padW: number,
  origW: number,
  origH: number
): DetectedLineBox[] {
  const THRESH = 0.3;
  const BOX_SCORE_THRESH = 0.48;
  const totalPixels = detW * detH;
  if (scratchVisited.length < totalPixels) {
    scratchVisited = new Uint8Array(totalPixels);
    scratchStack = new Int32Array(totalPixels);
  } else {
    scratchVisited.fill(0, 0, totalPixels);
  }
  const visited = scratchVisited;
  const stack = scratchStack;
  const rawBoxes: DetectedLineBox[] = [];

  const scaleX = origW / detW;
  const scaleY = origH / detH;

  for (let y = 0; y < detH; y++) {
    for (let x = 0; x < detW; x++) {
      const startIdx = y * detW + x;
      if (visited[startIdx] || prob[y * padW + x] <= THRESH) continue;

      visited[startIdx] = 1;
      let sp = 0;
      stack[sp++] = startIdx;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;
      let pSum = 0;
      let sumX = 0;
      let sumY = 0;
      let sumXX = 0;
      let sumYY = 0;
      let sumXY = 0;

      while (sp > 0) {
        const cur = stack[--sp];
        const cx = cur % detW;
        const cy = (cur / detW) | 0;
        const pv = prob[cy * padW + cx];

        count++;
        pSum += pv;
        sumX += cx;
        sumY += cy;
        sumXX += cx * cx;
        sumYY += cy * cy;
        sumXY += cx * cy;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= detH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= detW) continue;
            const nIdx = ny * detW + nx;
            if (!visited[nIdx] && prob[ny * padW + nx] > THRESH) {
              visited[nIdx] = 1;
              stack[sp++] = nIdx;
            }
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const meanProb = pSum / Math.max(1, count);

      if (bw < 5 || bh < 5 || count < 14 || meanProb < BOX_SCORE_THRESH) continue;

      const meanX = sumX / count;
      const meanY = sumY / count;
      const mu20 = sumXX / count - meanX * meanX;
      const mu02 = sumYY / count - meanY * meanY;
      const mu11 = sumXY / count - meanX * meanY;
      const angle = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);

      const splits =
        Math.abs(angle) < 0.08
          ? splitStackedComponentIfNeeded(
              prob,
              padW,
              minX,
              maxX,
              minY,
              maxY,
              detW,
              detH,
              meanProb
            )
          : [{ minX, maxX, minY, maxY, angle, score: meanProb }];

      for (const seg of splits) {
        const segW = seg.maxX - seg.minX + 1;
        const segH = seg.maxY - seg.minY + 1;
        if (segW < 5 || segH < 5) continue;

        // DBNet unclip expansion to include full ascenders/descenders and word edges
        const area = segW * segH;
        const perimeter = 2 * (segW + segH);
        const dist = (area * 1.52) / Math.max(1, perimeter);
        const padX = Math.min(dist, segH * 0.72);
        const padY = Math.min(dist * 0.76, segH * 0.52);

        const x0 = Math.max(0, (seg.minX - padX) * scaleX);
        const y0 = Math.max(0, (seg.minY - padY) * scaleY);
        const x1 = Math.min(origW, (seg.maxX + 1 + padX) * scaleX);
        const y1 = Math.min(origH, (seg.maxY + 1 + padY) * scaleY);
        const w = x1 - x0;
        const h = y1 - y0;

        rawBoxes.push({
          x0,
          y0,
          x1,
          y1,
          cx: (x0 + x1) * 0.5,
          cy: (y0 + y1) * 0.5,
          w,
          h,
          angle: seg.angle || angle,
          score: seg.score,
        });
      }
    }
  }

  return rawBoxes;
}

function groupAndMergeReadingRows(boxes: DetectedLineBox[]): DetectedLineBox[][] {
  if (boxes.length === 0) return [];

  const sortedByY = [...boxes].sort((a, b) => a.cy - b.cy);
  const rows: DetectedLineBox[][] = [];

  for (const box of sortedByY) {
    let matchedRow: DetectedLineBox[] | null = null;
    for (const row of rows) {
      const rowCy = row.reduce((acc, item) => acc + item.cy, 0) / row.length;
      const rowAvgH = row.reduce((acc, item) => acc + item.h, 0) / row.length;
      const overlap =
        Math.min(box.y1, Math.max(...row.map((r) => r.y1))) -
        Math.max(box.y0, Math.min(...row.map((r) => r.y0)));
      const minH = Math.min(box.h, rowAvgH);

      if (overlap > minH * 0.42 || Math.abs(box.cy - rowCy) < minH * 0.46) {
        matchedRow = row;
        break;
      }
    }

    if (matchedRow) {
      matchedRow.push(box);
    } else {
      rows.push([box]);
    }
  }

  rows.sort((a, b) => {
    const cyA = a.reduce((s, r) => s + r.cy, 0) / a.length;
    const cyB = b.reduce((s, r) => s + r.cy, 0) / b.length;
    return cyA - cyB;
  });

  // Sort left-to-right within each row and merge tight adjacent fragments on the same baseline
  return rows.map((row) => {
    row.sort((a, b) => a.x0 - b.x0);
    const merged: DetectedLineBox[] = [];
    for (const cur of row) {
      const prev = merged[merged.length - 1];
      if (prev) {
        const gap = cur.x0 - prev.x1;
        const minH = Math.min(prev.h, cur.h);
        const maxH = Math.max(prev.h, cur.h);
        const vOverlap = Math.min(prev.y1, cur.y1) - Math.max(prev.y0, cur.y0);
        const bothFlat = Math.abs(prev.angle) < 0.06 && Math.abs(cur.angle) < 0.06;

        if (
          bothFlat &&
          gap >= -minH * 0.45 &&
          gap <= minH * 0.36 &&
          vOverlap > minH * 0.55 &&
          maxH <= minH * 1.45
        ) {
          const nx0 = Math.min(prev.x0, cur.x0);
          const ny0 = Math.min(prev.y0, cur.y0);
          const nx1 = Math.max(prev.x1, cur.x1);
          const ny1 = Math.max(prev.y1, cur.y1);
          merged[merged.length - 1] = {
            x0: nx0,
            y0: ny0,
            x1: nx1,
            y1: ny1,
            cx: (nx0 + nx1) * 0.5,
            cy: (ny0 + ny1) * 0.5,
            w: nx1 - nx0,
            h: ny1 - ny0,
            angle: 0,
            score: Math.max(prev.score, cur.score),
          };
          continue;
        }
      }
      merged.push(cur);
    }
    return merged;
  });
}

function decodeCtcWords(
  logits: Float32Array,
  T: number,
  C: number,
  vocab: string[],
  box: DetectedLineBox,
  innerW: number,
  padPx: number,
  recW: number,
  origW: number,
  origH: number
): PaddleWordOut[] {
  const words: PaddleWordOut[] = [];
  let prevIdx = -1;
  let curText = '';
  let startFrame = -1;
  let endFrame = -1;
  let confSum = 0;
  let confCount = 0;

  const flushWord = () => {
    const trimmed = curText.trim();
    if (trimmed.length > 0 && confCount > 0) {
      const avgConf = confSum / confCount;
      if (avgConf >= 0.42 && /[a-zA-Z0-9]/.test(trimmed)) {
        const rawXStart = (startFrame / Math.max(1, T)) * recW;
        const rawXEnd = ((endFrame + 1) / Math.max(1, T)) * recW;
        const f0 = Math.max(0, Math.min(0.98, (rawXStart - padPx) / Math.max(1, innerW)));
        const f1 = Math.max(f0 + 0.02, Math.min(1, (rawXEnd - padPx) / Math.max(1, innerW)));

        const wx0 = box.x0 + f0 * box.w;
        const wx1 = box.x0 + f1 * box.w;

        words.push({
          text: trimmed,
          conf: avgConf,
          bbox: {
            x0: Math.max(0, Math.min(999, Math.round((wx0 / origW) * 1000))),
            y0: Math.max(0, Math.min(999, Math.round((box.y0 / origH) * 1000))),
            x1: Math.max(1, Math.min(1000, Math.round((wx1 / origW) * 1000))),
            y1: Math.max(1, Math.min(1000, Math.round((box.y1 / origH) * 1000))),
          },
        });
      }
    }
    curText = '';
    startFrame = -1;
    endFrame = -1;
    confSum = 0;
    confCount = 0;
  };

  for (let ti = 0; ti < T; ti++) {
    const rowOffset = ti * C;
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let ci = 0; ci < C; ci++) {
      const val = logits[rowOffset + ci];
      if (val > bestVal) {
        bestVal = val;
        bestIdx = ci;
      }
    }

    // If model outputs unnormalized logits (outside [0, 1]), convert winning value to probability via log-sum-exp
    let prob = bestVal;
    if (bestVal > 1.01 || bestVal < -0.01) {
      let expSum = 0;
      for (let ci = 0; ci < C; ci++) {
        expSum += Math.exp(logits[rowOffset + ci] - bestVal);
      }
      prob = 1 / Math.max(1e-6, expSum);
    }

    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      const ch = vocab[bestIdx] ?? '';
      if (ch === ' ') {
        flushWord();
      } else if (ch) {
        if (startFrame < 0) startFrame = ti;
        endFrame = ti;
        curText += ch;
        confSum += prob;
        confCount++;
      }
    }
    prevIdx = bestIdx;
  }

  flushWord();
  return words;
}

async function runPaddleOcr(
  rgbaBuffer: ArrayBuffer,
  width: number,
  height: number,
  jobId: number
): Promise<PaddleLineOut[]> {
  const models = await ensureModels(jobId);
  const srcRgba = new Uint8ClampedArray(rgbaBuffer);

  emitProgress(jobId, 80, 'Finding text lines on page...');

  // Step 1: Build BGR [0, 1] detector tensor directly from source RGBA (<= 960px, padded to multiple of 32)
  const detScale = Math.min(1, 960 / Math.max(width, height));
  const detW = Math.max(32, Math.round(width * detScale));
  const detH = Math.max(32, Math.round(height * detScale));
  const padW = Math.ceil(detW / 32) * 32;
  const padH = Math.ceil(detH / 32) * 32;

  const detInput = buildDetInputBgr(srcRgba, width, height, detW, detH, padW, padH);
  const detTensor = new ort.Tensor('float32', detInput, [1, 3, padH, padW]);
  const detOut = await models.det.run({ [models.det.inputNames[0]]: detTensor });
  const probMap = detOut[models.det.outputNames[0]].data as Float32Array;

  const rawBoxes = extractTextBoxesFromProbMap(probMap, detW, detH, padW, width, height);
  const rows = groupAndMergeReadingRows(rawBoxes);

  if (rows.length === 0) {
    emitProgress(jobId, 100, 'Finished reading page');
    return [];
  }

  // Step 2: Recognize words in each detected line box
  const totalBoxes = rows.reduce((sum, r) => sum + r.length, 0);
  let processedBoxes = 0;
  const resultLines: PaddleLineOut[] = [];
  const REC_H = 48;
  const PAD_PX = 6;

  for (const row of rows) {
    const rowWords: PaddleWordOut[] = [];

    for (const box of row) {
      processedBoxes++;
      const pct = 82 + Math.round((processedBoxes / Math.max(1, totalBoxes)) * 16);
      emitProgress(jobId, pct, 'Reading words on page...');

      const innerW = Math.max(24, Math.min(1240, Math.round((box.w / Math.max(1, box.h)) * REC_H)));
      const recW = Math.max(48, innerW + PAD_PX * 2);

      const recInput = buildRecInputBgr(srcRgba, width, height, box, innerW, REC_H, PAD_PX, recW);
      const recTensor = new ort.Tensor('float32', recInput, [1, 3, REC_H, recW]);
      const recOut = await models.rec.run({ [models.rec.inputNames[0]]: recTensor });
      const recTensorOut = recOut[models.rec.outputNames[0]];
      const logits = recTensorOut.data as Float32Array;
      const dims = recTensorOut.dims;
      const T = Number(dims[1] ?? 0);
      const C = Number(dims[2] ?? models.vocab.length);

      if (T > 0 && C > 0) {
        const words = decodeCtcWords(
          logits,
          T,
          C,
          models.vocab,
          box,
          innerW,
          PAD_PX,
          recW,
          width,
          height
        );
        rowWords.push(...words);
      }
    }

    if (rowWords.length > 0) {
      rowWords.sort((a, b) => a.bbox.x0 - b.bbox.x0);
      resultLines.push({ words: rowWords });
    }
  }

  emitProgress(jobId, 100, 'Finished reading page');
  return resultLines;
}

let ocrQueue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as
    | { type: 'WARMUP' }
    | { type: 'OCR'; jobId: number; width: number; height: number; rgba: ArrayBuffer };

  if (data.type === 'WARMUP') {
    ocrQueue = ocrQueue.then(async () => {
      try {
        await ensureModels();
        self.postMessage({ type: 'READY' });
      } catch (err) {
        self.postMessage({
          type: 'WARMUP_ERROR',
          error: err instanceof Error ? err.message : 'Failed to warm up PaddleOCR.',
        });
      }
    });
    return;
  }

  if (data.type === 'OCR') {
    ocrQueue = ocrQueue.then(async () => {
      try {
        const lines = await runPaddleOcr(data.rgba, data.width, data.height, data.jobId);
        self.postMessage({
          type: 'RESULT',
          jobId: data.jobId,
          lines,
        });
      } catch (err) {
        self.postMessage({
          type: 'ERROR',
          jobId: data.jobId,
          error: err instanceof Error ? err.message : 'PaddleOCR could not read this page.',
        });
      }
    });
  }
});
