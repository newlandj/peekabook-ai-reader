import type { PageCorner, PageEnhanceMode, PageQuad } from '../types/book';

export const FULL_FRAME_QUAD: PageQuad = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 },
];

interface Line2D {
  /** Normalized line a*x + b*y + c = 0 with a*a + b*b = 1 */
  a: number;
  b: number;
  c: number;
}

interface Point2D {
  x: number;
  y: number;
}

function createSmoothedRgbBuffer(
  sourceCanvas: HTMLCanvasElement,
  maxDim = 320
): { data: Float32Array; width: number; height: number } {
  const scale = Math.min(1, maxDim / Math.max(sourceCanvas.width, sourceCanvas.height));
  const width = Math.max(24, Math.round(sourceCanvas.width * scale));
  const height = Math.max(24, Math.round(sourceCanvas.height * scale));

  const work = document.createElement('canvas');
  work.width = width;
  work.height = height;
  const ctx = work.getContext('2d');
  if (!ctx) {
    return { data: new Float32Array(width * height * 3), width, height };
  }
  ctx.drawImage(sourceCanvas, 0, 0, width, height);
  const raw = ctx.getImageData(0, 0, width, height).data;

  const cur = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    cur[i * 3] = raw[i * 4];
    cur[i * 3 + 1] = raw[i * 4 + 1];
    cur[i * 3 + 2] = raw[i * 4 + 2];
  }

  // Two passes of [1, 2, 1]/4 separable blur to suppress carpet/fabric grain while keeping straight book edges
  const tmp = new Float32Array(width * height * 3);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(width - 1, x + 1);
        const i0 = (y * width + xm) * 3;
        const i1 = (y * width + x) * 3;
        const i2 = (y * width + xp) * 3;
        tmp[i1] = (cur[i0] + 2 * cur[i1] + cur[i2]) * 0.25;
        tmp[i1 + 1] = (cur[i0 + 1] + 2 * cur[i1 + 1] + cur[i2 + 1]) * 0.25;
        tmp[i1 + 2] = (cur[i0 + 2] + 2 * cur[i1 + 2] + cur[i2 + 2]) * 0.25;
      }
    }
    for (let y = 0; y < height; y++) {
      const ym = Math.max(0, y - 1);
      const yp = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x++) {
        const i0 = (ym * width + x) * 3;
        const i1 = (y * width + x) * 3;
        const i2 = (yp * width + x) * 3;
        cur[i1] = (tmp[i0] + 2 * tmp[i1] + tmp[i2]) * 0.25;
        cur[i1 + 1] = (tmp[i0 + 1] + 2 * tmp[i1 + 1] + tmp[i2 + 1]) * 0.25;
        cur[i1 + 2] = (tmp[i0 + 2] + 2 * tmp[i1 + 2] + tmp[i2 + 2]) * 0.25;
      }
    }
  }

  return { data: cur, width, height };
}

function sampleMeanRgb(
  data: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  dxStep: number,
  dyStep: number,
  fromOffset: number,
  toOffset: number
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let k = fromOffset; k <= toOffset; k++) {
    const px = Math.max(0, Math.min(width - 1, Math.round(cx + dxStep * k)));
    const py = Math.max(0, Math.min(height - 1, Math.round(cy + dyStep * k)));
    const idx = (py * width + px) * 3;
    r += data[idx];
    g += data[idx + 1];
    b += data[idx + 2];
    n++;
  }
  return n > 0 ? [r / n, g / n, b / n] : [0, 0, 0];
}

function fitLineFromPoints(p1: Point2D, p2: Point2D): Line2D | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return null;
  const a = -dy / len;
  const b = dx / len;
  const c = -(a * p1.x + b * p1.y);
  return { a, b, c };
}

