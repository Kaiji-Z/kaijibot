import JSZip from "jszip";

/**
 * Word (.docx) and Excel (.xlsx) documents read as text.
 *
 * Both formats are zip containers of XML, which `jszip` — a runtime dependency already — opens;
 * the text is then read from the XML with nothing else: no office parser, no new dependency
 * (operator decision 2026-12-29: these two join the documents a chat attachment may be). What
 * comes out is the words a person would read — paragraphs and table rows for Word, one line a
 * row with a tab between cells for Excel — not a rendering: no styles, no dates (a date is a
 * number in the file and stays one), no images, and for Excel the numbers a formula last
 * calculated, never the formula itself.
 */

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const OFFICE_MIMES: ReadonlySet<string> = new Set([DOCX_MIME, XLSX_MIME]);

/**
 * Uncompressed bytes one part may hold. A 5 MB zip can claim gigabytes, so each part is read
 * through a counting stream and cut off here rather than trusted.
 */
export const DEFAULT_OFFICE_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

export type OfficeExtractOptions = {
  maxUncompressedBytes?: number;
};

export function isOfficeMime(mimeType: string | undefined): mimeType is string {
  return typeof mimeType === "string" && OFFICE_MIMES.has(mimeType);
}

/**
 * Reads the document's text. Every failure is an `Error` in the caller's words — a file that
 * is not what its type says, cannot be opened, or is too large to read — so the gateway can
 * refuse the attachment by name; nothing here is an infrastructure fault.
 */
export async function extractOfficeText(
  buffer: Buffer,
  mimeType: string,
  options: OfficeExtractOptions = {},
): Promise<{ text: string }> {
  const maxBytes = options.maxUncompressedBytes ?? DEFAULT_OFFICE_MAX_UNCOMPRESSED_BYTES;
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    throw new Error(`could not be read as a ${kindOf(mimeType)} (${String(error)})`, {
      cause: error,
    });
  }
  const read = (part: string) => readPart(zip, part, maxBytes);
  if (mimeType === DOCX_MIME) {
    return { text: docxText(await read("word/document.xml").catch(missing("Word document"))) };
  }
  return { text: await xlsxText(read) };
}

function kindOf(mimeType: string): string {
  return mimeType === DOCX_MIME ? "Word document" : "Excel workbook";
}

/** A part the container does not have: the file is not of its type. */
function missing(kind: string): (error: unknown) => never {
  return (error: unknown) => {
    if (error instanceof MissingPartError) {
      throw new Error(`not a ${kind}: ${error.message}`);
    }
    throw error;
  };
}

class MissingPartError extends Error {}

/**
 * The helper's event stream. `internalStream` is on every entry at runtime — the package's own
 * `nodeStream` and `async` are built on it — but its typings leave it out, so it is named here.
 * It is the one reading that can be stopped part-way, which is what the cap needs.
 */
type InternalStream = {
  on(event: "data", listener: (chunk: Uint8Array) => void): InternalStream;
  on(event: "error", listener: (error: unknown) => void): InternalStream;
  on(event: "end", listener: () => void): InternalStream;
  pause(): InternalStream;
  resume(): InternalStream;
};

function internalStreamOf(entry: JSZip.JSZipObject): InternalStream {
  return (
    entry as unknown as { internalStream(type: "uint8array"): InternalStream }
  ).internalStream("uint8array");
}

/** Reads one part, counting the bytes as they decompress; over the cap, the part is left unread. */
async function readPart(zip: JSZip, name: string, maxBytes: number): Promise<string> {
  const entry = zip.file(name);
  if (!entry) {
    throw new MissingPartError(`${name} is not in the file`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const stream = internalStreamOf(entry);
      let settled = false;
      stream.on("data", (chunk: Uint8Array) => {
        if (settled) {
          return;
        }
        total += chunk.length;
        if (total > maxBytes) {
          settled = true;
          stream.pause();
          reject(new Error("the document is too large to read when unpacked"));
          return;
        }
        chunks.push(chunk);
      });
      stream.on("error", (error: unknown) => {
        if (!settled) {
          settled = true;
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      stream.on("end", () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      // The helper's stream starts paused.
      stream.resume();
    });
  } catch (error) {
    if (error instanceof Error && /too large/.test(error.message)) {
      throw error;
    }
    throw new Error(`could not be read (${String(error)})`, { cause: error });
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

/** `&amp;` and friends, numeric ones included. */
function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g,
    (_, hex, dec, name) => {
      if (hex) {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      }
      if (dec) {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      }
      switch (name) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        default:
          return "'";
      }
    },
  );
}

const DOCX_TOKEN =
  /<w:tbl[\s>]|<\/w:tbl>|<w:tr[\s>]|<\/w:tr>|<w:tc[\s>]|<\/w:tc>|<w:p[\s>]|<\/w:p>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\/>/g;

/**
 * The body of a Word document: one paragraph a line; a table one row a line with a tab between
 * cells, and a cell's own paragraphs run together with a space. Text marked deleted and field
 * codes are left out. Nested tables read as text in their cell.
 */
function docxText(xml: string): string {
  const lines: string[] = [];
  let paragraph = "";
  let tableDepth = 0;
  let row: string[] = [];
  let cell: string[] = [];
  const endParagraph = () => {
    if (tableDepth === 0) {
      if (paragraph.trim()) {
        lines.push(paragraph);
      }
    } else if (paragraph.trim()) {
      cell.push(paragraph.trim());
    }
    paragraph = "";
  };
  for (const match of xml.matchAll(DOCX_TOKEN)) {
    const token = match[0];
    if (token.startsWith("<w:tbl")) {
      endParagraph();
      tableDepth += 1;
    } else if (token === "</w:tbl>") {
      endParagraph();
      tableDepth = Math.max(0, tableDepth - 1);
    } else if (token === "</w:p>") {
      endParagraph();
    } else if (/^<w:t(?:\s|>)/.test(token)) {
      paragraph += decodeXmlEntities(match[1] ?? "");
    } else if (token === "<w:tab/>") {
      paragraph += "\t";
    } else if (token === "<w:br/>" || token === "<w:cr/>") {
      paragraph += "\n";
    } else if (token.startsWith("<w:tr")) {
      row = [];
    } else if (token === "</w:tc>") {
      row.push(cell.join(" "));
      cell = [];
    } else if (token === "</w:tr>") {
      if (tableDepth === 1) {
        lines.push(row.join("\t"));
      }
      row = [];
    }
    // `<w:p`, `<w:tc`: starts; the buffers were reset where the previous one ended.
  }
  endParagraph();
  return lines.join("\n");
}

/** The value of one attribute of a tag, whatever its order among the others. */
function attributeOf(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}="([^"]*)"`))?.[1];
}

