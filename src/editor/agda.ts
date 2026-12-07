// Agda, highlighted in the text view (see tests/agda.test.ts): CodeMirror has no Agda of its own.
// - `.agda`: its keywords, sorts (`Set`, `Set₁`, `Prop`), what's defined (a name at the start of
//   a line, before its type), comments (nested ones too), pragmas, holes, strings and numbers.
//   Agda's names can have almost any character (`+-comm`, `x'`, `_≡_`), so a name runs until a
//   space or a bracket, and `--` starts a comment only at the start of one.
// - literate Agda in LaTeX (`.lagda`, `.lagda.tex`): only what's in `\begin{code}` blocks.
// - literate Agda in Markdown (`.lagda.md`): its code blocks, marked as Agda or not marked.
// (Agda's own editors colour names by what they are, asking Agda itself: not done here.)

import { LanguageDescription, LanguageSupport, StreamLanguage, type StreamParser, type StringStream } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

type State = {
  /** How deep in `{- -}` comments (0 when not in one). */
  comment: number;
  /** In a pragma (`{-# … #-}`) or a hole (`{! … !}`) over several lines. */
  open: null | "pragma" | "hole";
  /** Literate LaTeX: whether in a `\begin{code}` block. */
  inCode: boolean;
};

const KEYWORDS = new Set(
  (
    "abstract coinductive constructor data do eta-equality field forall hiding import in inductive " +
    "infix infixl infixr instance interleaved let macro module mutual no-eta-equality opaque open " +
    "overlap pattern postulate primitive private public quote quoteTerm record renaming rewrite " +
    "syntax tactic to unfolding unquote unquoteDecl unquoteDef using variable where with ∀ λ \\"
  ).split(" "),
);
const OPERATORS = new Set([":", "=", "→", "->", "|", "←", "<-"]);
const SORT = /^(Set|Prop|SSet)([₀-₉]+|\d+|ω)?$/;
const NUMBER = /^(0x[0-9a-fA-F]+|0b[01]+|\d+(\.\d+)?([eE][+-]?\d+)?)$/;
/** A name: anything up to a space, a bracket, `;`, `"` or `@`. */
const NAME = /^[^\s(){};"@]+/;

/** Reads on in a `{- -}` comment, nested ones counted. */
function inComment(stream: StringStream, state: State) {
  while (!stream.eol()) {
    if (stream.match("{-")) state.comment++;
    else if (stream.match("-}")) {
      if (--state.comment === 0) break;
    } else stream.next();
  }
  return "comment";
}

/** Reads on to the end of a pragma or hole: on this line, or it stays open. */
function upTo(stream: StringStream, state: State, kind: "pragma" | "hole") {
  const end = kind === "pragma" ? "#-}" : "!}";
  const at = stream.string.indexOf(end, stream.pos);
  if (at < 0) {
    stream.skipToEnd();
    state.open = kind;
  } else {
    stream.pos = at + end.length;
    state.open = null;
  }
  return kind === "pragma" ? "meta" : "atom";
}

function agdaToken(stream: StringStream, state: State): string | null {
  if (state.comment > 0) return inComment(stream, state);
  if (state.open) return upTo(stream, state, state.open);
  if (stream.eatSpace()) return null;

  if (stream.match("{-#")) return upTo(stream, state, "pragma");
  if (stream.match("{-")) {
    state.comment = 1;
    return inComment(stream, state);
  }
  if (stream.match("{!")) return upTo(stream, state, "hole");
  if (stream.match("--")) {
    stream.skipToEnd();
    return "comment";
  }
  if (stream.match(/^"(\\.|[^"\\])*"?/)) return "string";
  if (stream.match(/^'(\\[^']+|[^'\\])'/)) return "string";
  if (stream.match(/^[(){}]/)) return "paren";
  if (stream.match(/^[;@]/)) return "punctuation";

  const name = stream.match(NAME) as RegExpMatchArray | null;
  if (!name) {
    stream.next();
    return null;
  }
  const word = name[0];
  if (KEYWORDS.has(word)) return "keyword";
  if (OPERATORS.has(word)) return "operator";
  if (SORT.test(word)) return "type";
  if (NUMBER.test(word)) return "number";
  if (word === "?") return "atom";
  // What's defined: the first name on its line, followed by its type.
  const first = /^\s*$/.test(stream.string.slice(0, stream.start));
  if (first && stream.match(/^\s*:(?=\s|$)/, false)) return "def";
  return null;
}

const agda: StreamParser<State> = {
  name: "agda",
  startState: () => ({ comment: 0, open: null, inCode: true }),
  copyState: (state) => ({ ...state }),
  token: agdaToken,
  languageData: { commentTokens: { line: "--", block: { open: "{-", close: "-}" } } },
};

/** Literate Agda in LaTeX: Agda in its `\begin{code}` blocks, the writing around them left as it is. */
const literateAgda: StreamParser<State> = {
  ...agda,
  name: "literate-agda",
  startState: () => ({ comment: 0, open: null, inCode: false }),
  token(stream, state) {
    if (!state.inCode) {
      if (stream.sol() && stream.match(/^\\begin\{code\}/)) {
        state.inCode = true;
        stream.skipToEnd();
        return "meta";
      }
      stream.skipToEnd();
      return null;
    }
    if (stream.sol() && stream.match(/^\\end\{code\}/)) {
      state.inCode = false;
      return "meta";
    }
    return agdaToken(stream, state);
  },
};

export const agdaLanguage = StreamLanguage.define(agda);

export const agdaLanguages: LanguageDescription[] = [
  LanguageDescription.of({ name: "Agda", extensions: ["agda"], support: new LanguageSupport(agdaLanguage) }),
  LanguageDescription.of({
    name: "Literate Agda",
    filename: /\.lagda(\.tex)?$/i,
    support: new LanguageSupport(StreamLanguage.define(literateAgda)),
  }),
  LanguageDescription.of({
    name: "Literate Agda (Markdown)",
    filename: /\.lagda\.md$/i,
    async load() {
      const { markdown } = await import("@codemirror/lang-markdown");
      return markdown({
        defaultCodeLanguage: agdaLanguage,
        codeLanguages: (info) => (/^agda$/i.test(info) ? agdaLanguage : LanguageDescription.matchLanguageName(languages, info, true)),
      });
    },
  }),
];
