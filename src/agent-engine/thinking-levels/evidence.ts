/**
 * Runtime evidence for model thinking levels: which levels a real endpoint
 * rejected (HTTP 400 on a thinking parameter) and which it accepted.
 *
 * Priority contract (docs/auto-thinking-levels.md §5): runtime-tested evidence
 * outranks the built-in catalog. A rejected level is hidden from the effective
 * ladder until its TTL ends, then re-probed by `thinking-levels refresh`.
 *
 * Storage mirrors the vision-capability pattern (src/media-understanding/
 * vision-capability.ts): one JSON file, atomic writes, an in-process cache
 * with a write queue, and a test reset hook. Tests pass their own directory —
 * nothing here may touch the real ~/.kaijibot in a test environment.
 */

import { mkdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createAsyncLock, writeJsonAtomic } from "../../infra/json-files.js";

export interface ThinkingRejection {
  /** pi level that was refused, e.g. "medium". */
  level: string;
  at: number;
  /** Epoch ms until which the level stays hidden; refreshed on repeat rejections. */
  ttlUntil: number;
  httpStatus?: number;
  providerCode?: string;
}

export interface ThinkingAcceptance {
  level: string;
  at: number;
  /** "accepted" = HTTP 200; "proven" = 200 with reasoning tokens observed. */
  kind: "accepted" | "proven";
}

export interface ThinkingEvidenceEntry {
  rejections: ThinkingRejection[];
  acceptances: ThinkingAcceptance[];
  updatedAt: number;
}

export interface ThinkingEvidenceFile {
  version: 1;
  entries: Record<string, ThinkingEvidenceEntry>;
}

export interface EvidenceProbeBudgetState {
  /** Probe attempts per model×level in the current 24h window. */
  probes: { level: string; at: number }[];
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PROBE_BUDGET = 3;
const PROBE_BUDGET_WINDOW_MS = 24 * 60 * 60 * 1000;

export function evidenceKey(provider: string, modelId: string): string {
  return `${provider}::${modelId}`;
}

function defaultEvidencePath(): string {
  return join(
    process.env.KAIJIBOT_STATE_DIR ?? join(homedir(), ".kaijibot"),
    "thinking-levels",
    "evidence.json",
  );
}

export interface ThinkingEvidenceStoreOptions {
  /** Overrides the storage file (tests MUST set a temp path). */
  filePath?: string;
  ttlMs?: number;
  /** Max probe attempts per model×level inside the probe budget window. */
  probeBudget?: number;
  now?: () => number;
}

export class ThinkingEvidenceStore {
  private readonly filePath: string;
  private readonly ttlMs: number;
  private readonly probeBudget: number;
  private readonly now: () => number;
  private cache: ThinkingEvidenceFile | undefined;
  private readonly writeLock = createAsyncLock();
  private saving: Promise<void> | undefined;

  constructor(options: ThinkingEvidenceStoreOptions = {}) {
    this.filePath =
      options.filePath ?? process.env.KAIJIBOT_THINKING_EVIDENCE_PATH ?? defaultEvidencePath();
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.probeBudget = options.probeBudget ?? DEFAULT_PROBE_BUDGET;
    this.now = options.now ?? Date.now;
  }

  /** Absolute path of the backing file (for logs and the refresh report). */
  get path(): string {
    return this.filePath;
  }

  private load(): ThinkingEvidenceFile {
    if (this.cache) {
      return this.cache;
    }
    try {
      const raw = readFileSync(this.filePath, "utf8") as string;
      const parsed = JSON.parse(raw) as ThinkingEvidenceFile;
      this.cache = parsed.version === 1 ? parsed : { version: 1, entries: {} };
    } catch {
      this.cache = { version: 1, entries: {} };
    }
    return this.cache;
  }

  private entry(provider: string, modelId: string): ThinkingEvidenceEntry {
    const file = this.load();
    const key = evidenceKey(provider, modelId);
    return file.entries[key] ?? { rejections: [], acceptances: [], updatedAt: this.now() };
  }

  private async persist(): Promise<void> {
    await this.writeLock(async () => {
      if (this.saving) {
        await this.saving;
      }
      const file = this.load();
      mkdirSync(join(this.filePath, ".."), { recursive: true });
      this.saving = writeJsonAtomic(this.filePath, file).then(() => undefined);
      await this.saving;
      this.saving = undefined;
    });
  }

  /** Levels currently hidden by an unexpired rejection. */
  activeRejections(provider: string, modelId: string): ThinkingRejection[] {
    const now = this.now();
    return this.entry(provider, modelId).rejections.filter((r) => r.ttlUntil > now);
  }

  /** All acceptances ever recorded (probes + observed successes). */
  acceptances(provider: string, modelId: string): ThinkingAcceptance[] {
    return [...this.entry(provider, modelId).acceptances];
  }

  async recordRejection(
    provider: string,
    modelId: string,
    level: string,
    detail: { httpStatus?: number; providerCode?: string } = {},
  ): Promise<void> {
    const now = this.now();
    const file = this.load();
    const key = evidenceKey(provider, modelId);
    const entry = file.entries[key] ?? { rejections: [], acceptances: [], updatedAt: now };
    const rejection: ThinkingRejection = {
      level,
      at: now,
      ttlUntil: now + this.ttlMs,
      httpStatus: detail.httpStatus,
      providerCode: detail.providerCode,
    };
    entry.rejections = [
      ...entry.rejections.filter((r) => r.level !== level && r.ttlUntil > now),
      rejection,
    ];
    entry.updatedAt = now;
    file.entries[key] = entry;
    await this.persist();
  }

  async recordAcceptance(
    provider: string,
    modelId: string,
    level: string,
    kind: "accepted" | "proven" = "accepted",
  ): Promise<void> {
    const now = this.now();
    const file = this.load();
    const key = evidenceKey(provider, modelId);
    const entry = file.entries[key] ?? { rejections: [], acceptances: [], updatedAt: now };
    // A success clears any rejection for the level (TTL re-verification).
    entry.rejections = entry.rejections.filter((r) => r.level !== level);
    if (!entry.acceptances.some((a) => a.level === level && a.kind === kind)) {
      entry.acceptances = [
        ...entry.acceptances.filter((a) => a.level !== level || kind === "proven"),
        { level, at: now, kind },
      ];
    }
    entry.updatedAt = now;
    file.entries[key] = entry;
    await this.persist();
  }

  /** Probe budget: how many attempts remain for this model×level in 24h. */
  probeBudgetRemaining(provider: string, modelId: string, level: string): number {
    const now = this.now();
    const file = this.load();
    const key = `probe:${evidenceKey(provider, modelId)}`;
    const entry = file.entries[key];
    const recent = (entry?.acceptances ?? []).filter(
      (a) => a.kind === "accepted" && a.level === level && now - a.at < PROBE_BUDGET_WINDOW_MS,
    ).length;
    return Math.max(0, this.probeBudget - recent);
  }

  async recordProbeAttempt(provider: string, modelId: string, level: string): Promise<void> {
    const now = this.now();
    const file = this.load();
    const key = `probe:${evidenceKey(provider, modelId)}`;
    const entry = file.entries[key] ?? { rejections: [], acceptances: [], updatedAt: now };
    entry.acceptances = [...entry.acceptances, { level, at: now, kind: "accepted" }];
    entry.updatedAt = now;
    file.entries[key] = entry;
    await this.persist();
  }

  /** Test hook: drop the in-process cache (the file stays). */
  resetCacheForTest(): void {
    this.cache = undefined;
  }
}
