import { describe, expect, it } from "vitest";
import { leadLineOf, plainMarks, spokenLines } from "./lead-line.ts";

// What a reply says first: fences and blank lines open nothing (a card and an event row used
// to read 「```」 where the reply's first sentence was — seen live 2026-12-22). And what a
// preview says is the words, not the marks (a bot's row read 「**结论：9.9 更大。**」).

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

describe("plainMarks", () => {
  it("takes off bold, strike-through and code marks, a heading's and a quote's opening", () => {
    expect(plainMarks("**结论：9.9 更大。**")).toBe("结论：9.9 更大。");
    expect(plainMarks("__重点__ 和 ~~旧的~~")).toBe("重点 和 旧的");
    expect(plainMarks("改了 `src/app.ts`")).toBe("改了 src/app.ts");
    expect(plainMarks("## 标题")).toBe("标题");
    expect(plainMarks("> 引用")).toBe("引用");
  });

  it("a link keeps its words, an image its alt text", () => {
    expect(plainMarks("见 [文档](https://example.com/a)")).toBe("见 文档");
    expect(plainMarks("![示意图](a.png) 说明")).toBe("示意图 说明");
  });

  it("single marks are words' own and stay: globs, multiplication, snake_case", () => {
    expect(plainMarks("src/**/*.ts")).toBe("src/**/*.ts");
    expect(plainMarks("跑了 rm -rf src/**/*.tmp 和 ui/**/*.bak")).toBe(
      "跑了 rm -rf src/**/*.tmp 和 ui/**/*.bak",
    );
    expect(plainMarks("a * b")).toBe("a * b");
    expect(plainMarks("run_task")).toBe("run_task");
  });

  it("paired marks come off the way markdown reads them: whole words, not a gap", () => {
    expect(plainMarks("先说 **重点**，再说别的。")).toBe("先说 重点，再说别的。");
    expect(plainMarks("2 ** 3 ** 4")).toBe("2 ** 3 ** 4");
  });

  it("bold glued to Chinese words comes off too: the opening mark need not follow a space", () => {
    // Chinese writes no spaces, so 「看一下**配置文件**」 never met the boundary the rule
    // asked for and a step line showed the asterisks (found 2026-12-26).
    expect(plainMarks("我先看一下**配置文件**，再告诉你结论。")).toBe(
      "我先看一下配置文件，再告诉你结论。",
    );
    expect(plainMarks("我先看一下**配置文件**再告诉你结论。")).toBe(
      "我先看一下配置文件再告诉你结论。",
    );
    expect(plainMarks("路径是 src/**/file.ts")).toBe("路径是 src/**/file.ts");
  });
});
