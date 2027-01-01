/**
 * Caps the length of one NDJSON line on the way in from an agent. The SDK's
 * reader holds everything it has read of an unfinished line in memory, so a
 * frame past the cap is refused before it grows further: the stream fails with
 * the error `onOverflow` names, and the agent's stdout is no longer read.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc.
 */
export function limitLineBytes(
  input: ReadableStream<Uint8Array>,
  maxBytes: number,
  onOverflow: (seen: number) => Error,
): ReadableStream<Uint8Array> {
  let unterminated = 0;
  return input.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // Bytes after the last newline are the unfinished line; everything before it is done.
        const lastNewline = chunk.lastIndexOf(0x0a);
        unterminated =
          lastNewline === -1 ? unterminated + chunk.byteLength : chunk.byteLength - lastNewline - 1;
        if (unterminated > maxBytes) {
          controller.error(onOverflow(unterminated));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
}
