import { setTimeout as sleepNative } from "node:timers/promises";

/**
 * Asks agy itself whether it is signed in and what is left of the account's
 * quota — `agy login --status` and `agy usage --output-format json`, the
 * vendor's own read-only commands. No credential file is read or copied for
 * this: agy answers from its own store, in the operator's own home.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — the probe's shape (startup retries,
 * a five-minute cache); Orca probes `session/list` in a temporary home, which
 * this does not: agy lists sessions without a sign-in (found 2027-01-01), so
 * the list proved nothing.
 */

/** One finished run of agy; `code` null when it could not run at all (`error` says why). */
export type AntigravityRunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
};

/** Runs agy with the given arguments, in the home the sessions use. */
export type AntigravityRun = (args: string[]) => Promise<AntigravityRunResult>;

export type AntigravitySignInState = {
  state: "signed-in" | "signed-out" | "unknown";
  /** agy's own words: who is signed in, or why it could not say. */
  detail: string;
};

export type AntigravityQuotaBucket = {
  id: string;
  name: string;
  window: string;
  /** 0..1 of the limit that is left. */
  remainingFraction: number;
  resetTime?: string;
};

export type AntigravityQuotaGroup = {
  name: string;
  buckets: AntigravityQuotaBucket[];
};

export type AntigravityQuota = {
  readAt: number;
  groups: AntigravityQuotaGroup[];
};

export type AntigravityProbe = {
  signIn(): Promise<AntigravitySignInState>;
  quota(): Promise<AntigravityQuota | null>;
  /** Forget what was learned; the next question asks agy again. */
  invalidate(): void;
};

/** A probe that could not run at all is tried again after these waits (agy may still be starting). */
export const AGY_SIGN_IN_RETRY_DELAYS_MS: readonly number[] = [150, 250, 400];
/** What agy answered is kept this long; a sign-in or a lot of talking changes it slowly. */
export const AGY_PROBE_CACHE_MS = 5 * 60_000;
/** One agy status answer takes about a second; this is the ceiling. */
export const AGY_PROBE_TIMEOUT_MS = 15_000;

type UsageAnswer = {
  command?: {
    data?: {
      groups?: Array<{
        name?: unknown;
        buckets?: Array<{
          id?: unknown;
          name?: unknown;
          window?: unknown;
          remaining_fraction?: unknown;
          reset_time?: unknown;
        }>;
      }>;
    };
  };
};

/** The quota groups in agy's answer, or null when the answer carries none. */
export function parseAntigravityUsage(stdout: string): AntigravityQuotaGroup[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const groups = (parsed as UsageAnswer | null)?.command?.data?.groups;
  if (!Array.isArray(groups) || groups.length === 0) {
    return null;
  }
  const read: AntigravityQuotaGroup[] = [];
  for (const group of groups) {
    if (typeof group?.name !== "string" || !Array.isArray(group.buckets)) {
      continue;
    }
    const buckets: AntigravityQuotaBucket[] = [];
    for (const bucket of group.buckets) {
      if (typeof bucket?.id !== "string" || typeof bucket.remaining_fraction !== "number") {
        continue;
      }
      buckets.push({
        id: bucket.id,
        name: typeof bucket.name === "string" ? bucket.name : bucket.id,
        window: typeof bucket.window === "string" ? bucket.window : "",
        remainingFraction: bucket.remaining_fraction,
        ...(typeof bucket.reset_time === "string" && bucket.reset_time
          ? { resetTime: bucket.reset_time }
          : {}),
      });
    }
    if (buckets.length > 0) {
      read.push({ name: group.name, buckets });
    }
  }
  return read.length > 0 ? read : null;
}

const percentLeft = (fraction: number): string => `${Math.round(fraction * 100)}%`;

/** One line a group, the way a person would say it. */
export function formatAntigravityQuota(quota: AntigravityQuota): string[] {
  return quota.groups.map((group) => {
    const parts = group.buckets.map((bucket) => {
      const window = bucket.window === "5h" ? "5-hour" : bucket.window || bucket.name;
      const reset = bucket.resetTime ? ` (resets ${bucket.resetTime})` : "";
      return `${window} ${percentLeft(bucket.remainingFraction)} left${reset}`;
    });
    return `${group.name}: ${parts.join(", ")}`;
  });
}

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

export function createAntigravityProbe(deps: {
  run: AntigravityRun;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): AntigravityProbe {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => sleepNative(ms));
  let signInCached: { at: number; value: AntigravitySignInState } | null = null;
  let signInInFlight: Promise<AntigravitySignInState> | null = null;
  let quotaCached: { at: number; value: AntigravityQuota } | null = null;
  let quotaInFlight: Promise<AntigravityQuota | null> | null = null;

  async function askSignIn(): Promise<AntigravitySignInState> {
    // A run that could not happen at all is not an answer; agy may still be starting.
    for (let attempt = 0; ; attempt++) {
      const result = await deps.run(["login", "--status"]);
      if (result.code === 0) {
        return { state: "signed-in", detail: firstLine(result.stdout) || "Signed in." };
      }
      if (result.code === 1) {
        return { state: "signed-out", detail: firstLine(result.stderr || result.stdout) };
      }
      const delay = AGY_SIGN_IN_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        return {
          state: "unknown",
          detail:
            result.error ??
            (result.code === null
              ? "agy could not be run."
              : `agy login --status exited with code ${result.code}.`),
        };
      }
      await sleep(delay);
    }
  }

  async function askQuota(): Promise<AntigravityQuota | null> {
    const result = await deps.run(["usage", "--output-format", "json"]);
    if (result.code !== 0) {
      return null;
    }
    const groups = parseAntigravityUsage(result.stdout);
    return groups ? { readAt: now(), groups } : null;
  }

  return {
    async signIn() {
      if (signInCached && now() - signInCached.at < AGY_PROBE_CACHE_MS) {
        return signInCached.value;
      }
      signInInFlight ??= askSignIn().then((value) => {
        // Not knowing is not kept: the next question asks again.
        if (value.state !== "unknown") {
          signInCached = { at: now(), value };
        }
        return value;
      });
      try {
        return await signInInFlight;
      } finally {
        signInInFlight = null;
      }
    },
    async quota() {
      if (quotaCached && now() - quotaCached.at < AGY_PROBE_CACHE_MS) {
        return quotaCached.value;
      }
      quotaInFlight ??= askQuota().then((value) => {
        if (value) {
          quotaCached = { at: now(), value };
        }
        return value;
      });
      try {
        return await quotaInFlight;
      } finally {
        quotaInFlight = null;
      }
    },
    invalidate() {
      signInCached = null;
      quotaCached = null;
    },
  };
}
