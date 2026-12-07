// Quotes and Obsidian's callouts in Markdown notes (see tests/markdown-blocks.test.tsx): how they
// look, and folding callouts. Which lines are quotes is found by formatting.ts.

import { EditorState, RangeSet, StateEffect, StateField, type Range as Ranged } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import {
  mdiAlert,
  mdiBug,
  mdiCheck,
  mdiCheckCircleOutline,
  mdiClipboardTextOutline,
  mdiClose,
  mdiFire,
  mdiFormatListBulleted,
  mdiFormatQuoteClose,
  mdiHelpCircleOutline,
  mdiInformationOutline,
  mdiLightningBolt,
  mdiPencilOutline,
} from "@mdi/js";
import { type Callout, findFormatting, type Span } from "./formatting";

/** A quote, over the lines it's on: each `>` is one, so there can be one in another. */
export type Quote = { from: number; to: number; level: number; title?: Span };

/** The quotes among a Markdown note's formatting, the outer ones first. */
export function quotesOf(spans: Span[]): Quote[] {
  const quotes: Quote[] = [];
  let open: Quote[] = [];
  for (const span of spans.filter((s) => s.kind === "blockquote").sort((a, b) => a.from - b.from)) {
    if (open.length && open[0].to !== span.from - 1) open = [];
    open = open.slice(0, span.level);
    while (open.length < span.level!) {
      const quote: Quote = { from: span.from, to: span.to, level: open.length + 1 };
      open.push(quote);
      quotes.push(quote);
    }
    for (const quote of open) quote.to = span.to;
    if (span.callout) open[open.length - 1].title = span;
  }
  return quotes;
}

// ——— How they look ———

const BLUE = "8, 109, 221";
const CYAN = "0, 191, 188";
const GREEN = "8, 185, 78";
const ORANGE = "236, 117, 0";
const RED = "233, 49, 71";
const PURPLE = "120, 82, 238";
const GREY = "158, 158, 158";

/** Obsidian's types of callouts, with the other names each goes by. */
const TYPES: { names: string[]; colour: string; icon: string }[] = [
  { names: ["note"], colour: BLUE, icon: mdiPencilOutline },
  { names: ["abstract", "summary", "tldr"], colour: CYAN, icon: mdiClipboardTextOutline },
  { names: ["info"], colour: BLUE, icon: mdiInformationOutline },
  { names: ["todo"], colour: BLUE, icon: mdiCheckCircleOutline },
  { names: ["tip", "hint", "important"], colour: CYAN, icon: mdiFire },
  { names: ["success", "check", "done"], colour: GREEN, icon: mdiCheck },
  { names: ["question", "help", "faq"], colour: ORANGE, icon: mdiHelpCircleOutline },
  { names: ["warning", "caution", "attention"], colour: ORANGE, icon: mdiAlert },
  { names: ["failure", "fail", "missing"], colour: RED, icon: mdiClose },
  { names: ["danger", "error"], colour: RED, icon: mdiLightningBolt },
  { names: ["bug"], colour: RED, icon: mdiBug },
  { names: ["example"], colour: PURPLE, icon: mdiFormatListBulleted },
  { names: ["quote", "cite"], colour: GREY, icon: mdiFormatQuoteClose },
];
const typeOf = (callout: Callout) => TYPES.find((type) => type.names.includes(callout.type)) ?? TYPES[0];
/** A type's name as it's shown: "Warning". */
const nameOf = (callout: Callout) => callout.type.charAt(0).toUpperCase() + callout.type.slice(1);

/** How far in a quote's text is. */
const WIDTH = 18;

/**
 * A quote's line: a bar at its left for each quote or callout it's in (a callout's title is in its
 * colour too). They're drawn in its left border, as a list's indent is its padding.
 */
export function quoteLook(line: Span, quotes: Quote[]): { className: string; style: string } {
  const around = quotes.filter((quote) => quote.from <= line.from && line.to <= quote.to && quote.level <= line.level!);
  const bars = around.map(
    (_, n) => `linear-gradient(#d4d4d4, #d4d4d4) ${n * WIDTH}px var(--quote-gap, 0px) / 3px calc(100% - var(--quote-gap, 0px)) no-repeat border-box`,
  );
  const classes = ["cm-blockquote"];
  if (!around.some((quote) => quote.title)) classes.push("cm-blockquote-plain");
  let style = `border-left: ${around.length * WIDTH}px solid transparent; background: ${bars.join(", ")}`;
  const title = around[around.length - 1]?.title;
  if (title?.from === line.from) {
    classes.push("cm-callout-title");
    style += `; --callout: rgb(${typeOf(title.callout!).colour})`;
  }
  return { className: classes.join(" "), style };
}

/** A callout's icon, in place of its code, `> [!tip] `; with its type's name, if it has no title. */
export class CalloutIcon extends WidgetType {
  constructor(
    readonly callout: Callout,
    readonly titled: boolean,
  ) {
    super();
  }

  eq(other: CalloutIcon) {
    return other.callout.type === this.callout.type && other.titled === this.titled;
  }

