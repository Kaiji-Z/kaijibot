import { deflateSync } from "node:zlib";

/**
 * Renders plain text into a PNG with no image dependency: a 5x7 bitmap font,
 * scaled up and encoded with node:zlib. Tests use it to print a string that
 * only the image carries, then ask the model to read it back.
 */

/** Each glyph is seven rows of five columns, `1` = ink. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ",": ["00000", "00000", "00000", "00000", "00000", "01100", "00100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "'": ["00100", "00100", "00000", "00000", "00000", "00000", "00000"],
};

const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;
/** Columns between two glyphs and rows between two lines, in font pixels. */
const LETTER_GAP = 1;
const LINE_GAP = 3;
/** Margin around the text block when no canvas size is given, in font pixels. */
const DEFAULT_MARGIN = 3;

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c;
}

function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** Encodes an RGB buffer (three bytes per pixel, row-major) as a PNG. */
function encodePng(rgb: Uint8Array, width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // color type: truecolor RGB
  const rowLength = width * 3;
  const raw = Buffer.alloc((rowLength + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (rowLength + 1)] = 0; // filter: none
    Buffer.from(rgb.buffer, y * rowLength, rowLength).copy(raw, y * (rowLength + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/** Characters that cannot be confused when a model reads them back. */
export const UNAMBIGUOUS_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" as const;

export type RenderedTextPng = {
  png: Buffer;
  width: number;
  height: number;
};

export function renderTextPng(params: {
  lines: readonly string[];
  /** Font pixel size in image pixels. Default 8. */
  scale?: number;
  /** Canvas size. Defaults to the text block plus a small margin. */
  width?: number;
  height?: number;
}): RenderedTextPng {
  const scale = Math.max(1, Math.floor(params.scale ?? 8));
  const lines = params.lines.length > 0 ? params.lines : [" "];
  const textWidth = Math.max(
    ...lines.map(
      (line) => (line.length * GLYPH_WIDTH + Math.max(0, line.length - 1) * LETTER_GAP) * scale,
    ),
  );
  const textHeight =
    (lines.length * GLYPH_HEIGHT + Math.max(0, lines.length - 1) * LINE_GAP) * scale;
  const width = params.width ?? textWidth + DEFAULT_MARGIN * 2 * scale;
  const height = params.height ?? textHeight + DEFAULT_MARGIN * 2 * scale;
  if (width < textWidth || height < textHeight) {
    throw new Error(
      `canvas ${width}x${height} is smaller than the text ${textWidth}x${textHeight}`,
    );
  }

  const rgb = new Uint8Array(width * height * 3).fill(255);
  const ink = (x: number, y: number): void => {
    const offset = (y * width + x) * 3;
    rgb[offset] = 0;
    rgb[offset + 1] = 0;
    rgb[offset + 2] = 0;
  };
  const startY = Math.floor((height - textHeight) / 2);
  lines.forEach((line, lineIndex) => {
    const lineWidth =
      (line.length * GLYPH_WIDTH + Math.max(0, line.length - 1) * LETTER_GAP) * scale;
    let cursor = Math.floor((width - lineWidth) / 2);
    const baseline = startY + lineIndex * (GLYPH_HEIGHT + LINE_GAP) * scale;
    for (const char of line.toUpperCase()) {
      const glyph = GLYPHS[char] ?? GLYPHS[" "];
      for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
        const bits = glyph[row] ?? "00000";
        for (let col = 0; col < GLYPH_WIDTH; col += 1) {
          if (bits[col] !== "1") {
            continue;
          }
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              ink(cursor + col * scale + dx, baseline + row * scale + dy);
            }
          }
        }
      }
      cursor += (GLYPH_WIDTH + LETTER_GAP) * scale;
    }
  });

  return { png: encodePng(rgb, width, height), width, height };
}
