import { sha256Hex, shortHash } from './crypto.ts';
import { formatMoney, getMilestoneProgress, isMilestoneEscrow } from './escrow-engine.ts';
import type { EscrowTransaction, Lang, PaymentRail } from './types';

export const QR_QUIET_ZONE = 4;
export const SHORT_LINK_BASE_URL = 'https://escrowlink.app/p';

export type QrCodeMatrix = {
  version: number;
  size: number;
  quietZone: number;
  viewBoxSize: number;
  ecLevel: 'M';
  maskPattern: number;
  modules: boolean[][];
  pathData: string;
  byteLength: number;
};

export type PaymentLinkMode = 'short' | 'workspace';

export type PaymentLinkModel = {
  shortCode: string;
  verificationTag: string;
  canonicalShortUrl: string;
  workspaceDeepLink: string;
  activeUrl: string;
  qr: QrCodeMatrix;
};

type QrVersionSpec = {
  version: number;
  size: number;
  totalDataCodewords: number;
  ecCodewordsPerBlock: number;
  blocks: readonly (readonly [count: number, dataCodewords: number])[];
  alignmentCenters: readonly number[];
  remainderBits: number;
};

// ISO/IEC 18004 Error Correction Level M parameters for Versions 1..10.
const QR_VERSIONS_M: readonly QrVersionSpec[] = [
  {
    version: 1,
    size: 21,
    totalDataCodewords: 16,
    ecCodewordsPerBlock: 10,
    blocks: [[1, 16]],
    alignmentCenters: [],
    remainderBits: 0,
  },
  {
    version: 2,
    size: 25,
    totalDataCodewords: 28,
    ecCodewordsPerBlock: 16,
    blocks: [[1, 28]],
    alignmentCenters: [6, 18],
    remainderBits: 7,
  },
  {
    version: 3,
    size: 29,
    totalDataCodewords: 44,
    ecCodewordsPerBlock: 26,
    blocks: [[1, 44]],
    alignmentCenters: [6, 22],
    remainderBits: 7,
  },
  {
    version: 4,
    size: 33,
    totalDataCodewords: 64,
    ecCodewordsPerBlock: 18,
    blocks: [[2, 32]],
    alignmentCenters: [6, 26],
    remainderBits: 7,
  },
  {
    version: 5,
    size: 37,
    totalDataCodewords: 86,
    ecCodewordsPerBlock: 24,
    blocks: [[2, 43]],
    alignmentCenters: [6, 30],
    remainderBits: 7,
  },
  {
    version: 6,
    size: 41,
    totalDataCodewords: 108,
    ecCodewordsPerBlock: 16,
    blocks: [[4, 27]],
    alignmentCenters: [6, 34],
    remainderBits: 7,
  },
  {
    version: 7,
    size: 45,
    totalDataCodewords: 124,
    ecCodewordsPerBlock: 18,
    blocks: [[4, 31]],
    alignmentCenters: [6, 22, 38],
    remainderBits: 0,
  },
  {
    version: 8,
    size: 49,
    totalDataCodewords: 154,
    ecCodewordsPerBlock: 22,
    blocks: [
      [2, 38],
      [2, 39],
    ],
    alignmentCenters: [6, 24, 42],
    remainderBits: 0,
  },
  {
    version: 9,
    size: 53,
    totalDataCodewords: 182,
    ecCodewordsPerBlock: 22,
    blocks: [
      [3, 36],
      [2, 37],
    ],
    alignmentCenters: [6, 26, 46],
    remainderBits: 0,
  },
  {
    version: 10,
    size: 57,
    totalDataCodewords: 216,
    ecCodewordsPerBlock: 26,
    blocks: [
      [4, 43],
      [1, 44],
    ],
    alignmentCenters: [6, 28, 50],
    remainderBits: 0,
  },
];