/** Where a relationship's target sits in the container: `worksheets/sheet1.xml`, `/xl/…`, `../…`. */
function resolvePart(target: string): string {
  const relative = target.replace(/^(\.\.\/)+/, "");
  if (relative.startsWith("xl/")) {
    return relative;
  }
  return relative.startsWith("/") ? relative.slice(1) : `xl/${relative}`;
}

/** `A` → 0, `B` → 1, … `AA` → 26; undefined when the cell has no reference. */
function columnIndex(reference: string): number | undefined {
  const letters = reference.match(/^[A-Z]+/)?.[0];
  if (!letters) {
    return undefined;
  }
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

/**
 * The workbook: each sheet with text under a `## Sheet: <name>` line, a row a line, a tab
 * between cells, and a run of empty rows as one empty line. Sheets come in the workbook's
 * order, which the rels decide; shared, inline and formula-result strings all read as text,
 * numbers as they are stored, booleans as TRUE/FALSE.
 */
async function xlsxText(read: (part: string) => Promise<string>): Promise<string> {
  let workbookXml: string;
  try {
    workbookXml = await read("xl/workbook.xml");
  } catch (error) {
    return missing("Excel workbook")(error);
  }
  const relsXml = await read("xl/_rels/workbook.xml.rels").catch(() => "");
  const targets = new Map<string, string>();
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attributeOf(match[0], "Id");
    const target = attributeOf(match[0], "Target");
    if (id && target) {
      targets.set(id, resolvePart(target));
    }
  }

  const shared = await read("xl/sharedStrings.xml")
    .then((xml) =>
      [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((item) =>
        [...(item[1] ?? "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
          .map((run) => decodeXmlEntities(run[1] ?? ""))
          .join(""),
      ),
    )
    .catch(() => [] as string[]);

  const sheets: string[] = [];
  for (const match of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeXmlEntities(attributeOf(match[0], "name") ?? "");
    const part = targets.get(attributeOf(match[0], "r:id") ?? "") ?? "";
    const sheetXml = part ? await read(part).catch(() => "") : "";
    if (!sheetXml) {
      continue;
    }
    const rows = sheetRows(sheetXml, shared);
    if (rows.length === 0) {
      continue;
    }
    sheets.push([`## Sheet: ${name}`, ...rows].join("\n"));
  }
  if (sheets.length === 0) {
    throw new Error("not an Excel workbook: no sheet in it could be read");
  }
  return sheets.join("\n\n");
}

function sheetRows(sheetXml: string, shared: string[]): string[] {
  const rows: string[] = [];
  let lastEmpty = false;
  let lastRowNumber = 0;
  const noteGap = () => {
    // A run of empty rows, or a jump in the row numbers, is one empty line.
    if (!lastEmpty && rows.length > 0) {
      rows.push("");
    }
    lastEmpty = true;
  };
  for (const row of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowNumber = Number(attributeOf(row[1] ?? "", "r"));
    if (Number.isFinite(rowNumber) && rowNumber > lastRowNumber + 1) {
      noteGap();
    }
    lastRowNumber = Number.isFinite(rowNumber) ? rowNumber : lastRowNumber + 1;
    const cells: string[] = [];
    let width = 0;
    for (const cell of (row[2] ?? "").matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attributes = cell[1] ?? "";
      const position = columnIndex(attributeOf(attributes, "r") ?? "") ?? cells.length;
      const type = attributeOf(attributes, "t") ?? "";
      const body = cell[2] ?? "";
      const value = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
      let text: string;
      if (type === "s") {
        text = shared[Number(value)] ?? "";
      } else if (type === "inlineStr") {
        text = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
          .map((run) => decodeXmlEntities(run[1] ?? ""))
          .join("");
      } else if (type === "b") {
        text = value === "1" ? "TRUE" : "FALSE";
      } else {
        text = decodeXmlEntities(value ?? "");
      }
      cells[position] = text;
      width = Math.max(width, position + 1);
    }
    let line = "";
    for (let index = 0; index < width; index += 1) {
      line += `${index === 0 ? "" : "\t"}${cells[index] ?? ""}`;
    }
    if (line.trim() === "") {
      noteGap();
    } else {
      rows.push(line);
      lastEmpty = false;
    }
  }
  while (rows.length > 0 && rows[rows.length - 1] === "") {
    rows.pop();
  }
  return rows;
}
