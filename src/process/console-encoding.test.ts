import { describe, expect, it } from "vitest";
import {
  decodeCapturedOutputBuffer,
  decodeProcessOutput,
  parseWindowsCodePage,
} from "./console-encoding.js";

// `schtasks /Create /SC ONLOGON` denied on a zh-CN Windows 11 prints "错误: 拒绝访问。"
// as CP936 (GBK) bytes when its output is a pipe.
// 错误 = B4ED CEF3, 拒绝 = BEDC BEF8, 访问 = B7C3 CECA, 。= A1A3
const ZH_CN_ACCESS_DENIED_GBK = Buffer.from([
  0xb4, 0xed, 0xce, 0xf3, 0x3a, 0x20, 0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca, 0xa1, 0xa3,
]);
const ZH_CN_ACCESS_DENIED = "错误: 拒绝访问。";

describe("decodeProcessOutput", () => {
  it("returns valid UTF-8 byte-exact, split across chunks", () => {
    const text = "更新结果: OK ✓";
    const bytes = Buffer.from(text, "utf8");

    expect(decodeProcessOutput([bytes.subarray(0, 9), bytes.subarray(9)], "win32", "gbk")).toBe(
      text,
    );
  });

  it("decodes CP936 output from a Windows console tool instead of producing mojibake", () => {
    const decoded = decodeProcessOutput([ZH_CN_ACCESS_DENIED_GBK], "win32", "gbk");

    expect(decoded).toBe(ZH_CN_ACCESS_DENIED);
    // What the pre-fix runner returned: the GBK bytes read as (lossy) UTF-8.
    expect(decoded).not.toBe(ZH_CN_ACCESS_DENIED_GBK.toString("utf8"));
  });

  it("keeps the UTF-8 reading when no console encoding is known", () => {
    expect(decodeProcessOutput([ZH_CN_ACCESS_DENIED_GBK], "win32", null)).toBe(
      ZH_CN_ACCESS_DENIED_GBK.toString("utf8"),
    );
  });

  it("never re-decodes on other platforms", () => {
    expect(decodeProcessOutput([ZH_CN_ACCESS_DENIED_GBK], "linux", "gbk")).toBe(
      ZH_CN_ACCESS_DENIED_GBK.toString("utf8"),
    );
  });

  it("returns an empty string for no output", () => {
    expect(decodeProcessOutput([], "win32", "gbk")).toBe("");
  });
});

describe("console code page helpers", () => {
  it("parses the active code page from English and zh-CN chcp output", () => {
    expect(parseWindowsCodePage("Active code page: 936")).toBe(936);
    expect(parseWindowsCodePage("活动代码页: 65001")).toBe(65001);
    expect(parseWindowsCodePage("no code page")).toBeNull();
  });

  it("decodes a captured buffer with the given console encoding on Windows", () => {
    expect(
      decodeCapturedOutputBuffer({
        buffer: ZH_CN_ACCESS_DENIED_GBK,
        platform: "win32",
        windowsEncoding: "gbk",
      }),
    ).toBe(ZH_CN_ACCESS_DENIED);
  });
});