// GF(256) lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEcCodewords(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const work = new Uint8Array(data.length + ecCount);
  work.set(data, 0);

  for (let i = 0; i < data.length; i += 1) {
    const lead = work[i];
    if (lead === 0) continue;
    for (let j = 1; j < gen.length; j += 1) {
      work[i + j] ^= gfMul(gen[j], lead);
    }
  }

  return work.slice(data.length);
}

function selectQrVersionM(byteLength: number): QrVersionSpec {
  for (const spec of QR_VERSIONS_M) {
    const charCountBits = spec.version <= 9 ? 8 : 16;
    const capacityBits = spec.totalDataCodewords * 8;
    const requiredBits = 4 + charCountBits + byteLength * 8;
    if (requiredBits <= capacityBits) {
      return spec;
    }
  }
  throw new RangeError(
    `QR payload exceeds Version 10 Level M capacity (${byteLength} bytes > 213 bytes).`
  );
}

function pushBits(target: number[], value: number, bitCount: number): void {
  for (let shift = bitCount - 1; shift >= 0; shift -= 1) {
    target.push((value >>> shift) & 1);
  }
}

function encodeDataBits(bytes: Uint8Array, spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  const charCountBits = spec.version <= 9 ? 8 : 16;
  const maxDataBits = spec.totalDataCodewords * 8;

  // Byte mode indicator: 0100
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, charCountBits);
  for (const b of bytes) {
    pushBits(bits, b, 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, maxDataBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }

  // Byte boundary padding
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  // Pad codewords alternating 0xEC, 0x11
  let padIndex = 0;
  while (bits.length < maxDataBits) {
    pushBits(bits, padIndex % 2 === 0 ? 0xec : 0x11, 8);
    padIndex += 1;
  }

  const dataCodewords = new Uint8Array(spec.totalDataCodewords);
  for (let i = 0; i < spec.totalDataCodewords; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i * 8 + b];
    }
    dataCodewords[i] = val;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, blockLen] of spec.blocks) {
    for (let i = 0; i < count; i += 1) {
      const slice = dataCodewords.slice(offset, offset + blockLen);
      offset += blockLen;
      dataBlocks.push(slice);
      ecBlocks.push(computeRsEcCodewords(slice, spec.ecCodewordsPerBlock));
    }
  }

  const interleavedBits: number[] = [];
  const maxDataBlockLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let col = 0; col < maxDataBlockLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        pushBits(interleavedBits, block[col], 8);
      }
    }
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col += 1) {
    for (const block of ecBlocks) {
      pushBits(interleavedBits, block[col], 8);
    }
  }
  for (let i = 0; i < spec.remainderBits; i += 1) {
    interleavedBits.push(0);
  }

  return interleavedBits;
}

function createBoolGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function cloneGrid(grid: boolean[][]): boolean[][] {
  return grid.map((row) => [...row]);
}

function placeFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  topRow: number,
  leftCol: number,
  size: number
): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = topRow + dr;
      const c = leftCol + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      modules[r][c] = inOuter && (isBorder || isCenter);
      isFunction[r][c] = true;
    }
  }
}

function placeAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number
): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = centerRow + dr;
      const c = centerCol + dc;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[r][c] = dist === 2 || dist === 0;
      isFunction[r][c] = true;
    }
  }
}

function computeFormatBitsLevelM(maskPattern: number): number {
  // Error Correction Level M indicator is 00.
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if ((rem >>> (i + 12)) & 1) {
      rem ^= 0x1f25 << i;
    }
  }
  return (version << 12) | rem;
}

function writeFormatInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  maskPattern: number
): void {
  const size = modules.length;
  const bits = computeFormatBitsLevelM(maskPattern);

  for (let i = 0; i < 15; i += 1) {
    const dark = ((bits >>> i) & 1) === 1;

    // Vertical strip near top-left & horizontal strip near bottom-left
    if (i < 6) {
      modules[i][8] = dark;
      isFunction[i][8] = true;
    } else if (i < 8) {
      modules[i + 1][8] = dark;
      isFunction[i + 1][8] = true;
    } else {
      modules[size - 15 + i][8] = dark;
      isFunction[size - 15 + i][8] = true;
    }

    // Horizontal strip near top-left & top-right
    if (i < 8) {
      modules[8][size - 1 - i] = dark;
      isFunction[8][size - 1 - i] = true;
    } else if (i < 9) {
      modules[8][15 - i] = dark;
      isFunction[8][15 - i] = true;
    } else {
      modules[8][14 - i] = dark;
      isFunction[8][14 - i] = true;
    }
  }

  // Always-dark module
  modules[size - 8][8] = true;
  isFunction[size - 8][8] = true;
}

function writeVersionInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number
): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = (i % 3) + size - 11;
    modules[a][b] = dark;
    isFunction[a][b] = true;
    modules[b][a] = dark;
    isFunction[b][a] = true;
  }
}

