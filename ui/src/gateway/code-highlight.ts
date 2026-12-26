// The colours of code (2026-12-27). A small tokenizer for the languages a bot's replies are
// written in — no library (the repo installs none on its own). It only says which spans of the
// code's own text are what: a keyword, a string, a number, a comment. The caller wraps them and
// so a copy of the block copies the code, and a colour never changes a word.
//
// The scan is one pass and every rule ends where the text ends: a reply is typeset again on
// every frame of its stream, so nothing here may backtrack (markdown.test.ts feeds it the
// patterns a backtracking regex would chew on for minutes).

export interface CodeMark {
  start: number;
  end: number;
  cls: string;
}

type Spec = {
  // `//` to the end of the line is a comment — after a space or an opening bracket, never in a URL.
  slash?: boolean;
  // `--` to the end of the line is a comment (SQL).
  dash?: boolean;
  // A comment between an opening `/*` and its end, to the text's end while none has come.
  block?: boolean;
  // `#` to the end of the line is a comment: after a space, and followed by one (so `#fff` is a colour).
  hash?: boolean;
  // The quotes that open a string. A backtick's string may run over lines; the others end with the line.
  quotes?: string;
  // Python's triple quotes.
  triple?: boolean;
  // `$NAME`, `${NAME}` and `$1` are variables.
  variables?: boolean;
  // `name:` at the start of a line is a key (YAML).
  keys?: boolean;
  // `<tag` is a tag and an HTML comment is one too.
  tags?: boolean;
  // A string's value followed by a colon is a key (JSON).
  jsonKeys?: boolean;
  keywords?: string;
  builtins?: string;
  // The keywords match whatever their case (SQL, PowerShell).
  anyCase?: boolean;
  // `name!(` is a macro (Rust).
  macros?: boolean;
};

const words = (text: string | undefined) => new Set((text ?? "").split(/\s+/).filter(Boolean));

const SPECS: Record<string, Spec> = {
  plain: { slash: true, hash: true, quotes: "\"'`" },
  json: { quotes: '"', jsonKeys: true, builtins: "true false null" },
  jsonc: { slash: true, block: true, quotes: '"', jsonKeys: true, builtins: "true false null" },
  json5: {
    slash: true,
    block: true,
    hash: true,
    quotes: "\"'",
    jsonKeys: true,
    builtins: "true false null",
  },
  web: {
    slash: true,
    block: true,
    quotes: "\"'`",
    keywords:
      "async await break case catch class const continue debugger default delete do else export extends finally for from function get if implements import in instanceof interface let new of return set static super switch this throw try typeof undefined var void while with yield as enum declare namespace keyof infer is satisfies readonly public private protected abstract override type",
    builtins:
      "true false null NaN Infinity string number boolean object any never void symbol bigint Array Object Math JSON Promise Date RegExp Error Map Set WeakMap WeakSet Symbol console window document globalThis process require module exports parseInt parseFloat isNaN setTimeout fetch Response Request URL URLSearchParams Buffer",
  },
  python: {
    hash: true,
    quotes: "\"'",
    triple: true,
    keywords:
      "and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield",
    builtins:
      "None True False self cls print len range str int float bool list dict set tuple open isinstance super enumerate zip map filter object type Exception ValueError KeyError RuntimeError ImportError",
  },
  shell: {
    hash: true,
    quotes: "\"'",
    variables: true,
    keywords: "if then else elif fi for while until do done case esac function in select time",
    builtins:
      "cd echo export exit return set unset source alias local read shift trap wait eval exec test true false printf",
  },
  powershell: {
    hash: true,
    quotes: "\"'",
    variables: true,
    anyCase: true,
    keywords:
      "begin process end function param if elseif else switch foreach for while do until return break continue try catch finally throw trap in class enum using filter parallel sequence",
    builtins:
      "Write-Host Write-Output Get-ChildItem Set-Location Get-Content Set-Content Select-Object ForEach-Object Where-Object New-Item Remove-Item Copy-Item Move-Item Test-Path Join-Path Import-Module Start-Process Get-Process Stop-Process Get-Command Get-Help Out-Null Out-File Read-Host",
  },
  go: {
    slash: true,
    block: true,
    quotes: "\"'`",
    keywords:
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    builtins:
      "nil true false append cap close complex copy delete imag len make new panic print println real recover error string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 byte rune bool any comparable",
  },
  rust: {
    slash: true,
    block: true,
    quotes: "\"'",
    keywords:
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where union",
    builtins: "Ok Err Some None String Vec Option Result Box Rc Arc HashMap",
    macros: true,
  },
  clike: {
    slash: true,
    block: true,
    quotes: "\"'",
    keywords:
      "auto break case catch class const constexpr continue default delete do else enum extern final finally for friend goto if inline namespace new noexcept override private public return sizeof static struct switch template this throw try typedef typename union virtual while using package import fun val var let when object interface data sealed companion init in out of null nil",
    builtins:
      "true false int long short char float double bool void byte unsigned signed String ArrayList HashMap List Optional Stream",
  },
  sql: {
    slash: true,
    dash: true,
    block: true,
    quotes: "'\"",
    anyCase: true,
    keywords:
      "select from where insert into values update set delete join left right inner outer full cross on as and or not is in like between union all distinct group by order having limit offset create table view index drop alter add primary key foreign references default constraint unique check if exists when then else end begin commit rollback with recursive over partition cast coalesce",
    builtins: "null true false count sum min max avg now current_timestamp",
  },
  yaml: { hash: true, quotes: "\"'", keys: true, builtins: "true false null yes no" },
  html: { quotes: "\"'", tags: true },
};

