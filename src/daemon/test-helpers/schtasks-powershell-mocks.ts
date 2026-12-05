import { vi } from "vitest";

// Controllable stand-ins for the ScheduledTasks PowerShell cmdlets. The defaults say
// "no PowerShell here", so the legacy schtasks path and its response queues keep their order.
// Plain module-scope mocks (not vi.hoisted): vitest forbids importing an exported hoisted
// variable into a file that also calls vi.mock.
export const powerShellTaskMocks = {
  register: vi.fn(),
  updateAction: vi.fn(),
  updateSettings: vi.fn(),
};

export function resetPowerShellTaskMocks() {
  for (const mock of Object.values(powerShellTaskMocks)) {
    mock.mockReset();
    mock.mockResolvedValue({
      ok: false,
      reason: "unsupported-platform",
      detail: "test: PowerShell unavailable",
    });
  }
}
