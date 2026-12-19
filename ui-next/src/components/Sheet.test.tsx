// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { Sheet } from "./Sheet.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Sheet", () => {
  it("renders nothing while closed and a titled dialog while open", () => {
    const media = installFakeLayoutMedia("phone");
    const { rerender } = render(
      <Sheet open={false} onOpenChange={() => {}} title="Hand off">
        <p>The body</p>
      </Sheet>,
    );
    expect(screen.queryByTestId("sheet")).toBeNull();
    rerender(
      <Sheet open onOpenChange={() => {}} title="Hand off" description="Who takes it?">
        <p>The body</p>
      </Sheet>,
    );
    expect(screen.getByRole("dialog", { name: "Hand off" })).toBeTruthy();
    expect(screen.getByText("The body")).toBeTruthy();
    expect(screen.getByText("Who takes it?").id).toBe(
      screen.getByRole("dialog").getAttribute("aria-describedby"),
    );
    expect(screen.getByTestId("sheet").getAttribute("data-side")).toBe("bottom");
    expect(screen.queryByTestId("sheet-footer")).toBeNull();
    cleanup();
    media.restore();
  });

  // The dimmed area dismisses through Radix's pointer handling, which jsdom does not carry;
  // that path is checked in a real browser (kit script t12-live.mjs).
  it("Esc and the close button each ask to close", async () => {
    const media = installFakeLayoutMedia("phone");
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange} title="Details">
        <p>Body</p>
      </Sheet>,
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("sheet-overlay")).toBeTruthy();
    cleanup();
    media.restore();
  });

  it("is a bottom sheet on the phone layout and a side panel elsewhere", () => {
    const media = installFakeLayoutMedia("phone");
    const { unmount } = render(
      <Sheet open onOpenChange={() => {}} title="Where">
        <p>Body</p>
      </Sheet>,
    );
    expect(screen.getByTestId("sheet").getAttribute("data-side")).toBe("bottom");
    unmount();
    media.set("wide");
    render(
      <Sheet open onOpenChange={() => {}} title="Where">
        <p>Body</p>
      </Sheet>,
    );
    expect(screen.getByTestId("sheet").getAttribute("data-side")).toBe("right");
    cleanup();
    media.restore();
  });

  it("an explicit side wins, and footer actions land in the footer", () => {
    render(
      <Sheet
        open
        onOpenChange={() => {}}
        title="Stop"
        side="right"
        footer={<button type="button">Yes</button>}
      >
        <p>Body</p>
      </Sheet>,
    );
    expect(screen.getByTestId("sheet").getAttribute("data-side")).toBe("right");
    expect(screen.getByTestId("sheet-footer").contains(screen.getByText("Yes"))).toBe(true);
  });
});