function shouldMaskModule(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function computePenaltyScore(grid: boolean[][]): number {
  const size = grid.length;
  let penalty = 0;

  // Rule 1: 5+ adjacent same-color modules in rows and columns
  for (let r = 0; r < size; r += 1) {
    let runColor = grid[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = grid[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = grid[r][c];
      if (
        grid[r][c + 1] === color &&
        grid[r + 1][c] === color &&
        grid[r + 1][c + 1] === color
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 3: 1:1:3:1:1 finder-like ratio with 4 light modules on either side
  const checkFinderLike = (line: boolean[]): number => {
    let count = 0;
    for (let i = 0; i <= line.length - 11; i += 1) {
      const patA =
        line[i] &&
        !line[i + 1] &&
        line[i + 2] &&
        line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        !line[i + 7] &&
        !line[i + 8] &&
        !line[i + 9] &&
        !line[i + 10];
      const patB =
        !line[i] &&
        !line[i + 1] &&
        !line[i + 2] &&
        !line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        line[i + 7] &&
        line[i + 8] &&
        !line[i + 9] &&
        line[i + 10];
      if (patA || patB) count += 40;
    }
    return count;
  };

  for (let r = 0; r < size; r += 1) {
    penalty += checkFinderLike(grid[r]);
  }
  for (let c = 0; c < size; c += 1) {
    const colLine: boolean[] = [];
    for (let r = 0; r < size; r += 1) colLine.push(grid[r][c]);
    penalty += checkFinderLike(colLine);
  }

  // Rule 4: Dark/light ratio balance around 50%
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (grid[r][c]) darkCount += 1;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

/**
 * Encodes an arbitrary UTF-8 string into an ISO/IEC 18004 QR Code matrix
 * (Byte mode, Error Correction Level M, Versions 1..10) with zero dependencies.
 */
export function encodeQrCodeMatrix(text: string): QrCodeMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = selectQrVersionM(bytes.length);
  const allBits = encodeDataBits(bytes, spec);
  const size = spec.size;

  const baseModules = createBoolGrid(size);
  const isFunction = createBoolGrid(size);

  // 1. Finder patterns & separators
  placeFinderPattern(baseModules, isFunction, 0, 0, size);
  placeFinderPattern(baseModules, isFunction, 0, size - 7, size);
  placeFinderPattern(baseModules, isFunction, size - 7, 0, size);

  // 2. Alignment patterns
  for (const r of spec.alignmentCenters) {
    for (const c of spec.alignmentCenters) {
      const overlapsFinder =
        (r <= 8 && c <= 8) ||
        (r <= 8 && c >= size - 8) ||
        (r >= size - 8 && c <= 8);
      if (!overlapsFinder) {
        placeAlignmentPattern(baseModules, isFunction, r, c);
      }
    }
  }

  // 3. Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunction[6][i]) {
      baseModules[6][i] = i % 2 === 0;
      isFunction[6][i] = true;
    }
    if (!isFunction[i][6]) {
      baseModules[i][6] = i % 2 === 0;
      isFunction[i][6] = true;
    }
  }

  // 4. Reserve format info & optional version info before placing data bits
  writeFormatInfo(baseModules, isFunction, 0);
  writeVersionInfo(baseModules, isFunction, spec.version);

  // 5. Place interleaved data + EC bits in standard zig-zag order
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (const offset of [0, -1]) {
        const c = rightCol + offset;
        if (!isFunction[r][c]) {
          baseModules[r][c] = bitIdx < allBits.length ? allBits[bitIdx] === 1 : false;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // 6. Select optimal mask pattern 0..7 with lowest ISO penalty
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = cloneGrid(baseModules);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunction[r][c] && shouldMaskModule(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    writeFormatInfo(candidate, isFunction, mask);
    const penalty = computePenaltyScore(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  // Merge contiguous horizontal dark runs per row to avoid sub-pixel gaps and shrink SVG markup.
  const segments: string[] = [];
  for (let r = 0; r < size; r += 1) {
    let c = 0;
    while (c < size) {
      if (!bestGrid[r][c]) {
        c += 1;
        continue;
      }
      const startCol = c;
      while (c < size && bestGrid[r][c]) {
        c += 1;
      }
      const runWidth = c - startCol;
      segments.push(
        `M${startCol + QR_QUIET_ZONE},${r + QR_QUIET_ZONE}h${runWidth}v1h-${runWidth}z`
      );
    }
  }

  return {
    version: spec.version,
    size,
    quietZone: QR_QUIET_ZONE,
    viewBoxSize: size + QR_QUIET_ZONE * 2,
    ecLevel: 'M',
    maskPattern: bestMask,
    modules: bestGrid,
    pathData: segments.join(''),
    byteLength: bytes.length,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Generates a standalone, print-safe SVG string for downloading or embedding.
 */
export function buildQrCodeSvgMarkup(
  matrix: QrCodeMatrix,
  options?: {
    fgColor?: string;
    bgColor?: string;
    title?: string;
  }
): string {
  const fg = escapeXmlAttr(options?.fgColor ?? '#0B1220');
  const bg = escapeXmlAttr(options?.bgColor ?? '#FFFFFF');
  const titleText = escapeXmlAttr(
    options?.title ?? `EscrowLink QR Code v${matrix.version}`
  );
  const vb = matrix.viewBoxSize;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="256" height="256" shape-rendering="crispEdges" role="img" aria-label="${titleText}">`,
    `<title>${titleText}</title>`,
    `<rect width="${vb}" height="${vb}" fill="${bg}"/>`,
    `<path d="${matrix.pathData}" fill="${fg}"/>`,
    `</svg>`,
  ].join('');
}

const RAIL_LABELS: Record<PaymentRail, { fr: string; en: string }> = {
  mtn_momo: { fr: 'MTN MoMo', en: 'MTN MoMo' },
  orange_money: { fr: 'Orange Money', en: 'Orange Money' },
  card_stripe: { fr: 'Carte / Stripe', en: 'Card / Stripe' },
};

/**
 * Builds a deterministic, URL-safe short payment code anchored to the contract reference.
 */
export function buildShortPaymentCode(transaction: EscrowTransaction): string {
  const cleanedRef = transaction.reference
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleanedRef || transaction.id.slice(0, 12).toUpperCase();
}

/**
 * Computes the full PaymentLink view model (short link, workspace deep-link, verification tag, and QR matrix).
 */
export function buildPaymentLinkModel(
  transaction: EscrowTransaction,
  options?: {
    origin?: string;
    linkMode?: PaymentLinkMode;
  }
): PaymentLinkModel {
  const shortCode = buildShortPaymentCode(transaction);
  const headEventHash =
    transaction.events[transaction.events.length - 1]?.eventHash ??
    sha256Hex(`${transaction.id}:${transaction.reference}`);
  const verificationTag = shortHash(headEventHash, 8, 4);
  const canonicalShortUrl = `${SHORT_LINK_BASE_URL}/${encodeURIComponent(shortCode)}`;

  const cleanOrigin = options?.origin?.trim().replace(/\/+$/, '');
  const queryPath = `/?escrow=${encodeURIComponent(shortCode)}`;
  const workspaceDeepLink = cleanOrigin ? `${cleanOrigin}${queryPath}` : queryPath;

  const activeUrl =
    options?.linkMode === 'workspace' && cleanOrigin
      ? workspaceDeepLink
      : canonicalShortUrl;

  return {
    shortCode,
    verificationTag,
    canonicalShortUrl,
    workspaceDeepLink,
    activeUrl,
    qr: encodeQrCodeMatrix(activeUrl),
  };
}

/**
 * Sanitizes an optional WhatsApp recipient phone number to international E.164 digits (without '+').
 */
export function sanitizeWhatsAppPhone(rawPhone?: string): string {
  if (!rawPhone) return '';
  let digits = rawPhone.replace(/[^\d+]/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/\+/g, '').replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return '';
  }
  return digits;
}

/**
 * Builds a bilingual (FR/EN) WhatsApp share message without ever exposing the buyer's private Delivery PIN.
 */
export function buildWhatsAppShareMessage(
  transaction: EscrowTransaction,
  paymentUrl: string,
  shareLang: Lang
): string {
  const amountLabel = formatMoney(transaction.amount, transaction.currency);
  const railLabel = RAIL_LABELS[transaction.paymentRail][shareLang];
  const isMilestone = isMilestoneEscrow(transaction);
  const progress = getMilestoneProgress(transaction);

  if (shareLang === 'fr') {
    const milestoneLine = isMilestone
      ? `• Structure : ${progress.totalCount} jalons progressifs (${progress.releasedCount}/${progress.totalCount} libérés)`
      : `• Structure : Paiement unique sécurisé par code PIN 6 chiffres`;

    return [
      `🔒 *EscrowLink · Paiement Séquestre Protégé*`,
      `Référence : ${transaction.reference}`,
      `Objet : ${transaction.title}`,
      `• Acheteur : ${transaction.buyerName}`,
      `• Vendeur : ${transaction.sellerName}`,
      `• Montant : ${amountLabel} (${railLabel})`,
      milestoneLine,
      ``,
      `👉 Ouvrir le contrat & déposer les fonds :`,
      paymentUrl,
      ``,
      `🛡️ Vos fonds restent cantonnés jusqu’à confirmation de livraison par PIN acheteur.`,
    ].join('\n');
  }

  const milestoneLine = isMilestone
    ? `• Structure: ${progress.totalCount} staged milestones (${progress.releasedCount}/${progress.totalCount} released)`
    : `• Structure: Single escrow protected by a 6-digit Delivery PIN`;

  return [
    `🔒 *EscrowLink · Protected Escrow Payment*`,
    `Reference: ${transaction.reference}`,
    `Contract: ${transaction.title}`,
    `• Buyer: ${transaction.buyerName}`,
    `• Seller: ${transaction.sellerName}`,
    `• Amount: ${amountLabel} (${railLabel})`,
    milestoneLine,
    ``,
    `👉 Open contract & fund escrow vault:`,
    paymentUrl,
    ``,
    `🛡️ Funds stay locked in custody until buyer Delivery PIN confirmation.`,
  ].join('\n');
}

/**
 * Builds a safe https://wa.me/ share URL for the given message and optional phone number.
 */
export function buildWhatsAppShareUrl(
  message: string,
  phoneNumber?: string
): string {
  const digits = sanitizeWhatsAppPhone(phoneNumber);
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(message)}`;
}

/**
 * Builds a clean filename for downloading the contract QR Code SVG.
 */
export function buildQrSvgFilename(reference: string): string {
  const safeRef = reference
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `escrowlink-qr-${safeRef || 'contract'}.svg`;
}

/**
 * Triggers a safe client-side SVG download.
 */
export function downloadQrSvgFile(svgMarkup: string, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
