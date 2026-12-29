import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  DOCX_MIME,
  XLSX_MIME,
  extractOfficeText,
  isOfficeMime,
  type OfficeExtractOptions,
} from "./office-extract.js";

// Word and Excel documents as text (operator decision 2026-12-29: docx and xlsx join the
// documents a chat attachment may be). Both are zip containers of XML, which `jszip` — already
// a runtime dependency — opens; the text is read from the XML with nothing else. The fixtures
// below are built the way the formats are laid out; a real file from macOS's own writer is
// checked in the integration test.

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
</Types>`;

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES);
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const DOCX = zipOf({
  "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>季度计划</w:t></w:r></w:p>
<w:p><w:r><w:t>A &amp; B</w:t><w:tab/><w:t>after tab</w:t></w:r><w:r><w:delText>gone</w:delText></w:r><w:r><w:br/><w:t>next line</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>项</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>值</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Footnote"/></w:pPr><w:r><w:t>脚注</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:t>完。</w:t></w:r></w:p>
</w:body></w:document>`,
});

const XLSX = zipOf({
  "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="汇总" sheetId="2" r:id="rId2"/><sheet name="Sheet2" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3"><si><t>名称</t></si><si><r><t>富</t></r><r><rPr><b/></rPr><t>文本</t></r></si><si><t xml:space="preserve"> 前后空格 </t></si></sst>`,
  // The second sheet in the workbook's order is the first file: order follows the rels.
  "xl/worksheets/sheet2.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42</v></c><c r="D1" t="inlineStr"><is><t>内联</t></is></c></row><row r="3"><c r="B3" t="s"><v>1</v></c><c r="C3" t="str"><f>A1&amp;C1</f><v>名称42</v></c><c r="D3" t="b"><v>1</v></c></row><row r="9"><c r="A9" t="s"><v>0</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>`,
});

describe("office-extract: a Word document", () => {
  it("reads paragraphs in order, with tabs and line breaks, and entities decoded", async () => {
    const { text } = await extractOfficeText(await DOCX, DOCX_MIME);
    const lines = text.split("\n");
    expect(lines[0]).toBe("季度计划");
    expect(lines[1]).toBe("A & B\tafter tab");
    expect(lines[2]).toBe("next line");
  });

  it("lays a table out one row a line, a cell a column", async () => {
    const { text } = await extractOfficeText(await DOCX, DOCX_MIME);
    const lines = text.split("\n");
    expect(lines[3]).toBe("项\t值");
    // A cell with two paragraphs reads as one cell.
    expect(lines[4]).toBe("收入 脚注\t12");
    expect(lines[5]).toBe("完。");
  });

  it("leaves out deleted text and field codes", async () => {
    const { text } = await extractOfficeText(await DOCX, DOCX_MIME);
    expect(text).not.toContain("gone");
    expect(text).not.toContain("PAGE");
  });

  it("refuses a zip that is not a Word document, by name of what is missing", async () => {
    const notWord = await zipOf({ "xl/workbook.xml": "<workbook/>" });
    await expect(extractOfficeText(notWord, DOCX_MIME)).rejects.toThrow(/Word document/);
  });
});

describe("office-extract: an Excel workbook", () => {
  // Rows 4-8 are empty (a gap of five rows), which reads as one empty line.
  it("reads every sheet in the workbook's order, each under its name", async () => {
    const { text } = await extractOfficeText(await XLSX, XLSX_MIME);
    // Sheets are separated by a blank line; the gap inside the first sheet is one too, so the
    // header is what splits them.
    const [first, second] = text.split("\n\n## Sheet: ");
    expect(first).toBe(
      ["## Sheet: 汇总", "名称\t\t42\t内联", "", "\t富文本\t名称42\tTRUE", "", "名称"].join("\n"),
    );
    expect(second).toBe(["Sheet2", " 前后空格 "].join("\n"));
  });

  it("refuses a zip that is not an Excel workbook, by name of what is missing", async () => {
    const notExcel = await zipOf({ "word/document.xml": "<w:document/>" });
    await expect(extractOfficeText(notExcel, XLSX_MIME)).rejects.toThrow(/Excel workbook/);
  });
});

describe("office-extract: limits", () => {
  it("refuses to decompress more than it is told to", async () => {
    const options: OfficeExtractOptions = { maxUncompressedBytes: 1_000 };
    const big = await zipOf({
      "word/document.xml": `${"<w:p><w:r><w:t>x</w:t></w:r></w:p>".repeat(400)}`,
    });
    await expect(extractOfficeText(big, DOCX_MIME, options)).rejects.toThrow(/too large/i);
  });

  it("says a file it cannot open is not readable, whatever the zip reader says", async () => {
    await expect(extractOfficeText(Buffer.from("not a zip"), DOCX_MIME)).rejects.toThrow(
      /could not be read/i,
    );
  });

  it("knows the two mime types, and nothing else", () => {
    expect(isOfficeMime(DOCX_MIME)).toBe(true);
    expect(isOfficeMime(XLSX_MIME)).toBe(true);
    expect(isOfficeMime("application/pdf")).toBe(false);
  });
});
