import { describe, expect, it } from "vitest";
import {
  computeReconnectDelayMs,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
} from "./reconnect-backoff.ts";

const sequence = (random: number, attempts: number) =>
  Array.from({ length: attempts }, (_, index) => computeReconnectDelayMs(index + 1, random));

describe("computeReconnectDelayMs", () => {
  it("starts at one second and doubles on every attempt", () => {
    expect(sequence(0.5, 6)).toEqual([1000, 2000, 4000, 8000, 16000, 30000]);
  });

  it("never waits longer than 30 seconds, whatever the attempt and the random draw", () => {
    for (let attempt = 1; attempt <= 40; attempt += 1) {
      for (const random of [0, 0.01, 0.5, 0.99, 1]) {
        const delay = computeReconnectDelayMs(attempt, random);
        expect(delay).toBeLessThanOrEqual(RECONNECT_MAX_DELAY_MS);
        expect(delay).toBeGreaterThan(0);
      }
    }
  });

  it("jitters each delay by at most 20 percent around the doubling value", () => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const exponential = RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1);
      expect(computeReconnectDelayMs(attempt, 0)).toBe(Math.round(exponential * 0.8));
      expect(computeReconnectDelayMs(attempt, 1)).toBe(Math.round(exponential * 1.2));
      for (let step = 0; step <= 10; step += 1) {
        const delay = computeReconnectDelayMs(attempt, step / 10);
        expect(delay).toBeGreaterThanOrEqual(Math.round(exponential * 0.8));
        expect(delay).toBeLessThanOrEqual(Math.round(exponential * 1.2));
      }
    }
  });

  it("once the doubling passes the cap the wait is pinned at 30 seconds", () => {
    expect(sequence(0, 9)).toEqual([800, 1600, 3200, 6400, 12800, 25600, 30000, 30000, 30000]);
    expect(sequence(1, 9)).toEqual([1200, 2400, 4800, 9600, 19200, 30000, 30000, 30000, 30000]);
    expect(sequence(0.5, 8)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it("does not go backwards for a fixed draw, and only doubles until the cap", () => {
    const delays = sequence(0.37, 10);
    for (let index = 1; index < delays.length; index += 1) {
      expect(delays[index]).toBeGreaterThanOrEqual(delays[index - 1]);
    }
    expect(delays[1] / delays[0]).toBeCloseTo(2, 5);
  });

  it("treats a non-finite attempt as the first one", () => {
    expect(computeReconnectDelayMs(Number.NaN, 0.5)).toBe(1000);
    expect(computeReconnectDelayMs(0, 0.5)).toBe(1000);
    expect(computeReconnectDelayMs(-3, 0.5)).toBe(1000);
  });
});
