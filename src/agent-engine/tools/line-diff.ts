/**
 * Line diff and unified patch for the edit tool's `details`.
 *
 * pi's edit tool built `details.diff` and `details.patch` with the `diff`
 * package (jsdiff), a dependency of pi that KaijiBot never declared. This module
 * implements the same greedy O(ND) edit-path search ("An O(ND) Difference
 * Algorithm and its Variations", Myers, 1986) with the tie-breaking rules jsdiff
 * applies, so an edit yields the same two strings. `pi-reference.test.ts`
 * compared them with the real pi tool, randomized cases included, until it
 * retired with the loop-layer packages.
 *
 * One deliberate difference: the search stops after `MAX_SEARCH_STEPS` steps and
 * reports the span between the common head and the common tail as one
 * replacement. Such a patch is still correct, only coarser, and the budget keeps
 * a very large edit from blocking the event loop for seconds.
 */

export type LineChangeType = "unchanged" | "added" | "removed";

export interface LineChange {
  type: LineChangeType;
  /** The lines of this change in order, each keeping its line terminator. */
  value: string;
}

/**
 * Work budget of the search: one step per path extended and per equal line
 * followed. The search runs at about eight million steps a second (measured
 * 2026-11-29), so the budget bounds it to about 0.4 s; a replaced block of
 * about 1200 lines in a 20000-line file stays below it.
 */
export const MAX_SEARCH_STEPS = 3_000_000;

/**
 * Splits text into line tokens: one line including its terminator (`\n` or
 * `\r\n`); a last line without a terminator is a token too.
 */
export function tokenizeLines(value: string): string[] {
  const linesAndNewlines = value.split(/(\n|\r\n)/);
  // Ignore the final empty token that occurs if the string ends with a new line
  if (linesAndNewlines[linesAndNewlines.length - 1] === "") {
    linesAndNewlines.pop();
  }
  const lines: string[] = [];
  for (let i = 0; i < linesAndNewlines.length; i++) {
    const part = linesAndNewlines[i];
    if (i % 2 === 1) {
      // Merge the line separator into the line before it
      lines[lines.length - 1] += part;
    } else {
      lines.push(part);
    }
  }
  return lines;
}

/** One run of a path: `count` consecutive equal lines, insertions or deletions. */
interface Step {
  type: LineChangeType;
  count: number;
  previous: Step | undefined;
}

/** The frontier of one diagonal: how far the path got in the old text and the steps it took. */
interface EditPath {
  oldPos: number;
  last: Step | undefined;
}

/** Steps done so far; `exceeded` turns true when the budget runs out. */
interface SearchBudget {
  steps: number;
  exceeded: boolean;
}

/** Extends a path by one insertion or one deletion, merging runs of the same kind. */
function extendWithPath(
  path: EditPath,
  type: "added" | "removed",
  oldPosIncrement: number,
): EditPath {
  const last = path.last;
  if (last && last.type === type) {
    return {
      oldPos: path.oldPos + oldPosIncrement,
      last: { type, count: last.count + 1, previous: last.previous },
    };
  }
  return {
    oldPos: path.oldPos + oldPosIncrement,
    last: { type, count: 1, previous: last },
  };
}

/**
 * Follows the diagonal through the lines the two texts share and records them
 * as one unchanged run. Returns the new position in the new text.
 */
function extractCommon(
  path: EditPath,
  diagonal: number,
  oldTokens: string[],
  newTokens: string[],
  budget: SearchBudget,
): number {
  const newLen = newTokens.length;
  const oldLen = oldTokens.length;
  let oldPos = path.oldPos;
  let newPos = oldPos - diagonal;
  let commonCount = 0;
  while (
    newPos + 1 < newLen &&
    oldPos + 1 < oldLen &&
    oldTokens[oldPos + 1] === newTokens[newPos + 1]
  ) {
    newPos++;
    oldPos++;
    commonCount++;
  }
  budget.steps += commonCount;
  if (commonCount > 0) {
    path.last = { type: "unchanged", count: commonCount, previous: path.last };
  }
  path.oldPos = oldPos;
  return newPos;
}

function selectBasePath(params: {
  removePath: EditPath | undefined;
  addPath: EditPath | undefined;
  canAdd: boolean;
  canRemove: boolean;
}): EditPath {
  const { removePath, addPath, canAdd, canRemove } = params;
  // Branch from the path that got farthest in the old text
  if (addPath && (!removePath || !canRemove || (canAdd && removePath.oldPos < addPath.oldPos))) {
    return extendWithPath(addPath, "added", 0);
  }
  if (removePath) {
    return extendWithPath(removePath, "removed", 1);
  }
  throw new Error("diffLines: no path to branch from");
}

