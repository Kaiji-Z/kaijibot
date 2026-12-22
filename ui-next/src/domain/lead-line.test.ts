import { describe, expect, it } from "vitest";
import { leadLineOf, spokenLines } from "./lead-line.ts";

// What a reply says first: fences and blank lines open nothing (a card and an event row used
// to read 「```」 where the reply's first sentence was — seen live 2026-12-22).

describe("the lines a reply opens with", () => {
  it("fences and blank lines are left out, the rest keeps its order", () => {
    expect(spokenLines("```python\nimport os\n\nprint(1)\n```\n\n结果如下")).toEqual([
      "import os",
      "print(1)",
      "结果如下",
    ]);
    expect(spokenLines("~~~\nonly a fence\n~~~")).toEqual(["only a fence"]);
    expect(spokenLines(" \n \n")).toEqual([]);
  });

  it("the lead line is the first of them; a reply that is only a fence keeps its raw first line", () => {
    expect(leadLineOf('```\n{"a":1}\n```\n\n好的，完成了')).toBe('{"a":1}');
    expect(leadLineOf("  先说结论  ")).toBe("先说结论");
    expect(leadLineOf("```\n```")).toBe("```");
    expect(leadLineOf("```python\nimport os\n```")).toBe("import os");
    expect(leadLineOf("")).toBe("");
  });
});