function fitLineRansac(
  points: Point2D[],
  orientation: 'horizontal' | 'vertical'
): { line: Line2D; inlierRatio: number } | null {
  if (points.length < 6) return null;

  let bestInliers: Point2D[] = [];
  const distThresh = 4.2;
  const n = points.length;

  for (let i = 0; i < n; i++) {
    for (let j = i + 3; j < n; j += Math.max(1, Math.floor(n / 10))) {
      const candidate = fitLineFromPoints(points[i], points[j]);
      if (!candidate) continue;

      if (orientation === 'horizontal' && Math.abs(candidate.a) > 0.54) continue;
      if (orientation === 'vertical' && Math.abs(candidate.b) > 0.54) continue;

      const inliers: Point2D[] = [];
      for (let k = 0; k < n; k++) {
        const d = Math.abs(candidate.a * points[k].x + candidate.b * points[k].y + candidate.c);
        if (d <= distThresh) inliers.push(points[k]);
      }
      if (inliers.length > bestInliers.length) {
        bestInliers = inliers;
      }
    }
  }

  if (bestInliers.length < Math.max(6, Math.floor(n * 0.45))) {
    return null;
  }

  let mx = 0;
  let my = 0;
  for (const pt of bestInliers) {
    mx += pt.x;
    my += pt.y;
  }
  mx /= bestInliers.length;
  my /= bestInliers.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const pt of bestInliers) {
    const dx = pt.x - mx;
    const dy = pt.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  let line: Line2D;
  if (orientation === 'horizontal') {
    const slope = sxx > 1e-4 ? sxy / sxx : 0;
    const len = Math.hypot(slope, 1);
    const a = -slope / len;
    const b = 1 / len;
    const c = -(a * mx + b * my);
    line = { a, b, c };
  } else {
    const slope = syy > 1e-4 ? sxy / syy : 0;
    const len = Math.hypot(1, slope);
    const a = 1 / len;
    const b = -slope / len;
    const c = -(a * mx + b * my);
    line = { a, b, c };
  }

  return {
    line,
    inlierRatio: bestInliers.length / n,
  };
}

function intersectLines(l1: Line2D, l2: Line2D): Point2D | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-5) return null;
  return {
    x: (l1.b * l2.c - l2.b * l1.c) / det,
    y: (l2.a * l1.c - l1.a * l2.c) / det,
  };
}