/** The alias a fence is labelled with, to the spec that reads it. */
const ALIASES: Record<string, keyof typeof SPECS> = {};
for (const [spec, names] of Object.entries({
  web: "js javascript jsx ts typescript tsx mjs cjs node deno bun vue svelte",
  python: "python py python3 ipynb",
  shell: "sh bash shell zsh fish console shellsession terminal",
  powershell: "powershell ps ps1 pwsh",
  go: "go golang",
  rust: "rust rs",
  clike: "c cpp c++ cc h hpp csharp cs c# java kotlin kt swift scala dart php objc matlab r",
  json: "json",
  jsonc: "jsonc",
  json5: "json5",
  sql: "sql mysql postgres postgresql sqlite plpgsql tsql",
  yaml: "yaml yml",
  html: "html xml svg xhtml",
})) {
  for (const name of names.split(" ")) {
    ALIASES[name] = spec as keyof typeof SPECS;
  }
}

function specOf(code: string, lang: string): Spec {
  const named = ALIASES[lang.toLowerCase()];
  if (named) {
    return SPECS[named];
  }
  // A fence with no name that holds a JSON document reads as one.
  const head = code.trimStart()[0];
  return head === "{" || head === "[" ? SPECS.json : SPECS.plain;
}

const KEYWORDS = new Map<Spec, Set<string>>();
const BUILTINS = new Map<Spec, Set<string>>();
function keywordsOf(spec: Spec): Set<string> {
  let set = KEYWORDS.get(spec);
  if (!set) {
    set = words(spec.keywords);
    KEYWORDS.set(spec, set);
  }
  return set;
}
function builtinsOf(spec: Spec): Set<string> {
  let set = BUILTINS.get(spec);
  if (!set) {
    set = words(spec.builtins);
    BUILTINS.set(spec, set);
  }
  return set;
}

const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
const isWordChar = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
const isLetter = (ch: string | undefined) => ch !== undefined && /[A-Za-z_]/.test(ch);
const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const NUMBER =
  /(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9]+)?)[a-zA-Z]*/y;

/** The end of the line `at` is on (the text's end when the line has no end yet). */
function lineEnd(code: string, at: number): number {
  const found = code.indexOf("\n", at);
  return found < 0 ? code.length : found;
}

/** Whether a line comment starts at `at`: nothing but a space or an opening bracket is before it. */
function afterBreak(code: string, at: number): boolean {
  const prev = code[at - 1];
  return prev === undefined || isSpace(prev) || ";,{([=&|".includes(prev);
}

/** `#` is a comment after a space and followed by one — or the shebang on the first line. */
function hashIsComment(code: string, at: number): boolean {
  if (at === 0 && code[1] === "!") {
    return true;
  }
  const prev = code[at - 1];
  const next = code[at + 1];
  return (
    (prev === undefined || isSpace(prev) || prev === ";" || prev === "&") &&
    (next === undefined || next === "\n" || isSpace(next))
  );
}

/**
 * Where the string opened at `at` ends: after its closing quote, at the text's end when the
 * quote has not come yet, and nowhere (-1) when the line ended first — an apostrophe in prose
 * is no string.
 */
function stringEnd(code: string, at: number, quote: string, overLines: boolean): number {
  for (let index = at + 1; index < code.length; index += 1) {
    const ch = code[index];
    if (ch === "\\") {
      index += 1;
    } else if (ch === quote) {
      return index + 1;
    } else if (ch === "\n" && !overLines) {
      return -1;
    }
  }
  return code.length;
}

/** A run of `quote`s at least three long ends the triple quote; the text's end when none has come. */
function tripleEnd(code: string, at: number, quote: string): number {
  const fence = quote.repeat(3);
  for (let index = at + 3; index <= code.length - 3; index += 1) {
    if (code.startsWith(fence, index) && code[index - 1] !== "\\") {
      return index + 3;
    }
  }
  return code.length;
}

/** Whether nothing but spaces stand between `at` and a colon (a JSON string that is a key). */
function beforeColon(code: string, at: number): boolean {
  let index = at;
  while (index < code.length && (code[index] === " " || code[index] === "\t")) {
    index += 1;
  }
  return code[index] === ":";
}

