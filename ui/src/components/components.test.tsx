import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button.tsx";
import { Chip } from "./Chip.tsx";
import { cn } from "./cn.ts";

afterEach(() => {
  cleanup();
});

describe("Button", () => {
  it("is a real button that submits nothing by default and reports clicks", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Stop</Button>);
    const button = screen.getByRole("button", { name: "Stop" });
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps the type it is given and refuses clicks while disabled", () => {
    const onClick = vi.fn();
    render(
      <Button type="submit" disabled onClick={onClick}>
        Send
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Send" });
    expect(button.getAttribute("type")).toBe("submit");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("variant, size and icon change the classes", () => {
    render(
      <>
        <Button variant="primary">A</Button>
        <Button variant="danger" size="sm">
          B
        </Button>
        <Button icon aria-label="Close" />
      </>,
    );
    expect(screen.getByRole("button", { name: "A" }).className).toContain("bg-accent");
    expect(screen.getByRole("button", { name: "B" }).className).toContain("bg-danger");
    expect(screen.getByRole("button", { name: "B" }).className).toContain("h-7");
    expect(screen.getByRole("button", { name: "Close" }).className).toContain("w-9");
  });
});

describe("Chip", () => {
  it("shows its text and tone, with an icon when there is one", () => {
    render(
      <>
        <Chip tone="accent">Working</Chip>
        <Chip tone="danger" icon={<svg aria-hidden data-testid="chip-icon" />}>
          Failed
        </Chip>
      </>,
    );
    // The tone sits on the chip itself; the text is wrapped in a span that truncates.
    const working = screen.getByText("Working").closest("span")?.parentElement;
    const failed = screen.getByText("Failed").closest("span")?.parentElement;
    expect(working?.className).toContain("text-accent");
    expect(failed?.className).toContain("text-danger");
    expect(screen.getByTestId("chip-icon")).toBeTruthy();
    expect(working?.className).toContain("rounded-full");
  });
});

describe("cn", () => {
  it("joins conditional classes and lets the last conflicting Tailwind class win", () => {
    // eslint-disable-next-line no-constant-binary-expression -- the constant false is the test's subject: cn drops falsy entries
    expect(cn("a", false && "b", undefined, "c")).toBe("a c");
    expect(cn("px-2", "px-4")).toBe("px-4");
  });
});
