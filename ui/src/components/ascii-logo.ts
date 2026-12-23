// The KaijiBot name as the CLI prints it (src/cli/banner.ts has its own, wider copy): block
// letters with an ANSI-shadow edge. The shell draws it as shapes (AsciiLogo.tsx) rather than as
// text, so it looks the same whatever font a device has — a phone's monospace has few
// box-drawing glyphs to spare — at any size, in the theme's color.

/** Each line is as wide as its longest one needs; a space is an empty cell. */
export const KAIJIBOT_ASCII: readonly string[] = [
  "██╗  ██╗ █████╗ ██╗     ██╗██╗██████╗  ██████╗ ████████╗",
  "██║ ██╔╝██╔══██╗██║     ██║██║██╔══██╗██╔═══██╗╚══██╔══╝",
  "█████╔╝ ███████║██║     ██║██║██████╔╝██║   ██║   ██║   ",
  "██╔═██╗ ██╔══██║██║██   ██║██║██╔══██╗██║   ██║   ██║   ",
  "██║  ██╗██║  ██║██║╚█████╔╝██║██████╔╝╚██████╔╝   ██║   ",
  "╚═╝  ╚═╝╚═╝  ╚═╝╚═╝ ╚════╝ ╚═╝╚═════╝  ╚═════╝    ╚═╝   ",
];

/** The first letter on its own: what the icon rail has room for. */
export const KAIJIBOT_MARK_COLUMNS = 8;

/** A cell is taller than it is wide, as a monospace character is. */
export const LOGO_CELL_WIDTH = 0.6;

/** The shadow's edge is two lines: each runs this far from the cell's midline, this thick. */
export const LOGO_EDGE_OFFSET = 0.1;
export const LOGO_EDGE_WIDTH = 0.07;

export type LogoShape =
  /** A run of block cells. */
  | { kind: "block"; x: number; y: number; width: number; height: number }
  /** One line of a shadow edge: through the midlines of its cells. */
  | { kind: "edge"; d: string };

/** The drawing's size in cells' units and what it is made of. */
export type LogoGeometry = { width: number; height: number; shapes: readonly LogoShape[] };

/** The name drawn as shapes; [columns] keeps only the first that many cells of every line. */
export function asciiLogoGeometry(lines: readonly string[], columns?: number): LogoGeometry {
  const cells = lines.map((line) => [...line.trimEnd()]);
  const count = columns ?? Math.max(...cells.map((line) => line.length));
  const shapes: LogoShape[] = [];
  cells.forEach((line, row) => {
    let run = 0;
    for (let column = 0; column <= count; column += 1) {
      if (column < count && line[column] === "█") {
        run += 1;
        continue;
      }
      if (run > 0) {
        shapes.push({
          kind: "block",
          x: round((column - run) * LOGO_CELL_WIDTH),
          y: row,
          width: round(run * LOGO_CELL_WIDTH),
          height: 1,
        });
        run = 0;
      }
      if (column < count) {
        shapes.push(...edgePaths(line[column], column * LOGO_CELL_WIDTH, row));
      }
    }
  });
  return { width: round(count * LOGO_CELL_WIDTH), height: lines.length, shapes };
}

/** The two lines a shadow glyph draws in its cell, or nothing for a cell that is not one. */
function edgePaths(glyph: string, x0: number, y0: number): LogoShape[] {
  const x1 = x0 + LOGO_CELL_WIDTH;
  const y1 = y0 + 1;
  const xl = x0 + LOGO_CELL_WIDTH / 2 - LOGO_EDGE_OFFSET;
  const xr = x0 + LOGO_CELL_WIDTH / 2 + LOGO_EDGE_OFFSET;
  const yt = y0 + 0.5 - LOGO_EDGE_OFFSET;
  const yb = y0 + 0.5 + LOGO_EDGE_OFFSET;
  const line = (ax: number, ay: number, bx: number, by: number) =>
    `M${round(ax)} ${round(ay)} L${round(bx)} ${round(by)}`;
  const bend = (ax: number, ay: number, cx: number, cy: number, bx: number, by: number) =>
    `M${round(ax)} ${round(ay)} L${round(cx)} ${round(cy)} L${round(bx)} ${round(by)}`;
  const edge = (d: string): LogoShape => ({ kind: "edge", d });
  switch (glyph) {
    case "═":
      return [edge(line(x0, yt, x1, yt)), edge(line(x0, yb, x1, yb))];
    case "║":
      return [edge(line(xl, y0, xl, y1)), edge(line(xr, y0, xr, y1))];
    case "╔":
      return [edge(bend(xl, y1, xl, yt, x1, yt)), edge(bend(xr, y1, xr, yb, x1, yb))];
    case "╗":
      return [edge(bend(xr, y1, xr, yt, x0, yt)), edge(bend(xl, y1, xl, yb, x0, yb))];
    case "╚":
      return [edge(bend(xl, y0, xl, yb, x1, yb)), edge(bend(xr, y0, xr, yt, x1, yt))];
    case "╝":
      return [edge(bend(xr, y0, xr, yb, x0, yb)), edge(bend(xl, y0, xl, yt, x0, yt))];
    default:
      return [];
  }
}

function round(value: number): number {
  return Number(value.toFixed(3));
}
