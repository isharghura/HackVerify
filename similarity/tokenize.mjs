// Turns source code into a token stream that survives cosmetic edits: comments and whitespace are dropped,
// names become "I", numbers "N" and strings "S". Keywords and punctuation stay, so the shape of the code is kept.
// One scanner for every language, with each family's comment syntax; exact parsing isn't needed for fingerprints.

const KEYWORDS = new Set(
  (
    // JavaScript / TypeScript
    "if else for while do switch case default break continue return function class extends new this super " +
    "try catch finally throw typeof instanceof in of var let const async await yield import export from as " +
    "null undefined true false void delete static get set interface type enum implements private public protected readonly " +
    // Python
    "def elif lambda pass with global nonlocal assert del not and or is none self raise except " +
    // C / C++ / Java / C# / Go / Rust / Swift / Kotlin / Dart
    "int long short char float double bool boolean byte unsigned signed struct union typedef sizeof namespace using " +
    "template typename virtual override final abstract package func go defer chan select map range fn mut impl trait pub " +
    "match loop where mod crate use val fun object when guard let var init deinit extension protocol " +
    // Ruby / PHP / Lua / SQL
    "begin end module elsif unless until then local nil echo foreach endif " +
    "select insert update delete create table where join on group by order having limit values into"
  ).split(" "),
);

// Comment syntax per file extension.
const FAMILIES = {
  c: { line: ["//"], block: [["/*", "*/"]] },
  hash: { line: ["#"], block: [] },
  python: { line: ["#"], block: [] },
  dash: { line: ["--"], block: [["/*", "*/"], ["--[[", "]]"]] },
  markup: { line: ["//"], block: [["<!--", "-->"], ["/*", "*/"]] },
  css: { line: [], block: [["/*", "*/"]] },
  semi: { line: [";"], block: [] },
  percent: { line: ["%"], block: [] },
};
const FAMILY_BY_EXT = {
  py: "python",
  rb: "hash", sh: "hash", bash: "hash", r: "hash", jl: "hash", ex: "hash", exs: "hash", nim: "hash", ps1: "hash",
  lua: "dash", sql: "dash", hs: "dash", elm: "dash",
  html: "markup", htm: "markup", vue: "markup", svelte: "markup", astro: "markup",
  css: "css",
  clj: "semi",
  erl: "percent",
};

export function familyFor(path) {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return FAMILIES[FAMILY_BY_EXT[ext] ?? "c"];
}

const isIdentStart = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36 || c > 127;
const isIdent = (c) => isIdentStart(c) || (c >= 48 && c <= 57);
const isDigit = (c) => c >= 48 && c <= 57;
const isSpace = (c) => c === 32 || c === 9 || c === 13 || c === 10 || c === 12;

// Returns parallel arrays: tokens (strings) and the 1-based line each starts on.
export function tokenize(text, path) {
  const family = familyFor(path);
  const python = family === FAMILIES.python;
  const tokens = [];
  const lines = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  const startsWith = (s) => text.startsWith(s, i);
  // Moves past text[i..to), counting newlines.
  const skipTo = (to) => {
    for (; i < to && i < n; i++) if (text.charCodeAt(i) === 10) line++;
  };

  outer: while (i < n) {
    const c = text.charCodeAt(i);
    if (isSpace(c)) {
      if (c === 10) line++;
      i++;
      continue;
    }
    for (const [open, close] of family.block) {
      if (startsWith(open)) {
        const end = text.indexOf(close, i + open.length);
        skipTo(end < 0 ? n : end + close.length);
        continue outer;
      }
    }
    for (const marker of family.line) {
      if (startsWith(marker)) {
        const end = text.indexOf("\n", i);
        i = end < 0 ? n : end;
        continue outer;
      }
    }
    // Strings (Python triple quotes and docstrings too), all one token.
    if (c === 34 || c === 39 || c === 96) {
      const quote = text[i];
      const startLine = line;
      const triple = python && (startsWith('"""') || startsWith("'''"));
      if (triple) {
        const end = text.indexOf(quote.repeat(3), i + 3);
        skipTo(end < 0 ? n : end + 3);
      } else {
        i++;
        while (i < n) {
          const d = text.charCodeAt(i);
          if (d === 92) {
            i += 2;
            continue;
          }
          if (d === 10) {
            line++;
            // Only template literals span lines; elsewhere a newline ends a broken string.
            if (quote !== "`") {
              i++;
              break;
            }
          }
          i++;
          if (text[i - 1] === quote) break;
        }
      }
      tokens.push("S");
      lines.push(startLine);
      continue;
    }
    if (isDigit(c)) {
      while (i < n && (isIdent(text.charCodeAt(i)) || text[i] === ".")) i++;
      tokens.push("N");
      lines.push(line);
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdent(text.charCodeAt(i))) i++;
      const word = text.slice(start, i);
      tokens.push(KEYWORDS.has(word.toLowerCase()) ? word.toLowerCase() : "I");
      lines.push(line);
      continue;
    }
    tokens.push(text[i]);
    lines.push(line);
    i++;
  }
  return { tokens, lines };
}