function scanSideBoundary(
  data: Float32Array,
  width: number,
  height: number,
  side: 'top' | 'bottom' | 'left' | 'right'
): Line2D | null {
  const numRays = 30;
  const maxDepth = Math.floor((side === 'top' || side === 'bottom' ? height : width) * 0.43);
  const candidates: Point2D[] = [];

  for (let rIdx = 0; rIdx < numRays; rIdx++) {
    const t = 0.1 + (0.8 * rIdx) / (numRays - 1);
    const startX =
      side === 'left' ? 0 : side === 'right' ? width - 1 : Math.round(t * (width - 1));
    const startY =
      side === 'top' ? 0 : side === 'bottom' ? height - 1 : Math.round(t * (height - 1));
    const stepX = side === 'left' ? 1 : side === 'right' ? -1 : 0;
    const stepY = side === 'top' ? 1 : side === 'bottom' ? -1 : 0;

    const [bgR, bgG, bgB] = sampleMeanRgb(data, width, height, startX, startY, stepX, stepY, 0, 3);

    let firstStrongScore = 0;
    let firstPeakDepth = -1;
    let peakSearchEnd = -1;

    for (let d = 4; d < maxDepth; d++) {
      const cx = startX + stepX * d;
      const cy = startY + stepY * d;

      const [outR, outG, outB] = sampleMeanRgb(data, width, height, cx, cy, stepX, stepY, -5, -1);
      const [inR, inG, inB] = sampleMeanRgb(data, width, height, cx, cy, stepX, stepY, 1, 5);

      const outDistFromEdge = Math.abs(outR - bgR) + Math.abs(outG - bgG) + Math.abs(outB - bgB);
      const inDistFromEdge = Math.abs(inR - bgR) + Math.abs(inG - bgG) + Math.abs(inB - bgB);
      const jump = Math.abs(inR - outR) + Math.abs(inG - outG) + Math.abs(inB - outB);

      const outLum = 0.299 * outR + 0.587 * outG + 0.114 * outB;
      const inLum = 0.299 * inR + 0.587 * inG + 0.114 * inB;
      const inChroma = Math.max(inR, inG, inB) - Math.min(inR, inG, inB);

      const paperHint = inLum > outLum + 10 && inChroma < 48 ? 1.24 : 1.0;
      const bgConsistency = outDistFromEdge < 65 && inDistFromEdge > 28 ? 1.15 : 0.85;
      const score = jump * paperHint * bgConsistency;

      if (firstPeakDepth === -1) {
        if (score >= 46 && inDistFromEdge >= 28) {
          firstStrongScore = score;
          firstPeakDepth = d;
          peakSearchEnd = Math.min(maxDepth - 1, d + 6);
        }
      } else if (d <= peakSearchEnd) {
        if (score > firstStrongScore) {
          firstStrongScore = score;
          firstPeakDepth = d;
        }
      } else {
        break;
      }
    }

    if (firstPeakDepth >= 5) {
      candidates.push({
        x: startX + stepX * firstPeakDepth,
        y: startY + stepY * firstPeakDepth,
      });
    }
  }

  if (candidates.length < 11) return null;
  const orientation = side === 'top' || side === 'bottom' ? 'horizontal' : 'vertical';
  const fit = fitLineRansac(candidates, orientation);
  if (!fit) return null;

  const avgCoord =
    orientation === 'horizontal'
      ? candidates.reduce((s, p) => s + p.y, 0) / candidates.length
      : candidates.reduce((s, p) => s + p.x, 0) / candidates.length;

  const distFromEdge =
    side === 'top'
      ? avgCoord
      : side === 'bottom'
      ? height - 1 - avgCoord
      : side === 'left'
      ? avgCoord
      : width - 1 - avgCoord;

  const spanDim = orientation === 'horizontal' ? height : width;
  if (distFromEdge < spanDim * 0.02) return null;

  return fit.line;
}

function isQuadValidAndConvex(pts: Point2D[], width: number, height: number): boolean {
  if (pts.length !== 4) return false;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (p.x < -width * 0.06 || p.x > width * 1.06) return false;
    if (p.y < -height * 0.06 || p.y > height * 1.06) return false;
  }

  let area2 = 0;
  let prevSign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    area2 += a.x * b.y - b.x * a.y;

    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const cross = v1x * v2y - v1y * v2x;
    const sign = Math.sign(cross);
    if (sign === 0) return false;
    if (prevSign !== 0 && sign !== prevSign) return false;
    prevSign = sign;

    const dot = -v1x * v2x + -v1y * v2y;
    const norm = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    if (norm < 1e-3) return false;
    const cosAngle = Math.max(-1, Math.min(1, dot / norm));
    const angleDeg = (Math.acos(cosAngle) * 180) / Math.PI;
    if (angleDeg < 48 || angleDeg > 132) return false;
  }

  const area = Math.abs(area2) * 0.5;
  const ratio = area / (width * height);
  return ratio >= 0.22 && ratio <= 1.05;
}

/**
 * Automatically detects the 4 corners of a book or printed page inside a photograph
 * (removing surrounding carpet, bedding, or table margins).
 */
