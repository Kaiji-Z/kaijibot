import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toSanitizedMarkdownHtml } from "../gateway/markdown.ts";
import { installCodeCopyHandler } from "./code-copy.ts";

// The renderer writes a copy button into every fenced code block; one delegated listener serves
// all of them and marks the button `copied` (the state class the old UI's handler sets).

function installClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
});

describe("installCodeCopyHandler", () => {
  it("copies the block's code and shows the copied state", async () => {
    const writeText = installClipboard();
    render(
      <div
        className="bubble__markdown"
        dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml("```sh\necho 1\n```") }}
      />,
    );
    const uninstall = installCodeCopyHandler(document);
    try {
      const button = screen.getByRole("button", { name: "Copy code" });
      fireEvent.click(button);
      await waitFor(() => expect(button.classList.contains("copied")).toBe(true));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(String(writeText.mock.calls[0]?.[0])).toContain("echo 1");
    } finally {
      uninstall();
    }
  });

  it("a click elsewhere copies nothing, and uninstalling stops the listener", () => {
    const writeText = installClipboard();
    render(
      <div>
        <p>plain text</p>
        <button type="button" className="code-block-copy" data-code="x">
          Copy code
        </button>
      </div>,
    );
    const uninstall = installCodeCopyHandler(document);
    fireEvent.click(screen.getByText("plain text"));
    expect(writeText).not.toHaveBeenCalled();
    uninstall();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("without a clipboard API the click does nothing and throws nothing", () => {
    render(
      <button type="button" className="code-block-copy" data-code="x">
        Copy code
      </button>,
    );
    const uninstall = installCodeCopyHandler(document);
    expect(() => fireEvent.click(screen.getByRole("button", { name: "Copy code" }))).not.toThrow();
    uninstall();
  });
});
