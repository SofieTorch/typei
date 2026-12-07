// Pictures drawn by the Typst compiler for the writing view (maths, tables…), kept so the same
// source is only drawn once (also when it's written several times, or after every keystroke
// elsewhere in the note).

import * as api from "../api";

export type MathsPicture = { svg: string } | { error: string };

type Cache = {
  drawn: Map<string, MathsPicture>;
  drawing: Map<string, Promise<MathsPicture>>;
  render: (source: string) => Promise<string>;
};

const caches: Cache[] = [];

function pictures(render: (source: string) => Promise<string>) {
  const cache: Cache = { drawn: new Map(), drawing: new Map(), render };
  caches.push(cache);
  return {
    cache,
    /** The picture if it's already drawn, so it can be shown without waiting. */
    drawn: (source: string) => cache.drawn.get(source),
    draw: (source: string) => {
      let picture = cache.drawing.get(source);
      if (!picture) {
        picture = cache.render(source).then(
          (svg) => ({ svg }),
          (reason) => ({ error: String(reason) }),
        );
        picture.then((result) => cache.drawn.set(source, result));
        cache.drawing.set(source, picture);
      }
      return picture;
    },
  };
}

const maths = pictures((source) => api.renderMaths(source));

/** A table, figure or grid, with the note it's in and its context (the note's `#let` and `#import` lines before it). */
export type BlockSource = { block: string; context: string; path: string };
const blockKey = ({ block, context, path }: BlockSource) => JSON.stringify([path, context, block]);
const blocks = pictures((key) => {
  const [path, context, block] = JSON.parse(key) as [string, string, string];
  return path ? api.renderBlock(block, context, path) : api.renderBlock(block);
});

/** Tables, figures and grids. */
export const blockPictures = {
  drawn: (source: BlockSource) => blocks.drawn(blockKey(source)),
  draw: (source: BlockSource) => blocks.draw(blockKey(source)),
};

/** What reads a file: Typst's functions that load one, and importing or including another file. */
const READS_FILES = /\b(csv|json|yaml|toml|xml|cbor|read|image|plugin)\(|#?\b(import|include)\s+"/;

/** Told when pictures were drawn again (so the editors show the new ones). */
const redrawListeners = new Set<() => void>();
export function onBlocksRedrawn(listener: () => void) {
  redrawListeners.add(listener);
  return () => redrawListeners.delete(listener);
}

/**
 * Draws again the blocks that read files (when the workspace's files change, a CSV file may be
 * different now). Each keeps its old picture until the new one is drawn, so nothing flickers.
 */
export async function redrawBlocksReadingFiles() {
  const cache = blocks.cache;
  const keys = [...cache.drawn.keys()].filter((key) => {
    const [path, context, block] = JSON.parse(key) as [string, string, string];
    return path && READS_FILES.test(context + block);
  });
  if (!keys.length) return;
  const redrawn = await Promise.all(
    keys.map((key) =>
      cache.render(key).then(
        (svg): MathsPicture => ({ svg }),
        (reason): MathsPicture => ({ error: String(reason) }),
      ),
    ),
  );
  let changed = false;
  keys.forEach((key, i) => {
    const old = cache.drawn.get(key);
    const picture = redrawn[i];
    if (JSON.stringify(old) === JSON.stringify(picture)) return;
    changed = true;
    cache.drawn.set(key, picture);
    cache.drawing.set(key, Promise.resolve(picture));
  });
  if (changed) redrawListeners.forEach((listener) => listener());
}

export const drawnPicture = maths.drawn;
export const drawPicture = maths.draw;

/** Forgets every picture (for tests, which each use their own fake compiler). */
export function forgetMathsPictures() {
  for (const cache of caches) {
    cache.drawn.clear();
    cache.drawing.clear();
  }
}
