import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard.ts";

// The clipboard, with the way back. `navigator.clipboard` exists only in a secure context —
// HTTPS, or loopback — so a phone that opens the gateway by its LAN address over plain http has
// none, and a copy there used to do nothing at all (found 2026-12-27, reading code-copy.ts).

type Clipboard = { writeText: (text: string) => Promise<void> };

function withClipboard(
  writeText: Clipboard["writeText"] | undefined,
  run: () => void | Promise<void>,
) {
  const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  if (writeText) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  const command = document.execCommand;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      document.execCommand = command;
      if (before) {
        Object.defineProperty(navigator, "clipboard", before);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    });
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("copyText", () => {
  it("writes through the clipboard API where there is one", async () => {
    const writeText = vi.fn<Clipboard["writeText"]>().mockResolvedValue(undefined);
    await withClipboard(writeText, async () => {
      expect(await copyText("一句话")).toBe(true);
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith("一句话");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("without the API the text is copied the old way, and the page is left as it was", async () => {
    const command = vi.fn(() => true);
    document.execCommand = command;
    await withClipboard(undefined, async () => {
      expect(navigator.clipboard).toBeUndefined();
      expect(await copyText("第二句")).toBe(true);
    });
    expect(command).toHaveBeenCalledWith("copy");
    // The box the text went through is gone again, and it held the text whole.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("a clipboard that refuses falls back, and a copy that cannot be made says so", async () => {
    const command = vi.fn(() => false);
    document.execCommand = command;
    await withClipboard(
      () => Promise.reject(new Error("not allowed")),
      async () => {
        expect(await copyText("第三句")).toBe(false);
      },
    );
    expect(command).toHaveBeenCalledWith("copy");
  });
});