export function detectPageQuad(sourceCanvas: HTMLCanvasElement): {
  quad: PageQuad;
  autoCropped: boolean;
} {
  const { data, width, height } = createSmoothedRgbBuffer(sourceCanvas, 320);

  const defaultTop: Line2D = { a: 0, b: 1, c: 0 };
  const defaultBottom: Line2D = { a: 0, b: 1, c: -(height - 1) };
  const defaultLeft: Line2D = { a: 1, b: 0, c: 0 };
  const defaultRight: Line2D = { a: 1, b: 0, c: -(width - 1) };

  const topLine = scanSideBoundary(data, width, height, 'top');
  const bottomLine = scanSideBoundary(data, width, height, 'bottom');
  const leftLine = scanSideBoundary(data, width, height, 'left');
  const rightLine = scanSideBoundary(data, width, height, 'right');

  const detectedCount = [topLine, bottomLine, leftLine, rightLine].filter(Boolean).length;
  if (detectedCount === 0) {
    return { quad: FULL_FRAME_QUAD, autoCropped: false };
  }

  const t = topLine ?? defaultTop;
  const b = bottomLine ?? defaultBottom;
  const l = leftLine ?? defaultLeft;
  const r = rightLine ?? defaultRight;

  const tl = intersectLines(t, l);
  const tr = intersectLines(t, r);
  const br = intersectLines(b, r);
  const bl = intersectLines(b, l);

  if (!tl || !tr || !br || !bl) {
    return { quad: FULL_FRAME_QUAD, autoCropped: false };
  }

  const pts = [tl, tr, br, bl];
  if (!isQuadValidAndConvex(pts, width, height)) {
    return { quad: FULL_FRAME_QUAD, autoCropped: false };
  }

  const normPts: PageCorner[] = pts.map((p) => ({
    x: Math.max(0, Math.min(1000, Math.round((p.x / (width - 1)) * 1000))),
    y: Math.max(0, Math.min(1000, Math.round((p.y / (height - 1)) * 1000))),
  }));

  const quad: PageQuad = [normPts[0], normPts[1], normPts[2], normPts[3]];

  const quadAreaRatio =
    Math.abs(
      quad[0].x * quad[1].y -
        quad[1].x * quad[0].y +
        (quad[1].x * quad[2].y - quad[2].x * quad[1].y) +
        (quad[2].x * quad[3].y - quad[3].x * quad[2].y) +
        (quad[3].x * quad[0].y - quad[0].x * quad[3].y)
    ) /
    2 /
    1_000_000;

  if (quadAreaRatio > 0.965) {
    return { quad: FULL_FRAME_QUAD, autoCropped: false };
  }

  return { quad, autoCropped: true };
}

/**
 * Applies a perspective homography warp with bilinear interpolation to flatten
 * a tilted/skewed quadrilateral book region into a clean upright rectangle.
 */
