// Pictures drawn by the Typst compiler for the writing view (maths, tables…), kept so the same
// source is only drawn once (also when it's written several times, or after every keystroke
// elsewhere in the note).

import * as api from "../api";
import { registerWorkspaceCache } from "../workspace/sessionCaches";

export type MathsPicture = { svg: string } | { error: string };

type Cache = {
  drawn: Map<string, MathsPicture>;
  drawing: Map<string, Promise<MathsPicture>>;
  limit: number;
  render: (source: string) => Promise<string>;
};

const caches: Cache[] = [];

/** Marks a cache entry as recently used (Map keeps insertion order). */
function touch<K, V>(map: Map<K, V>, key: K, value: V) {
  map.delete(key);
  map.set(key, value);
}

/** Drops the oldest entries once a cache grows past its limit. */
function trim<K, V>(map: Map<K, V>, limit: number) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function pictures(render: (source: string) => Promise<string>, limit: number) {
  const cache: Cache = { drawn: new Map(), drawing: new Map(), limit, render };
  caches.push(cache);
  return {
    cache,
    /** The picture if it's already drawn, so it can be shown without waiting. */
    drawn: (source: string) => {
      const found = cache.drawn.get(source);
      if (found) touch(cache.drawn, source, found);
      return found;
    },
    draw: (source: string) => {
      const done = cache.drawn.get(source);
      if (done) {
        touch(cache.drawn, source, done);
        return Promise.resolve(done);
      }
      let picture = cache.drawing.get(source);
      if (!picture) {
        picture = cache.render(source).then(
          (svg) => ({ svg }),
          (reason) => ({ error: String(reason) }),
        );
        cache.drawing.set(source, picture);
        picture.then((result) => {
          if (cache.drawing.get(source) === picture) {
            cache.drawing.delete(source);
            touch(cache.drawn, source, result);
            trim(cache.drawn, cache.limit);
          }
        });
      }
      return picture;
    },
  };
}

const maths = pictures((source) => api.renderMaths(source), 500);

/** A table, figure or grid, with the note it's in and its context (the note's `#let` and `#import` lines before it). */
export type BlockSource = { block: string; context: string; path: string };
export const blockKey = ({ block, context, path }: BlockSource) => JSON.stringify([path, context, block]);
const blocks = pictures((key) => {
  const [path, context, block] = JSON.parse(key) as [string, string, string];
  return path ? api.renderBlock(block, context, path) : api.renderBlock(block);
}, 200);

/** Tables, figures and grids. */
export const blockPictures = {
  drawn: (source: BlockSource) => blocks.drawn(blockKey(source)),
  draw: (source: BlockSource) => blocks.draw(blockKey(source)),
};

/** What reads a file: Typst's functions that load one, and importing or including another file. */
const READS_FILES = /\b(csv|json|yaml|toml|xml|cbor|read|image|plugin)\(|#?\b(import|include)\s+"/;

/** Told when pictures were drawn again (so the editors show the new ones), with which blocks each editor currently shows. */
const redrawListeners = new Set<{ listener: () => void; shown?: () => Iterable<string> }>();
export function onBlocksRedrawn(listener: () => void, shown?: () => Iterable<string>) {
  const entry = { listener, shown };
  redrawListeners.add(entry);
  return () => redrawListeners.delete(entry);
}

/**
 * Draws again the blocks currently shown that read files (when the workspace's files change, a CSV
 * file may be different now). Cached blocks not shown anywhere are simply dropped so old edited
 * versions aren't re-compiled in the background; shown ones keep their old picture until the new
 * one is drawn, so nothing flickers.
 */
export async function redrawBlocksReadingFiles() {
  const cache = blocks.cache;
  const shown = new Set<string>();
  let tracksShown = false;
  for (const entry of redrawListeners) {
    if (!entry.shown) continue;
    tracksShown = true;
    for (const key of entry.shown()) shown.add(key);
  }
  const reading = [...cache.drawn.keys()].filter((key) => {
    const [path, context, block] = JSON.parse(key) as [string, string, string];
    return path && READS_FILES.test(context + block);
  });
  const keys: string[] = [];
  for (const key of reading) {
    if (tracksShown && !shown.has(key)) {
      cache.drawn.delete(key);
      cache.drawing.delete(key);
    } else {
      keys.push(key);
    }
  }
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
    touch(cache.drawn, key, picture);
    cache.drawing.delete(key);
  });
  trim(cache.drawn, cache.limit);
  if (changed) redrawListeners.forEach((entry) => entry.listener());
}

export const drawnPicture = maths.drawn;
export const drawPicture = maths.draw;

/** Forgets every picture (for tests, and when a workspace closes). */
export function forgetMathsPictures() {
  for (const cache of caches) {
    cache.drawn.clear();
    cache.drawing.clear();
  }
}
registerWorkspaceCache(forgetMathsPictures);