/**
 * The shortest edit script, searched by length: every path with `editLength`
 * edits before any with more. `last` is undefined when both texts are empty or
 * the budget ran out (`exceeded` says which).
 */
function findEditPath(
  oldTokens: string[],
  newTokens: string[],
): { last: Step | undefined; exceeded: boolean } {
  const newLen = newTokens.length;
  const oldLen = oldTokens.length;
  const bestPath = new Map<number, EditPath>();
  const budget: SearchBudget = { steps: 0, exceeded: false };
  // Seed editLength = 0, i.e. the content starts with the same values
  const origin: EditPath = { oldPos: -1, last: undefined };
  bestPath.set(0, origin);
  const originNewPos = extractCommon(origin, 0, oldTokens, newTokens, budget);
  if (origin.oldPos + 1 >= oldLen && originNewPos + 1 >= newLen) {
    return { last: origin.last, exceeded: false };
  }

  // Once a path reaches the end of the old text on a diagonal, no diagonal
  // above it can be part of a shortest script; the same holds for the new text
  // and the diagonals below. Both bounds tighten as paths reach an end.
  let minDiagonalToConsider = Number.NEGATIVE_INFINITY;
  let maxDiagonalToConsider = Number.POSITIVE_INFINITY;
  for (let editLength = 1; ; editLength++) {
    for (
      let diagonal = Math.max(minDiagonalToConsider, -editLength);
      diagonal <= Math.min(maxDiagonalToConsider, editLength);
      diagonal += 2
    ) {
      if (++budget.steps > MAX_SEARCH_STEPS) {
        budget.exceeded = true;
        return { last: undefined, exceeded: true };
      }
      const removePath = bestPath.get(diagonal - 1);
      const addPath = bestPath.get(diagonal + 1);
      // No other diagonal reads this path again
      if (removePath) {
        bestPath.delete(diagonal - 1);
      }
      // Where an insertion lands the path in the new text
      const addPathNewPos = addPath ? addPath.oldPos - diagonal : 0;
      const canAdd = addPath !== undefined && 0 <= addPathNewPos && addPathNewPos < newLen;
      const canRemove = removePath !== undefined && removePath.oldPos + 1 < oldLen;
      if (!canAdd && !canRemove) {
        // The path cannot be extended: drop it
        bestPath.delete(diagonal);
        continue;
      }
      const basePath = selectBasePath({ removePath, addPath, canAdd, canRemove });
      const newPos = extractCommon(basePath, diagonal, oldTokens, newTokens, budget);
      if (basePath.oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
        // The path reached the end of both texts: this is a shortest script
        return { last: basePath.last, exceeded: false };
      }
      bestPath.set(diagonal, basePath);
      if (basePath.oldPos + 1 >= oldLen) {
        maxDiagonalToConsider = Math.min(maxDiagonalToConsider, diagonal - 1);
      }
      if (newPos + 1 >= newLen) {
        minDiagonalToConsider = Math.max(minDiagonalToConsider, diagonal + 1);
      }
    }
  }
}

/** Gives each run of the script its lines. */
function buildChanges(last: Step, oldTokens: string[], newTokens: string[]): LineChange[] {
  // The runs are linked newest first; walk them oldest first
  const steps: Step[] = [];
  for (let step: Step | undefined = last; step; step = step.previous) {
    steps.push(step);
  }
  steps.reverse();

  const changes: LineChange[] = [];
  let newPos = 0;
  let oldPos = 0;
  for (const step of steps) {
    if (step.type !== "removed") {
      changes.push({
        type: step.type,
        value: newTokens.slice(newPos, newPos + step.count).join(""),
      });
      newPos += step.count;
      if (step.type === "unchanged") {
        oldPos += step.count;
      }
    } else {
      changes.push({
        type: "removed",
        value: oldTokens.slice(oldPos, oldPos + step.count).join(""),
      });
      oldPos += step.count;
    }
  }
  return changes;
}

/** The lines between the common head and the common tail, as one replacement. */
function wholeSpanReplacement(oldTokens: string[], newTokens: string[]): LineChange[] {
  let head = 0;
  while (
    head < oldTokens.length &&
    head < newTokens.length &&
    oldTokens[head] === newTokens[head]
  ) {
    head++;
  }
  let tail = 0;
  while (
    tail < oldTokens.length - head &&
    tail < newTokens.length - head &&
    oldTokens[oldTokens.length - 1 - tail] === newTokens[newTokens.length - 1 - tail]
  ) {
    tail++;
  }
  const oldRest = oldTokens.length - head - tail;
  const newRest = newTokens.length - head - tail;
  const changes: LineChange[] = [];
  if (head > 0) {
    changes.push({ type: "unchanged", value: oldTokens.slice(0, head).join("") });
  }
  if (oldRest > 0) {
    changes.push({ type: "removed", value: oldTokens.slice(head, head + oldRest).join("") });
  }
  if (newRest > 0) {
    changes.push({ type: "added", value: newTokens.slice(head, head + newRest).join("") });
  }
  if (tail > 0) {
    changes.push({ type: "unchanged", value: oldTokens.slice(oldTokens.length - tail).join("") });
  }
  return changes;
}

