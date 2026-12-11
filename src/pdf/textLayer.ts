// Text-layer geometry and quote matching on a rendered PDF page: locating passages in the DOM
// text layer, combining overlapping highlights, and merging character boxes into per-line rects.

export type Rect = { left: number; top: number; width: number; height: number };

const layerTexts = new WeakMap<HTMLElement, { first: Node | null; last: Node | null; count: number; read: ReturnType<typeof readLayerText> }>();

/**
 * A page's text layer as one text (spaces and line breaks as one space, pieces apart), with where
 * each of its characters is.
 */
export function layerText(layer: HTMLElement) {
  // (Read once per layout: it's the same for each passage looked for, and at each zoom.)
  const kept = layerTexts.get(layer);
  if (kept && kept.first === layer.firstChild && kept.last === layer.lastChild && kept.count === layer.childNodes.length) return kept.read;
  const read = readLayerText(layer);
  layerTexts.set(layer, { first: layer.firstChild, last: layer.lastChild, count: layer.childNodes.length, read });
  return read;
}

function readLayerText(layer: HTMLElement) {
  const chars: { node: Text; offset: number }[] = [];
  let text = "";
  const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    // (Each piece of text is apart from the one before.)
    if (text && !text.endsWith(" ")) {
      text += " ";
      chars.push({ node, offset: 0 });
    }
    for (let i = 0; i < node.data.length; i++) {
      const space = /\s/.test(node.data[i]);
      if (space && text.endsWith(" ")) continue;
      text += space ? " " : node.data[i];
      chars.push({ node, offset: i });
    }
  }
  return { text, chars };
}

/** Each time a passage's words are in a page's text (as written, else in any case). */
function quoteSpots(text: string, quote: string) {
  // Compared without their spaces: a PDF often writes a reference's number or a sign ("[44]",
  // "12×") in pieces of their own, which the page's text has apart, and the passage doesn't.
  const wanted = quote.replace(/\s+/g, "");
  if (!wanted) return [];
  const at: number[] = [];
  let letters = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === " ") continue;
    letters += text[i];
    at.push(i);
  }
  const all = (inText: string, words: string) => {
    const spots: { from: number; to: number }[] = [];
    for (let i = inText.indexOf(words); i >= 0; i = inText.indexOf(words, i + 1)) spots.push({ from: at[i], to: at[i + words.length - 1] + 1 });
    return spots;
  };
  const exact = all(letters, wanted);
  // (In any case, letter for letter: lower case is as long, so the places still hold.)
  const lower = (s: string) => [...s].map((c) => (c.toLowerCase().length === 1 ? c.toLowerCase() : c)).join("");
  return exact.length ? exact : all(lower(letters), lower(wanted));
}

/** Where a passage is in a page's text: the `nth` time its words are (the first, if they aren't there that often). */
function findQuote(text: string, quote: string, nth = 1) {
  const spots = quoteSpots(text, quote);
  return spots[nth - 1] ?? spots[0] ?? null;
}

/**
 * Which time (from 1) a passage's words are on a page, for the ones starting at a point of its
 * text (a selection's start). The point is compared by where it is, not which piece of text it's
 * in: browsers say it in different ways (Safari often at the end of the piece before, or at the
 * edge of the one it's in).
 */
export function nthAt(layer: HTMLElement, quote: string, node: Node, offset: number) {
  const { text, chars } = layerText(layer);
  const point = layer.ownerDocument.createRange();
  let start = -1;
  try {
    point.setStart(node, offset);
    // (The first character at the point, or after it.)
    start = chars.findIndex((c) => point.comparePoint(c.node, c.offset) >= 0);
  } catch {
    // (A point that isn't in the page's text: the first time, as before.)
  }
  const spots = quoteSpots(text, quote);
  if (start < 0 || spots.length < 2) return 1;
  let best = 0;
  spots.forEach((spot, i) => {
    if (Math.abs(spot.from - start) < Math.abs(spots[best].from - start)) best = i;
  });
  return best + 1;
}

/** Which time (from 1) a passage's words are in a page's text, for the ones at `from`. */
const nthOf = (text: string, quote: string, from: number) => Math.max(1, quoteSpots(text, quote).findIndex((spot) => spot.from === from) + 1);

/**
 * The passage made of two that overlap (or touch), as the page's text has it; null if they don't,
 * or aren't both found.
 */
export function joinedQuote(layer: HTMLElement, a: { quote: string; nth: number }, b: { quote: string; nth: number }) {
  const { text } = layerText(layer);
  const first = findQuote(text, a.quote, a.nth);
  const second = findQuote(text, b.quote, b.nth);
  if (!first || !second || first.to < second.from || second.to < first.from) return null;
  const from = Math.min(first.from, second.from);
  const quote = text.slice(from, Math.max(first.to, second.to));
  return { quote, nth: nthOf(text, quote, from) };
}

/** Whether two passages on a page overlap (or touch). */
export function overlapping(layer: HTMLElement, a: { quote: string; nth: number }, b: { quote: string; nth: number }) {
  return joinedQuote(layer, a, b) !== null;
}

/**
 * Where a passage is in a page's text layer, from the page's top left: a box per line (the text's
 * pieces on a line, which can overlap, made one).
 */
export function quoteRects(layer: HTMLElement, quote: string, onPage: (r: Rect) => Rect, nth = 1): Rect[] {
  const { text, chars } = layerText(layer);
  const found = findQuote(text, quote, nth);
  if (!found) return [];
  const start = chars[found.from];
  const end = chars[found.to - 1];
  const range = layer.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  const rects = [...(range.getClientRects?.() ?? [])].filter((r) => r.width > 0 && r.height > 0);
  return byLine(rects.map(onPage));
}

/**
 * A box measured on screen, in the page's points from its top left (`width`: the page's, in points;
 * `scale`: its zoom). Measured as shown: the pages can be shown at another size for a moment
 * (gliding to a new zoom, or pinched).
 */
export function onPageOf(page: HTMLElement, width: number, scale: number): (r: Rect) => Rect {
  const origin = page.getBoundingClientRect();
  const by = origin.width > 0 && width > 0 ? width / origin.width : 1 / scale;
  return (r) => ({ left: (r.left - origin.left) * by, top: (r.top - origin.top) * by, width: r.width * by, height: r.height * by });
}

/** A box in a page's points, at a zoom: where it's shown on the page. */
export function zoomed(r: Rect, scale: number): Rect {
  return { left: r.left * scale, top: r.top * scale, width: r.width * scale, height: r.height * scale };
}

/** Boxes on the same line (their middles level), made one box each. */
export function byLine(rects: Rect[]): Rect[] {
  // (Each line as high as its widest piece, its words: a piece of another font, like a sign or a
  // reference's number, can be much taller, and would put the line's underline in the line below.)
  const lines: (Rect & { widest: Rect })[] = [];
  for (const r of [...rects].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const line = lines.find((l) => Math.abs(l.top + l.height / 2 - (r.top + r.height / 2)) < Math.min(l.height, r.height) / 2);
    if (!line) {
      lines.push({ ...r, widest: r });
      continue;
    }
    const right = Math.max(line.left + line.width, r.left + r.width);
    line.left = Math.min(line.left, r.left);
    line.width = right - line.left;
    if (r.width > line.widest.width) {
      line.widest = r;
      line.top = r.top;
      line.height = r.height;
    }
  }
  return lines.map(({ widest: _, ...line }) => line);
}
