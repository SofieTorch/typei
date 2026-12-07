// The table builder's code: a table showing a data file's rows (a CSV file read by name), written
// from choices (which columns, named how and aligned how; which rows, in which order; a caption;
// the lines and shading), and read back from that code, so the builder can change it again. Code
// changed by hand into something it didn't write isn't read (it's left to the code).
// The code itself is checked against Typst in src-tauri/tests/data_files.rs.

import { describe, expect, it } from "vitest";
import { type BuiltTable, buildTable, defaultTable, readBuiltTable } from "../src/editor/tableBuilder";

const base: BuiltTable = defaultTable("talks", null);

const withChoices = (choices: Partial<BuiltTable>): BuiltTable => ({ ...base, ...choices });
const cols = (...names: string[]) => names.map((name) => ({ name, label: null, align: null }));

describe("Writing a table from choices", () => {
  it("not knowing the file's columns, shows its first 6 and first 10 rows, worked out by Typst", () => {
    expect(buildTable(base)).toBe(
      "#let shown = talks.first().keys().slice(0, calc.min(6, talks.first().len()))\n" +
        "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n" +
        "    ..talks.slice(0, calc.min(10, talks.len())).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n" +
        "  caption: [First #calc.min(10, talks.len()) of #talks.len() rows, #shown.len() of #talks.first().len() columns],\n)",
    );
  });

  it("knowing a small file, shows it all, as a plain table", () => {
    expect(buildTable(defaultTable("results", { header: ["Model", "Year"], rows: 2 }))).toBe(
      '#let shown = ("Model", "Year")\n' +
        "#table(\n  columns: shown.len(),\n  table.header(..shown),\n  ..results.map(row => shown.map(name => row.at(name))).flatten(),\n)",
    );
  });

  it("knowing a big file, shows its first 6 columns and 10 rows, with a caption saying so", () => {
    const built = defaultTable("talks", { header: "abcdefgh".split(""), rows: 4090 });

    expect(built.columns!.map((c) => c.name)).toEqual("abcdef".split(""));
    expect(buildTable(built)).toContain('#let shown = ("a", "b", "c", "d", "e", "f")\n');
    expect(buildTable(built)).toContain(
      "  caption: [First #calc.min(10, talks.len()) of #talks.len() rows, #shown.len() of #talks.first().len() columns],\n",
    );
  });

  it("filters and sorts the rows into `picked`, and counts those", () => {
    const code = buildTable(
      withChoices({
        columns: cols("title", "year"),
        filters: [
          { column: "title", op: "contains", value: "Python" },
          { column: "score", op: "ge", value: "4" },
        ],
        sort: { column: "year", descending: true, numeric: true },
        caption: { kind: "summary", columnsLeft: false },
      }),
    );

    expect(code).toContain(
      '#let picked = talks.filter(row => row.at("title").contains("Python") and float(row.at("score")) >= 4)' +
        '.sorted(key: row => float(row.at("year"))).rev()\n',
    );
    expect(code).toContain("..picked.slice(0, calc.min(10, picked.len())).map(");
    expect(code).toContain("caption: [First #calc.min(10, picked.len()) of #picked.len() rows],");
  });

  it("writes each kind of filter", () => {
    const condition = (filter: BuiltTable["filters"][number]) =>
      /filter\(row => (.*)\)\n/.exec(buildTable(withChoices({ filters: [filter] })))![1];

    expect(condition({ column: "a", op: "is", value: 'x "y"' })).toBe('row.at("a") == "x \\"y\\""');
    expect(condition({ column: "a", op: "isNot", value: "x" })).toBe('row.at("a") != "x"');
    expect(condition({ column: "a", op: "startsWith", value: "x" })).toBe('row.at("a").starts-with("x")');
    expect(condition({ column: "a", op: "empty", value: "" })).toBe('row.at("a") == ""');
    expect(condition({ column: "a", op: "notEmpty", value: "" })).toBe('row.at("a") != ""');
    expect(condition({ column: "a", op: "lt", value: "2.5" })).toBe('float(row.at("a")) < 2.5');
  });

  it("names columns its own way, and aligns them", () => {
    const code = buildTable(
      withChoices({
        columns: [
          { name: "title", label: "Talk", align: null },
          { name: "year", label: null, align: "right" },
        ],
      }),
    );

    expect(code).toContain('    table.header("Talk", "year"),\n');
    expect(code).toContain("    align: (auto, right),\n");
  });

  it("the last rows instead of the first ones", () => {
    const code = buildTable(withChoices({ columns: cols("a"), rows: [{ kind: "last", count: 5 }], caption: { kind: "summary", columnsLeft: false } }));

    expect(code).toContain("  ..talks.slice(calc.max(0, talks.len() - 5)).map(");
    expect(code).toContain("caption: [Last #calc.min(5, talks.len()) of #talks.len() rows],");
  });

  it("rows from several parts (first ones, last ones, a range), each row once and in the file's order, counted", () => {
    const code = buildTable(
      withChoices({
        columns: cols("a"),
        rows: [
          { kind: "first", count: 5 },
          { kind: "last", count: 5 },
          { kind: "range", from: 45, to: 50 },
        ],
        caption: { kind: "summary", columnsLeft: false },
      }),
    );

    expect(code).toContain("#let kept = range(talks.len()).filter(i => i < 5 or i >= talks.len() - 5 or (i >= 44 and i < 50))\n");
    expect(code).toContain("  ..kept.map(i => talks.at(i)).map(row => shown.map(name => row.at(name))).flatten(),\n");
    expect(code).toContain("caption: [#kept.len() of #talks.len() rows],");
  });

  it("a range alone is a part too", () => {
    expect(buildTable(withChoices({ columns: cols("a"), rows: [{ kind: "range", from: 3, to: 3 }] }))).toContain(
      "#let kept = range(talks.len()).filter(i => (i >= 2 and i < 3))\n",
    );
  });

  it("all rows: no slice, and the caption only says what else is left out", () => {
    const code = buildTable(withChoices({ columns: cols("a"), rows: [], caption: { kind: "summary", columnsLeft: true } }));

    expect(code).toContain("  ..talks.map(row =>");
    expect(code).toContain("caption: [#shown.len() of #talks.first().len() columns]");
  });

  it("a caption of its own, or none", () => {
    expect(buildTable(withChoices({ caption: { kind: "text", text: "Talks at $5 [all]" } }))).toContain(
      "  caption: [Talks at \\$5 \\[all\\]],\n",
    );
    expect(buildTable(withChoices({ columns: cols("a"), caption: { kind: "none" } }))).toMatch(/\n#table\(\n/);
  });

  it("its lines, shading and room in cells", () => {
    const code = buildTable(withChoices({ lines: "academic", striped: true, shadedHeader: true, spacing: "compact" }));

    expect(code).toContain(
      "    stroke: none,\n" +
        "    fill: (x, y) => if y == 0 { luma(235) } else if calc.even(y) { luma(245) },\n" +
        "    inset: 3pt,\n" +
        "    table.hline(stroke: 1pt),\n" +
        "    table.header(..shown),\n" +
        "    table.hline(stroke: 0.5pt),\n",
    );
    expect(code).toContain(".flatten(),\n    table.hline(stroke: 1pt),\n  ),");
    expect(buildTable(withChoices({ lines: "rows" }))).toContain("    stroke: (x: none, y: 0.5pt + luma(180)),\n");
    expect(buildTable(withChoices({ striped: true }))).toContain("    fill: (x, y) => if y > 0 and calc.even(y) { luma(245) },\n");
  });
});

describe("Reading a table the builder wrote", () => {
  const note = (code: string) => `Intro.\n#let talks = csv("talks.csv", row-type: dictionary)\n${code}\nAfter.`;
  const blockOf = (text: string) => {
    const from = text.search(/^#(figure|table)\(/m);
    const end = text.indexOf("\n)", from) + 2;
    return { from, to: end };
  };

  const choices: BuiltTable[] = [
    base,
    defaultTable("talks", { header: ["Model", "Year"], rows: 2 }),
    withChoices({
      columns: [
        { name: "title", label: "Talk", align: "left" },
        { name: "year", label: null, align: "right" },
      ],
      filters: [
        { column: "title", op: "contains", value: 'a "b"' },
        { column: "year", op: "ge", value: "2020" },
        { column: "kind", op: "notEmpty", value: "" },
      ],
      sort: { column: "title", descending: false, numeric: false },
      rows: [{ kind: "first", count: 25 }],
      caption: { kind: "text", text: "Talks [so far]" },
      lines: "academic",
      striped: true,
      shadedHeader: true,
      spacing: "roomy",
    }),
    withChoices({ columns: cols("a", "b"), rows: [{ kind: "first", count: 25 }], caption: { kind: "none" }, lines: "none" }),
    withChoices({ columns: cols("a", "b"), rows: [], caption: { kind: "summary", columnsLeft: false } }),
    withChoices({ columns: cols("a", "b"), rows: [{ kind: "last", count: 3 }], caption: { kind: "summary", columnsLeft: true } }),
    withChoices({ columns: cols("a"), rows: [{ kind: "last", count: 7 }], sort: { column: "a", descending: true, numeric: false } }),
    withChoices({
      columns: cols("a", "b"),
      rows: [
        { kind: "first", count: 2 },
        { kind: "range", from: 10, to: 12 },
        { kind: "last", count: 1 },
      ],
      filters: [{ column: "a", op: "notEmpty", value: "" }],
      caption: { kind: "summary", columnsLeft: true },
    }),
  ];

  it("reads back every choice it wrote, and where its code is", () => {
    for (const built of choices) {
      const text = note(buildTable(built));

      const read = readBuiltTable(text, blockOf(text));

      expect(read?.table).toEqual(built);
      expect(text.slice(read!.from, read!.to)).toBe(buildTable(built));
    }
  });

  it("code changed by hand isn't read", () => {
    const text = note(buildTable(base).replace("calc.min(10,", "calc.min(10 ,"));

    expect(readBuiltTable(text, blockOf(text))).toBeNull();
  });

  it("a table that isn't the builder's isn't read", () => {
    const text = "#table(\n  columns: 2,\n  [a], [b],\n)";

    expect(readBuiltTable(text, { from: 0, to: text.length })).toBeNull();
  });
});