/**
 * Compares two texts line by line: a list of unchanged, added and removed runs
 * that reproduce the new text when the added runs replace the removed ones.
 */
export function diffLines(oldText: string, newText: string): LineChange[] {
  const oldTokens = tokenizeLines(oldText);
  const newTokens = tokenizeLines(newText);
  const { last, exceeded } = findEditPath(oldTokens, newTokens);
  if (last === undefined) {
    return exceeded ? wholeSpanReplacement(oldTokens, newTokens) : [];
  }
  return buildChanges(last, oldTokens, newTokens);
}

interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** Splits text into lines that keep their terminator; a last line without one comes last. */
function splitLines(text: string): string[] {
  const hasTrailingNl = text.endsWith("\n");
  const result = text.split("\n").map((line) => `${line}\n`);
  const last = result.pop();
  if (last === undefined) {
    return [];
  }
  if (hasTrailingNl) {
    return result;
  }
  // The last line has no terminator
  return [...result, last.slice(0, -1)];
}

function contextLines(lines: string[]): string[] {
  return lines.map((entry) => ` ${entry}`);
}

/**
 * A unified patch from `oldContent` to `newContent`, with both file headers
 * naming `path` and `context` lines of context around each change.
 */
export function createUnifiedPatch(
  path: string,
  oldContent: string,
  newContent: string,
  context = 4,
): string {
  const entries: Array<{ type: LineChangeType; lines: string[] }> = diffLines(
    oldContent,
    newContent,
  ).map((change) => ({ type: change.type, lines: splitLines(change.value) }));
  // An empty unchanged entry closes a hunk that ends with a change
  entries.push({ type: "unchanged", lines: [] });

  const hunks: PatchHunk[] = [];
  let oldRangeStart = 0;
  let newRangeStart = 0;
  let curRange: string[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (let i = 0; i < entries.length; i++) {
    const current = entries[i];
    const lines = current.lines;
    if (current.type !== "unchanged") {
      // The first change of a hunk starts it, with the context before it
      if (oldRangeStart === 0) {
        const prev = entries[i - 1];
        oldRangeStart = oldLine;
        newRangeStart = newLine;
        if (prev && context > 0) {
          curRange = contextLines(prev.lines.slice(-context));
          oldRangeStart -= curRange.length;
          newRangeStart -= curRange.length;
        }
      }
      for (const line of lines) {
        curRange.push(`${current.type === "added" ? "+" : "-"}${line}`);
      }
      // Track the updated file position
      if (current.type === "added") {
        newLine += lines.length;
      } else {
        oldLine += lines.length;
      }
      continue;
    }

    // Identical context lines
    if (oldRangeStart !== 0) {
      if (lines.length <= context * 2 && i < entries.length - 2) {
        // Short enough to belong to the hunk that is open and the next one
        for (const line of contextLines(lines)) {
          curRange.push(line);
        }
      } else {
        // End the range and output it
        const contextSize = Math.min(lines.length, context);
        for (const line of contextLines(lines.slice(0, contextSize))) {
          curRange.push(line);
        }
        hunks.push({
          oldStart: oldRangeStart,
          oldLines: oldLine - oldRangeStart + contextSize,
          newStart: newRangeStart,
          newLines: newLine - newRangeStart + contextSize,
          lines: curRange,
        });
        oldRangeStart = 0;
        newRangeStart = 0;
        curRange = [];
      }
    }
    oldLine += lines.length;
    newLine += lines.length;
  }

  const output = [`--- ${path}`, `+++ ${path}`];
  for (const hunk of hunks) {
    let { oldStart, newStart } = hunk;
    const { oldLines, newLines } = hunk;
    // Unified Diff Format quirk: if the chunk size is 0, the start is one lower
    // than one would expect
    if (oldLines === 0) {
      oldStart -= 1;
    }
    if (newLines === 0) {
      newStart -= 1;
    }
    output.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
    for (const line of hunk.lines) {
      if (line.endsWith("\n")) {
        output.push(line.slice(0, -1));
      } else {
        output.push(line, "\\ No newline at end of file");
      }
    }
  }
  return `${output.join("\n")}\n`;
}