export function warpPerspectiveQuad(
  sourceCanvas: HTMLCanvasElement,
  quad: PageQuad,
  maxDimension = 1400
): HTMLCanvasElement {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;

  const x0 = (quad[0].x / 1000) * (sw - 1);
  const y0 = (quad[0].y / 1000) * (sh - 1);
  const x1 = (quad[1].x / 1000) * (sw - 1);
  const y1 = (quad[1].y / 1000) * (sh - 1);
  const x2 = (quad[2].x / 1000) * (sw - 1);
  const y2 = (quad[2].y / 1000) * (sh - 1);
  const x3 = (quad[3].x / 1000) * (sw - 1);
  const y3 = (quad[3].y / 1000) * (sh - 1);

  const topW = Math.hypot(x1 - x0, y1 - y0);
  const botW = Math.hypot(x2 - x3, y2 - y3);
  const leftH = Math.hypot(x3 - x0, y3 - y0);
  const rightH = Math.hypot(x2 - x1, y2 - y1);

  const estW = Math.max(40, Math.max(topW, botW));
  const estH = Math.max(40, Math.max(leftH, rightH));
  const scale = Math.min(1, maxDimension / Math.max(estW, estH));

  const outW = Math.max(40, Math.round(estW * scale));
  const outH = Math.max(40, Math.round(estH * scale));

  const isFullFrame =
    quad[0].x <= 3 &&
    quad[0].y <= 3 &&
    quad[1].x >= 997 &&
    quad[1].y <= 3 &&
    quad[2].x >= 997 &&
    quad[2].y >= 997 &&
    quad[3].x <= 3 &&
    quad[3].y >= 997;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return sourceCanvas;

  if (isFullFrame) {
    outCtx.drawImage(sourceCanvas, 0, 0, outW, outH);
    return outCanvas;
  }

  const srcCtx = sourceCanvas.getContext('2d');
  if (!srcCtx) return sourceCanvas;

  const srcImg = srcCtx.getImageData(0, 0, sw, sh).data;
  const outImageData = outCtx.createImageData(outW, outH);
  const dst = outImageData.data;

  // Closed-form projective homography mapping unit square (u,v) -> quad (x0..x3, y0..y3)
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;

  let a: number;
  let b: number;
  let c: number;
  let d: number;
  let e: number;
  let f: number;
  let g: number;
  let h: number;

  if (Math.abs(dx3) < 1e-4 && Math.abs(dy3) < 1e-4) {
    a = x1 - x0;
    b = x3 - x0;
    c = x0;
    d = y1 - y0;
    e = y3 - y0;
    f = y0;
    g = 0;
    h = 0;
  } else {
    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) < 1e-6) {
      outCtx.drawImage(sourceCanvas, 0, 0, outW, outH);
      return outCanvas;
    }
    g = (dx3 * dy2 - dx2 * dy3) / det;
    h = (dx1 * dy3 - dx3 * dy1) / det;
    a = x1 - x0 + g * x1;
    b = x3 - x0 + h * x3;
    c = x0;
    d = y1 - y0 + g * y1;
    e = y3 - y0 + h * y3;
    f = y0;
  }

  const invW = outW > 1 ? 1 / (outW - 1) : 0;
  const invH = outH > 1 ? 1 / (outH - 1) : 0;
  const maxSx = sw - 1;
  const maxSy = sh - 1;

  for (let row = 0; row < outH; row++) {
    const v = row * invH;
    const bv = b * v + c;
    const ev = e * v + f;
    const hv = h * v + 1;

    for (let col = 0; col < outW; col++) {
      const u = col * invW;
      const denom = g * u + hv;
      const sx = Math.max(0, Math.min(maxSx, (a * u + bv) / denom));
      const sy = Math.max(0, Math.min(maxSy, (d * u + ev) / denom));

      const xFloor = Math.floor(sx);
      const yFloor = Math.floor(sy);
      const xCeil = xFloor < maxSx ? xFloor + 1 : maxSx;
      const yCeil = yFloor < maxSy ? yFloor + 1 : maxSy;
      const fx = sx - xFloor;
      const fy = sy - yFloor;
      const ifx = 1 - fx;
      const ify = 1 - fy;

      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      const i00 = (yFloor * sw + xFloor) * 4;
      const i10 = (yFloor * sw + xCeil) * 4;
      const i01 = (yCeil * sw + xFloor) * 4;
      const i11 = (yCeil * sw + xCeil) * 4;

      const outIdx = (row * outW + col) * 4;
      dst[outIdx] =
        srcImg[i00] * w00 + srcImg[i10] * w10 + srcImg[i01] * w01 + srcImg[i11] * w11;
      dst[outIdx + 1] =
        srcImg[i00 + 1] * w00 +
        srcImg[i10 + 1] * w10 +
        srcImg[i01 + 1] * w01 +
        srcImg[i11 + 1] * w11;
      dst[outIdx + 2] =
        srcImg[i00 + 2] * w00 +
        srcImg[i10 + 2] * w10 +
        srcImg[i01 + 2] * w01 +
        srcImg[i11 + 2] * w11;
      dst[outIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImageData, 0, 0);
  return outCanvas;
}

/**
 * Estimates the smooth paper illumination / shadow field across the flattened page,
 * removes uneven shadows and lighting casts without washing out illustrations,
 * cleans neutral paper grain, deepens text ink, and subtly sharpens print.
 */
export function enhanceDigitalPage(flatCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = flatCanvas.width;
  const h = flatCanvas.height;
  const srcCtx = flatCanvas.getContext('2d');
  if (!srcCtx) return flatCanvas;

  const scale = Math.min(1, 96 / Math.max(w, h));
  const gw = Math.max(16, Math.round(w * scale));
  const gh = Math.max(16, Math.round(h * scale));

  const gridCanvas = document.createElement('canvas');
  gridCanvas.width = gw;
  gridCanvas.height = gh;
  const gCtx = gridCanvas.getContext('2d');
  if (!gCtx) return flatCanvas;
  gCtx.drawImage(flatCanvas, 0, 0, gw, gh);
  const gPixels = gCtx.getImageData(0, 0, gw, gh).data;

  const totalCells = gw * gh;
  const paperKnown = new Uint8Array(totalCells);
  const bgR = new Float32Array(totalCells);
  const bgG = new Float32Array(totalCells);
  const bgB = new Float32Array(totalCells);
  let paperCount = 0;

  for (let i = 0; i < totalCells; i++) {
    const p = i * 4;
    const r = gPixels[p];
    const g = gPixels[p + 1];
    const b = gPixels[p + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    if (chroma < 42 && lum > 72) {
      paperKnown[i] = 1;
      bgR[i] = r;
      bgG[i] = g;
      bgB[i] = b;
      paperCount++;
    }
  }

  const hasEnoughPaper = paperCount >= totalCells * 0.08;
  if (hasEnoughPaper) {
    const maxR = new Float32Array(bgR);
    const maxG = new Float32Array(bgG);
    const maxB = new Float32Array(bgB);
    const maxKnown = new Uint8Array(paperKnown);

    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const idx = y * gw + x;
        let bestLum = paperKnown[idx] ? bgR[idx] + bgG[idx] + bgB[idx] : -1;
        let br = bgR[idx];
        let bgv = bgG[idx];
        let bb = bgB[idx];
        let found = paperKnown[idx];

        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= gw) continue;
            const nIdx = ny * gw + nx;
            if (!paperKnown[nIdx]) continue;
            const s = bgR[nIdx] + bgG[nIdx] + bgB[nIdx];
            if (s > bestLum) {
              bestLum = s;
              br = bgR[nIdx];
              bgv = bgG[nIdx];
              bb = bgB[nIdx];
              found = 1;
            }
          }
        }
        maxKnown[idx] = found;
        maxR[idx] = br;
        maxG[idx] = bgv;
        maxB[idx] = bb;
      }
    }

    bgR.set(maxR);
    bgG.set(maxG);
    bgB.set(maxB);
    paperKnown.set(maxKnown);

    const nextR = new Float32Array(totalCells);
    const nextG = new Float32Array(totalCells);
    const nextB = new Float32Array(totalCells);
    const nextKnown = new Uint8Array(totalCells);

    for (let iter = 0; iter < 18; iter++) {
      let remaining = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const idx = y * gw + x;
          if (paperKnown[idx]) {
            nextKnown[idx] = 1;
            nextR[idx] = bgR[idx];
            nextG[idx] = bgG[idx];
            nextB[idx] = bgB[idx];
            continue;
          }
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= gh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= gw) continue;
              const nIdx = ny * gw + nx;
              if (paperKnown[nIdx]) {
                sr += bgR[nIdx];
                sg += bgG[nIdx];
                sb += bgB[nIdx];
                cnt++;
              }
            }
          }
          if (cnt > 0) {
            nextKnown[idx] = 1;
            nextR[idx] = sr / cnt;
            nextG[idx] = sg / cnt;
            nextB[idx] = sb / cnt;
          } else {
            nextKnown[idx] = 0;
            remaining++;
          }
        }
      }
      bgR.set(nextR);
      bgG.set(nextG);
      bgB.set(nextB);
      paperKnown.set(nextKnown);
      if (remaining === 0) break;
    }
  } else {
    for (let i = 0; i < totalCells; i++) {
      bgR[i] = 236;
      bgG[i] = 236;
      bgB[i] = 236;
      paperKnown[i] = 1;
    }
  }

  const smR = new Float32Array(totalCells);
  const smG = new Float32Array(totalCells);
  const smB = new Float32Array(totalCells);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = Math.max(0, Math.min(gh - 1, y + dy));
          for (let dx = -2; dx <= 2; dx++) {
            const nx = Math.max(0, Math.min(gw - 1, x + dx));
            const nIdx = ny * gw + nx;
            if (!paperKnown[nIdx]) continue;
            sr += bgR[nIdx];
            sg += bgG[nIdx];
            sb += bgB[nIdx];
            cnt++;
          }
        }
        const idx = y * gw + x;
        if (cnt > 0) {
          smR[idx] = sr / cnt;
          smG[idx] = sg / cnt;
          smB[idx] = sb / cnt;
        } else {
          smR[idx] = 238;
          smG[idx] = 238;
          smB[idx] = 238;
        }
      }
    }
    bgR.set(smR);
    bgG.set(smG);
    bgB.set(smB);
  }

  const srcImgData = srcCtx.getImageData(0, 0, w, h);
  const src = srcImgData.data;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return flatCanvas;
  const outImgData = outCtx.createImageData(w, h);
  const dst = outImgData.data;

  const targetPaperR = 252;
  const targetPaperG = 251;
  const targetPaperB = 247;

  // Precompute grid-to-page bilinear indices & weights once per axis instead of 1.5M inner-loop divides
  const gx0Lut = new Uint16Array(w);
  const gx1Lut = new Uint16Array(w);
  const fxLut = new Float32Array(w);
  const xStep = w > 1 ? (gw - 1) / (w - 1) : 0;
  for (let x = 0; x < w; x++) {
    const gx = x * xStep;
    const g0 = Math.floor(gx);
    gx0Lut[x] = g0;
    gx1Lut[x] = g0 + 1 < gw ? g0 + 1 : g0;
    fxLut[x] = gx - g0;
  }

  const yStep = h > 1 ? (gh - 1) / (h - 1) : 0;
  for (let y = 0; y < h; y++) {
    const gy = y * yStep;
    const gy0 = Math.floor(gy);
    const gy1 = gy0 + 1 < gh ? gy0 + 1 : gy0;
    const fy = gy - gy0;
    const ify = 1 - fy;
    const rowOffset0 = gy0 * gw;
    const rowOffset1 = gy1 * gw;

    for (let x = 0; x < w; x++) {
      const gx0 = gx0Lut[x];
      const gx1 = gx1Lut[x];
      const fx = fxLut[x];
      const ifx = 1 - fx;

      const i00 = rowOffset0 + gx0;
      const i10 = rowOffset0 + gx1;
      const i01 = rowOffset1 + gx0;
      const i11 = rowOffset1 + gx1;

      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      const localR = Math.max(
        95,
        bgR[i00] * w00 + bgR[i10] * w10 + bgR[i01] * w01 + bgR[i11] * w11
      );
      const localG = Math.max(
        95,
        bgG[i00] * w00 + bgG[i10] * w10 + bgG[i01] * w01 + bgG[i11] * w11
      );
      const localB = Math.max(
        95,
        bgB[i00] * w00 + bgB[i10] * w10 + bgB[i01] * w01 + bgB[i11] * w11
      );

      const p = (y * w + x) * 4;

      const gainR = Math.min(2.1, targetPaperR / localR);
      const gainG = Math.min(2.1, targetPaperG / localG);
      const gainB = Math.min(2.1, targetPaperB / localB);

      let nr = (src[p] * gainR - 12) * 1.05;
      let ng = (src[p + 1] * gainG - 12) * 1.05;
      let nb = (src[p + 2] * gainB - 12) * 1.05;

      nr = nr < 0 ? 0 : nr > 255 ? 255 : nr;
      ng = ng < 0 ? 0 : ng > 255 ? 255 : ng;
      nb = nb < 0 ? 0 : nb > 255 ? 255 : nb;

      const lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      const maxC = nr > ng ? (nr > nb ? nr : nb) : ng > nb ? ng : nb;
      const minC = nr < ng ? (nr < nb ? nr : nb) : ng < nb ? ng : nb;
      const chroma = maxC - minC;

      if (lum > 212 && chroma < 26) {
        const paperMix = Math.min(1, (lum - 212) / 34) * (1 - chroma / 30);
        nr += (targetPaperR - nr) * paperMix;
        ng += (targetPaperG - ng) * paperMix;
        nb += (targetPaperB - nb) * paperMix;
      } else if (chroma > 22 && lum < 235) {
        const satBoost = 1.07;
        nr = Math.max(0, Math.min(255, lum + (nr - lum) * satBoost));
        ng = Math.max(0, Math.min(255, lum + (ng - lum) * satBoost));
        nb = Math.max(0, Math.min(255, lum + (nb - lum) * satBoost));
      }

      dst[p] = nr;
      dst[p + 1] = ng;
      dst[p + 2] = nb;
      dst[p + 3] = 255;
    }
  }

  // Mild 3x3 unsharp mask reusing the already-consumed srcImgData buffer (avoids an extra 6MB allocation)
  const amount = 0.24;
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < h ? y + 1 : h - 1;
    const rowC = y * w;
    const rowU = ym * w;
    const rowD = yp * w;

    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;

      const c = (rowC + x) * 4;
      const u = (rowU + x) * 4;
      const d = (rowD + x) * 4;
      const l = (rowC + xm) * 4;
      const r = (rowC + xp) * 4;

      for (let ch = 0; ch < 3; ch++) {
        const center = dst[c + ch];
        const blur = (dst[u + ch] + dst[d + ch] + dst[l + ch] + dst[r + ch]) * 0.25;
        const v = center + (center - blur) * amount;
        src[c + ch] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      src[c + 3] = 255;
    }
  }

  outCtx.putImageData(srcImgData, 0, 0);
  return outCanvas;
}