/** A YAML key: the line's first words, up to the colon a value follows. Where the key ends, or -1. */
function keyEnd(code: string, at: number): number {
  let index = at;
  while (index < code.length && (code[index] === " " || code[index] === "\t")) {
    index += 1;
  }
  if (code.startsWith("- ", index)) {
    index += 2;
  }
  const start = index;
  while (index < code.length && !":\n".includes(code[index] ?? ":")) {
    index += 1;
  }
  if (
    index > start &&
    code[index] === ":" &&
    (isSpace(code[index + 1]) || code[index + 1] === undefined)
  ) {
    return index;
  }
  return -1;
}

/** The marks of one block of code: what each coloured span is and where it lies. */
export function highlightCode(code: string, lang = ""): CodeMark[] {
  const spec = specOf(code, lang);
  const keywords = spec.keywords ? keywordsOf(spec) : undefined;
  const builtins = spec.builtins ? builtinsOf(spec) : undefined;
  const marks: CodeMark[] = [];
  const mark = (cls: string, start: number, end: number) => marks.push({ start, end, cls });

  let index = 0;
  while (index < code.length) {
    const ch = code[index] as string;
    const next = code[index + 1];

    if (spec.block && ch === "/" && next === "*") {
      const found = code.indexOf("*/", index + 2);
      const end = found < 0 ? code.length : found + 2;
      mark("tok-c", index, end);
      index = end;
    } else if (
      (spec.slash && ch === "/" && next === "/") ||
      (spec.dash && ch === "-" && next === "-")
    ) {
      if (afterBreak(code, index)) {
        const end = lineEnd(code, index);
        mark("tok-c", index, end);
        index = end;
      } else {
        index += 2;
      }
    } else if (spec.hash && ch === "#" && hashIsComment(code, index)) {
      const end = lineEnd(code, index);
      mark("tok-c", index, end);
      index = end;
    } else if (spec.triple && (ch === '"' || ch === "'") && code.startsWith(ch.repeat(3), index)) {
      const end = tripleEnd(code, index, ch);
      mark("tok-s", index, end);
      index = end;
    } else if (spec.quotes?.includes(ch)) {
      const end = stringEnd(code, index, ch, ch === "`");
      // An apostrophe inside a word — "it's", a shell `$1'` — opens nothing.
      if (end > index && !(ch === "'" && isWordChar(code[index - 1]))) {
        mark(spec.jsonKeys && beforeColon(code, end) ? "tok-key" : "tok-s", index, end);
        index = end;
      } else {
        index += 1;
      }
    } else if (spec.variables && ch === "$") {
      let end = index + 1;
      if (next === "{") {
        while (end < code.length && !"}\n".includes(code[end] ?? "}")) {
          end += 1;
        }
        if (code[end] === "}") {
          end += 1;
        }
      } else if (isLetter(next)) {
        while (end < code.length && isWordChar(code[end])) {
          end += 1;
        }
      } else if (next !== undefined && "?@#0123456789!*$-".includes(next)) {
        end += 1;
      }
      if (end > index + 1) {
        mark("tok-var", index, end);
        index = end;
      } else {
        index += 1;
      }
    } else if (spec.tags && ch === "<") {
      if (code.startsWith("<!--", index)) {
        const found = code.indexOf("-->", index + 4);
        const end = found < 0 ? code.length : found + 3;
        mark("tok-c", index, end);
        index = end;
      } else if (
        isLetter(next) ||
        (next === "/" && isLetter(code[index + 2])) ||
        next === "!" ||
        next === "?"
      ) {
        let end = index + 1;
        while (end < code.length && /[A-Za-z0-9_:-]/.test(code[end] ?? "")) {
          end += 1;
        }
        mark("tok-k", index, end);
        index = end;
      } else {
        index += 1;
      }
    } else if (spec.keys && (index === 0 || code[index - 1] === "\n")) {
      const end = keyEnd(code, index);
      if (end > index) {
        mark("tok-key", index, end);
        index = end;
      } else {
        index += 1;
      }
    } else if (isDigit(ch) && !isWordChar(code[index - 1])) {
      NUMBER.lastIndex = index;
      const found = NUMBER.exec(code);
      const end = index + (found?.[0].length ?? 1);
      mark("tok-n", index, end);
      index = end;
    } else if (isLetter(ch)) {
      IDENT.lastIndex = index;
      const end = index + (IDENT.exec(code)?.[0].length ?? 1);
      const word = code.slice(index, end);
      const named = spec.anyCase ? word.toLowerCase() : word;
      if (keywords?.has(named)) {
        mark("tok-k", index, end);
      } else if (builtins?.has(named)) {
        mark("tok-b", index, end);
      } else if (spec.macros && code[end] === "!") {
        mark("tok-b", index, end + 1);
        index = end + 1;
        continue;
      } else if (keywords && code[end] === "(") {
        mark("tok-f", index, end);
      }
      index = end;
    } else {
      index += 1;
    }
  }
  return marks;
}
