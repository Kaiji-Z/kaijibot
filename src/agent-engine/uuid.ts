/**
 * UUIDv7 ids for sessions.
 *
 * Time-ordered like the ids pi generated, so session files written by either
 * engine sort the same way. Ported from pi-agent-core 0.79.4
 * (`dist/harness/session/uuid.js`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi).
 */

let lastTimestamp = -Infinity;
let sequence = 0;

function fillRandomBytes(bytes: Uint8Array<ArrayBuffer>): void {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
    return;
  }
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

/** A UUIDv7: the first 48 bits are the Unix time in milliseconds. */
export function uuidv7(): string {
  const random = new Uint8Array(new ArrayBuffer(16));
  fillRandomBytes(random);
  const timestamp = Date.now();
  if (timestamp > lastTimestamp) {
    sequence = random[6]! * 0x1000000 + random[7]! * 0x10000 + random[8]! * 0x100 + random[9]!;
    lastTimestamp = timestamp;
  } else {
    sequence = (sequence + 1) >>> 0;
    if (sequence === 0) {
      lastTimestamp += 1;
    }
  }
  const bytes = new Uint8Array(16);
  bytes[0] = Math.floor(lastTimestamp / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(lastTimestamp / 0x100000000) & 0xff;
  bytes[2] = Math.floor(lastTimestamp / 0x1000000) & 0xff;
  bytes[3] = Math.floor(lastTimestamp / 0x10000) & 0xff;
  bytes[4] = Math.floor(lastTimestamp / 0x100) & 0xff;
  bytes[5] = lastTimestamp & 0xff;
  bytes[6] = 0x70 | ((sequence >>> 28) & 0x0f);
  bytes[7] = (sequence >>> 20) & 0xff;
  bytes[8] = 0x80 | ((sequence >>> 14) & 0x3f);
  bytes[9] = (sequence >>> 6) & 0xff;
  bytes[10] = ((sequence & 0x3f) << 2) | (random[10]! & 0x03);
  bytes[11] = random[11]!;
  bytes[12] = random[12]!;
  bytes[13] = random[13]!;
  bytes[14] = random[14]!;
  bytes[15] = random[15]!;
  return formatUuid(bytes);
}
