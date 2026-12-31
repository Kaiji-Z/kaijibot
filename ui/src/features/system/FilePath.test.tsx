import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { FilePath } from "./FilePath.tsx";

// A file's path the way a person reads it (2027-01-01, the 系统 page review): what the file is
// and its name, with the whole path one tap away — 「/prefs/tts.json」 used to be a card's line.

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => cleanup());

describe("FilePath", () => {
  it("names the file for what it is, and keeps the whole path folded under the name", () => {
    render(<FilePath path="/home/x/.kaijibot/tts.json" labelKey="voice.file" />);
    const fold = screen.getByTestId("file-path");
    expect(fold.tagName).toBe("DETAILS");
    expect(fold.hasAttribute("open")).toBe(false);
    expect(screen.getByTestId("file-path-summary").textContent).toBe(
      i18n.t("voice.file", { name: "tts.json" }),
    );
    expect(fold.textContent).toContain("/home/x/.kaijibot/tts.json");
    fireEvent.click(screen.getByTestId("file-path-summary"));
    expect(fold.hasAttribute("open")).toBe(true);
  });

  it("a path with no folder, or a Windows one, still has a name", () => {
    const view = render(<FilePath path="kaijibot.json" labelKey="update.file" />);
    expect(screen.getByTestId("file-path-summary").textContent).toBe(
      i18n.t("update.file", { name: "kaijibot.json" }),
    );
    view.unmount();
    render(<FilePath path="C:\\Users\\x\\approvals.json" labelKey="security.file" />);
    expect(screen.getByTestId("file-path-summary").textContent).toBe(
      i18n.t("security.file", { name: "approvals.json" }),
    );
  });
});
