// Agda files highlighted in the text view (src/editor/agda.ts): `.agda`, and literate Agda, whose
// code is in `\begin{code}` blocks (`.lagda`, `.lagda.tex`) or in code blocks (`.lagda.md`).
// What each piece of a file is highlighted as is told by its classes (`tok-keyword`, …).

import { LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { describe, expect, it } from "vitest";
import { agdaLanguages } from "../src/editor/agda";

const allLanguages = [...agdaLanguages, ...languages];

/** The file's pieces and what each is highlighted as (pieces with no highlight left out). */
async function highlighted(name: string, text: string) {
  const support: LanguageSupport = await LanguageDescription.matchFilename(allLanguages, name)!.load();
  const tree = support.language.parser.parse(text);
  const pieces: [string, string][] = [];
  highlightCode(text, tree, classHighlighter, (piece, classes) => classes && pieces.push([piece, classes]), () => {});
  return pieces;
}
const as = async (name: string, text: string, kind: string) =>
  (await highlighted(name, text)).filter(([, classes]) => classes.split(" ").includes(kind)).map(([piece]) => piece);

const NAT = `module Nat where

data ℕ : Set where
  zero : ℕ
  suc  : ℕ → ℕ

_+_ : ℕ → ℕ → ℕ
zero  + n = n
suc m + n = suc (m + n)
`;

describe("An Agda file", () => {
  it("is found by its extension, and literate Agda by its own", () => {
    expect(LanguageDescription.matchFilename(allLanguages, "Nat.agda")?.name).toBe("Agda");
    expect(LanguageDescription.matchFilename(allLanguages, "Nat.lagda")?.name).toBe("Literate Agda");
    expect(LanguageDescription.matchFilename(allLanguages, "Nat.lagda.tex")?.name).toBe("Literate Agda");
    expect(LanguageDescription.matchFilename(allLanguages, "Nat.lagda.md")?.name).toBe("Literate Agda (Markdown)");
    expect(LanguageDescription.matchFilename(allLanguages, "notes.md")?.name).toBe("Markdown");
  });

  it("has its keywords, its sorts, and what's defined (a name before its type) highlighted", async () => {
    expect(await as("Nat.agda", NAT, "tok-keyword")).toEqual(["module", "where", "data", "where"]);
    expect(await as("Nat.agda", NAT, "tok-typeName")).toEqual(["Set"]);
    expect(await as("Nat.agda", NAT, "tok-definition")).toEqual(["zero", "suc", "_+_"]);
    expect(await as("Nat.agda", NAT, "tok-operator")).toEqual([":", ":", ":", "→", ":", "→", "→", "=", "="]);
  });

  it("names can have any characters but spaces and brackets, dashes and primes too", async () => {
    const text = "+-comm : ∀ m n → m + n ≡ n + m\nx' = x\n";

    expect(await as("A.agda", text, "tok-comment")).toEqual([]);
    expect(await as("A.agda", text, "tok-definition")).toEqual(["+-comm"]);
    expect(await as("A.agda", text, "tok-keyword")).toEqual(["∀"]);
    expect(await as("A.agda", text, "tok-string")).toEqual([]);
  });

  it("has its comments, nested ones too, and its pragmas", async () => {
    const text = "{-# OPTIONS --safe #-}\n-- a line\nx = 1 -- after\n{- a {- nested -} block\n  over lines -}\ny = 2\n";

    expect(await as("A.agda", text, "tok-meta")).toEqual(["{-# OPTIONS --safe #-}"]);
    expect((await as("A.agda", text, "tok-comment")).join("")).toBe("-- a line-- after{- a {- nested -} block  over lines -}");
    expect(await as("A.agda", text, "tok-number")).toEqual(["1", "2"]);
  });

  it("has its holes, strings, characters and numbers", async () => {
    const text = 'f = {! goal !}\ng = ?\ns = "a \\"quoted\\" word"\nc = \'x\'\nn = 0x1F + 3.5\n';

    expect(await as("A.agda", text, "tok-atom")).toEqual(["{! goal !}", "?"]);
    expect(await as("A.agda", text, "tok-string")).toEqual(['"a \\"quoted\\" word"', "'x'"]);
    expect(await as("A.agda", text, "tok-number")).toEqual(["0x1F", "3.5"]);
  });
});

describe("A literate Agda file", () => {
  it("in LaTeX: only its code is Agda, the writing around it isn't highlighted as code", async () => {
    const text = "We define the naturals: data where module.\n\\begin{code}\ndata ℕ : Set where\n\\end{code}\nThe end where.\n";

    expect(await as("Nat.lagda", text, "tok-keyword")).toEqual(["data", "where"]);
    expect(await as("Nat.lagda", text, "tok-meta")).toEqual(["\\begin{code}", "\\end{code}"]);
  });

  it("in Markdown: its code blocks are Agda, marked as Agda or not marked (others are their own language)", async () => {
    const text = "# Naturals\n\nThe data where.\n\n```agda\ndata ℕ : Set where\n```\n\n```\nmodule M where\n```\n\n```python\ndata = 1\n```\n";

    expect((await as("Nat.lagda.md", text, "tok-heading")).join("")).toBe("# Naturals");
    expect(await as("Nat.lagda.md", text, "tok-typeName")).toEqual(["Set"]);
    expect(await as("Nat.lagda.md", text, "tok-keyword")).toEqual(["data", "where", "module", "where"]);
  });
});