/**
 * Full page visual cleanup pipeline:
 * 1) Detects (or applies user-adjusted) 4 book corners to remove surrounding carpet/table
 * 2) Perspective-warps into a flat upright rectangle
 * 3) Optionally applies digital lighting, shadow removal, and print sharpening
 */
export function processPageCanvas(
  rawCanvas: HTMLCanvasElement,
  options?: {
    customQuad?: PageQuad;
    enhanceMode?: PageEnhanceMode;
    maxDimension?: number;
  }
): {
  processedCanvas: HTMLCanvasElement;
  quad: PageQuad;
  autoCropped: boolean;
  enhanceMode: PageEnhanceMode;
} {
  const enhanceMode: PageEnhanceMode = options?.enhanceMode ?? 'digital';
  const maxDimension = options?.maxDimension ?? 1400;

  if (enhanceMode === 'original') {
    return {
      processedCanvas: rawCanvas,
      quad: options?.customQuad ?? FULL_FRAME_QUAD,
      autoCropped: false,
      enhanceMode,
    };
  }

  let quad: PageQuad;
  let autoCropped: boolean;

  if (options?.customQuad) {
    quad = options.customQuad;
    autoCropped = true;
  } else {
    const detected = detectPageQuad(rawCanvas);
    quad = detected.quad;
    autoCropped = detected.autoCropped;
  }

  const flatCanvas = warpPerspectiveQuad(rawCanvas, quad, maxDimension);
  const processedCanvas =
    enhanceMode === 'digital' ? enhanceDigitalPage(flatCanvas) : flatCanvas;

  return {
    processedCanvas,
    quad,
    autoCropped,
    enhanceMode,
  };
}
