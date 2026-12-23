// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  asciiLogoGeometry,
  KAIJIBOT_ASCII,
  KAIJIBOT_MARK_COLUMNS,
  LOGO_CELL_WIDTH,
  type LogoGeometry,
  type LogoShape,
} from "./ascii-logo.ts";
import { AsciiLogo } from "./AsciiLogo.tsx";

// The name as the old Control UI's sidebar drew it in text: the same characters, now as shapes.

type Point = [number, number];
type Edge = Extract<LogoShape, { kind: "edge" }>;
type Block = Extract<LogoShape, { kind: "block" }>;

function ends(d: string): [Point, Point] {
  const points = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(
    (match) => [Number(match[1]), Number(match[2])] as Point,
  );
  return [points[0], points[points.length - 1]];
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const same = (a: Point, b: Point) => near(a[0], b[0]) && near(a[1], b[1]);

/** On the outline of a block: where a shadow line runs into the letter it belongs to. */
function onBlock(point: Point, block: Block): boolean {
  const withinX = point[0] >= block.x - 1e-6 && point[0] <= block.x + block.width + 1e-6;
  const withinY = point[1] >= block.y - 1e-6 && point[1] <= block.y + block.height + 1e-6;
  return (
    (withinX && (near(point[1], block.y) || near(point[1], block.y + block.height))) ||
    (withinY && (near(point[0], block.x) || near(point[0], block.x + block.width)))
  );
}

/** Every shadow line ends where another begins or where it meets its letter: no loose ends. */
function expectClosedEdges(geometry: LogoGeometry) {
  const edges = geometry.shapes.filter((shape): shape is Edge => shape.kind === "edge");
  const blocks = geometry.shapes.filter((shape): shape is Block => shape.kind === "block");
  const everyEnd = edges.flatMap((edge) => ends(edge.d));
  edges.forEach((edge, index) => {
    for (const end of ends(edge.d)) {
      const meetsLine = everyEnd.some(
        (other, otherIndex) => Math.floor(otherIndex / 2) !== index && same(other, end),
      );
      if (!meetsLine && !blocks.some((block) => onBlock(end, block))) {
        throw new Error(`a shadow line ends in the open: ${end} on ${edge.d}`);
      }
    }
  });
}

describe("asciiLogoGeometry", () => {
  it("fills every block cell of the art and no other", () => {
    const geometry = asciiLogoGeometry(KAIJIBOT_ASCII);
    const cells = KAIJIBOT_ASCII.join("").split("█").length - 1;
    const filled = geometry.shapes
      .filter((shape): shape is Block => shape.kind === "block")
      .reduce((sum, block) => sum + (block.width * block.height) / LOGO_CELL_WIDTH, 0);
    expect(filled).toBe(cells);
    expect(geometry.width).toBe(
      Math.max(...KAIJIBOT_ASCII.map((line) => line.trimEnd().length)) * LOGO_CELL_WIDTH,
    );
    expect(geometry.height).toBe(KAIJIBOT_ASCII.length);
  });

  it("draws each shadow glyph as the two lines of a box-drawing edge", () => {
    expect(asciiLogoGeometry(["╚═╝"]).shapes).toEqual([
      { kind: "edge", d: "M0.2 0 L0.2 0.6 L0.6 0.6" },
      { kind: "edge", d: "M0.4 0 L0.4 0.4 L0.6 0.4" },
      { kind: "edge", d: "M0.6 0.4 L1.2 0.4" },
      { kind: "edge", d: "M0.6 0.6 L1.2 0.6" },
      { kind: "edge", d: "M1.6 0 L1.6 0.6 L1.2 0.6" },
      { kind: "edge", d: "M1.4 0 L1.4 0.4 L1.2 0.4" },
    ]);
    // A letter with its shadow: the block, then the two lines that close its right side.
    expect(asciiLogoGeometry(["██╔", "╚═╝"]).shapes).toEqual([
      { kind: "block", x: 0, y: 0, width: 1.2, height: 1 },
      { kind: "edge", d: "M1.4 1 L1.4 0.4 L1.8 0.4" },
      { kind: "edge", d: "M1.6 1 L1.6 0.6 L1.8 0.6" },
      { kind: "edge", d: "M0.2 1 L0.2 1.6 L0.6 1.6" },
      { kind: "edge", d: "M0.4 1 L0.4 1.4 L0.6 1.4" },
      { kind: "edge", d: "M0.6 1.4 L1.2 1.4" },
      { kind: "edge", d: "M0.6 1.6 L1.2 1.6" },
      { kind: "edge", d: "M1.6 1 L1.6 1.6 L1.2 1.6" },
      { kind: "edge", d: "M1.4 1 L1.4 1.4 L1.2 1.4" },
    ]);
  });

  it("leaves no shadow line ending in the open — the name and its first letter", () => {
    expectClosedEdges(asciiLogoGeometry(KAIJIBOT_ASCII));
    expectClosedEdges(asciiLogoGeometry(KAIJIBOT_ASCII, KAIJIBOT_MARK_COLUMNS));
  });

  it("keeps the first letter on its own for the rail", () => {
    const mark = asciiLogoGeometry(KAIJIBOT_ASCII, KAIJIBOT_MARK_COLUMNS);
    const firstLetter = KAIJIBOT_ASCII.map((line) => line.slice(0, KAIJIBOT_MARK_COLUMNS));
    expect(mark.width).toBe(KAIJIBOT_MARK_COLUMNS * LOGO_CELL_WIDTH);
    expect(mark.shapes).toEqual(asciiLogoGeometry(firstLetter).shapes);
    for (const shape of mark.shapes) {
      const right =
        shape.kind === "block"
          ? shape.x + shape.width
          : Math.max(...[...shape.d.matchAll(/[ML]([\d.]+) /g)].map((match) => Number(match[1])));
      expect(right).toBeLessThanOrEqual(mark.width + 1e-6);
    }
  });
});

describe("AsciiLogo", () => {
  afterEach(cleanup);

  it("is one image named for the name it spells, whatever a device's fonts", () => {
    render(<AsciiLogo />);
    const logo = screen.getByRole("img", { name: "KaijiBot" });
    expect(logo.tagName.toLowerCase()).toBe("svg");
    const name = asciiLogoGeometry(KAIJIBOT_ASCII);
    expect(logo.getAttribute("viewBox")).toBe(`0 0 ${name.width} ${name.height}`);
    expect(logo.querySelectorAll("rect").length).toBe(
      name.shapes.filter((shape) => shape.kind === "block").length,
    );
    expect(logo.querySelectorAll("path").length).toBe(
      name.shapes.filter((shape) => shape.kind === "edge").length,
    );
    expect(logo.textContent).toBe("");
  });

  it("is the first letter alone when asked for the mark", () => {
    render(<AsciiLogo mark />);
    expect(screen.getByRole("img", { name: "KaijiBot" }).getAttribute("viewBox")).toBe("0 0 4.8 6");
  });
});
