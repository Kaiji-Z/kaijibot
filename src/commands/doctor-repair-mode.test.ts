import { afterEach, describe, expect, it } from "vitest";
import { withEnvAsync } from "../test-utils/env.js";
import {
  isPostUpdateCoreChecksOnly,
  resolveDoctorRepairMode,
  type DoctorRepairMode,
} from "./doctor-repair-mode.js";

function repairMode(patch: Partial<DoctorRepairMode>): DoctorRepairMode {
  return { ...resolveDoctorRepairMode({ nonInteractive: true }), ...patch };
}

describe("isPostUpdateCoreChecksOnly", () => {
  const originalFullFlag = process.env.KAIJIBOT_UPDATE_DOCTOR_FULL;

  afterEach(() => {
    if (originalFullFlag === undefined) {
      delete process.env.KAIJIBOT_UPDATE_DOCTOR_FULL;
    } else {
      process.env.KAIJIBOT_UPDATE_DOCTOR_FULL = originalFullFlag;
    }
  });

  it("is false outside an update", () => {
    expect(isPostUpdateCoreChecksOnly(repairMode({ updateInProgress: false }))).toBe(false);
  });

  it("is true for the automatic doctor that runs inside an update", () => {
    expect(
      isPostUpdateCoreChecksOnly(
        repairMode({ updateInProgress: true, nonInteractive: true, shouldRepair: false }),
      ),
    ).toBe(true);
  });

  it("is false when the doctor may repair", () => {
    expect(
      isPostUpdateCoreChecksOnly(
        repairMode({ updateInProgress: true, nonInteractive: true, shouldRepair: true }),
      ),
    ).toBe(false);
  });

  it("is false for the interactive doctor shown after an update", () => {
    expect(
      isPostUpdateCoreChecksOnly(
        repairMode({ updateInProgress: true, nonInteractive: false, shouldRepair: false }),
      ),
    ).toBe(false);
  });

  it("is false when KAIJIBOT_UPDATE_DOCTOR_FULL is set", async () => {
    await withEnvAsync({ KAIJIBOT_UPDATE_DOCTOR_FULL: "1" }, async () => {
      expect(isPostUpdateCoreChecksOnly(repairMode({ updateInProgress: true }))).toBe(false);
    });
  });
});