  toDOM() {
    const icon = document.createElement("span");
    icon.className = "cm-callout-icon";
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", nameOf(this.callout));
    icon.innerHTML = `<svg viewBox="0 0 24 24" width="1.1em" height="1.1em" aria-hidden="true"><path fill="currentColor" d="${typeOf(this.callout).icon}"/></svg>`;
    const element = document.createElement("span");
    element.append(icon);
    if (!this.titled) element.append(nameOf(this.callout));
    return element;
  }

  ignoreEvent() {
    return false;
  }
}

// ——— Folding callouts ———

const toggle = StateEffect.define<number>({ map: (at, changes) => changes.mapPos(at) });

class FoldArrow extends WidgetType {
  constructor(readonly folded: boolean) {
    super();
  }

  eq(other: FoldArrow) {
    return other.folded === this.folded;
  }

  toDOM(view: EditorView) {
    const arrow = document.createElement("span");
    arrow.className = "cm-callout-arrow";
    arrow.setAttribute("role", "button");
    arrow.setAttribute("aria-label", this.folded ? "Expand callout" : "Collapse callout");
    arrow.setAttribute("aria-expanded", String(!this.folded));
    arrow.title = this.folded ? "Expand" : "Collapse";
    arrow.innerHTML =
      '<svg viewBox="0 0 24 24" width="1.1em" height="1.1em" aria-hidden="true"><path fill="currentColor" d="M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z"/></svg>';
    arrow.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ effects: toggle.of(view.state.doc.lineAt(view.posAtDOM(arrow)).from) });
    });
    return arrow;
  }

  ignoreEvent() {
    return true;
  }
}

type Folds = {
  /** Where the callouts not as they're written to be at first start. */
  toggled: number[];
  /** What's hidden: each folded callout's lines after its title. */
  hidden: { title: number; from: number; to: number }[];
  decorations: DecorationSet;
  atomic: RangeSet<Decoration>;
};

const hide = Decoration.replace({ block: true });

function build(state: EditorState, wanted: readonly number[]): Folds {
  const text = state.doc.toString();
  const folding = /\[![^\]\n]+\][+-]/.test(text)
    ? quotesOf(findFormatting(text, "markdown")).filter((quote) => quote.title?.callout?.fold && quote.to > quote.title.to)
    : [];
  const toggled = folding.map((quote) => quote.from).filter((from) => wanted.includes(from));
  const hidden: Folds["hidden"] = [];
  const decorations: Ranged<Decoration>[] = [];
  const atomic: Ranged<Decoration>[] = [];
  for (const { from, to, title } of folding) {
    const folded = (title!.callout!.fold === "-") !== toggled.includes(from);
    decorations.push(Decoration.widget({ widget: new FoldArrow(folded), side: 1 }).range(title!.to));
    if (!folded) continue;
    hidden.push({ title: from, from: title!.to + 1, to });
    decorations.push(hide.range(title!.to + 1, to));
    atomic.push(hide.range(title!.to, Math.min(to + 1, state.doc.length)));
  }
  return { toggled, hidden, decorations: Decoration.set(decorations, true), atomic: RangeSet.of(atomic, true) };
}

const folds = StateField.define<Folds>({
  create: (state) => build(state, []),
  update(value, transaction) {
    const effects = transaction.effects.filter((effect) => effect.is(toggle));
    let next = value;
    if (transaction.docChanged || effects.length) {
      let toggled = value.toggled.map((at) => transaction.changes.mapPos(at));
      for (const { value: at } of effects) toggled = toggled.includes(at) ? toggled.filter((t) => t !== at) : [...toggled, at];
      next = build(transaction.state, toggled);
    }
    // The cursor got in what's hidden (like with Undo, or a search): it's shown.
    if (transaction.selection || transaction.docChanged) {
      const head = transaction.state.selection.main.head;
      const inside = next.hidden.filter((h) => h.from <= head && head <= h.to).map((h) => h.title);
      if (inside.length)
        next = build(transaction.state, [...next.toggled.filter((at) => !inside.includes(at)), ...inside.filter((at) => !next.toggled.includes(at))]);
    }
    return next;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atomic),
  ],
});

const theme = EditorView.theme({
  ".cm-blockquote-plain": { color: "#525252" },
  ".cm-callout-title": { color: "var(--callout)", fontWeight: "600" },
  ".cm-callout-icon": { display: "inline-block", verticalAlign: "-0.15em", marginRight: "0.4em", lineHeight: "1" },
  ".cm-callout-icon svg": { display: "block" },
  ".cm-callout-arrow": { display: "inline-block", verticalAlign: "-0.2em", marginLeft: "0.25em", lineHeight: "1", cursor: "pointer", transition: "transform 120ms" },
  ".cm-callout-arrow svg": { display: "block" },
  ".cm-callout-arrow[aria-expanded=false]": { transform: "rotate(-90deg)" },
});

/** Quotes and callouts in Markdown notes: their look, and folding (their lines are livePreview.ts's). */
export function quotes() {
  return [folds, theme];
}
