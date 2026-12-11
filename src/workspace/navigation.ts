// Going back and forward, like a browser (see tests/going-back.test.tsx): each pane remembers the
// files it showed, in order, and where you were in each. A step is a pane showing another file
// (opened, a link followed, another tab chosen, a tab closed), or a jump inside one (a PDF's link to
// another of its pages). Back shows the place before; Forward goes again where Back came from, until
// you go somewhere new.
//
// Where you are in a file is the view's to say: views register how to read and go to their place
// (`registerPlace`), kept under the file's path (a file is open in one pane at most).

import { groups, type Layout, type Tab } from "./layout";
import { registerWorkspaceCache } from "./sessionCaches";

export type Place = { tab: Tab; at?: unknown };
export type Trail = { back: Place[]; forward: Place[] };
/** Each pane's trail, by the pane's id. */
export type Trails = ReadonlyMap<string, Trail>;
export type Direction = "back" | "forward";

/** (How many steps back are remembered.) */
const LONGEST = 100;

const pathOf = (tab: Tab) => ("path" in tab ? tab.path : undefined);
export const sameFile = (a: Tab, b: Tab) => a.kind === b.kind && pathOf(a) === pathOf(b);
/** A tab as remembered: which file, not whether it was a preview. */
const plain = (tab: Tab): Tab => ("path" in tab ? ({ kind: tab.kind, path: tab.path } as Tab) : { kind: tab.kind });

/** The tab a pane shows. */
export function shownTab(layout: Layout, pane: string): Tab | undefined {
  const group = groups(layout).find((g) => g.id === pane);
  return group?.tabs[group.active];
}

const pushed = (list: Place[], place: Place) => [...list, place].slice(-LONGEST);

/**
 * After the layout changed: each pane showing another file than before remembers the one it showed
 * (and where you were in it), and forgets what was ahead. Panes gone are forgotten.
 * `rename` gives files' paths after a move (the same files, not a step); `skip`, a pane that went
 * back or forward (it's already counted).
 */
export function followLayout(
  trails: Trails,
  before: Layout,
  after: Layout,
  placeOf: (tab: Tab) => unknown,
  { rename, skip }: { rename?: (path: string) => string; skip?: string } = {},
): Trails {
  const next = new Map<string, Trail>();
  let changed = false;
  for (const group of groups(after)) {
    let trail = trails.get(group.id);
    if (trail && rename) {
      trail = renamed(trail, rename);
      changed = true;
    }
    const shown = shownTab(before, group.id);
    const was = shown && rename && "path" in shown ? ({ ...shown, path: rename(shown.path) } as Tab) : shown;
    const now = group.tabs[group.active];
    if (group.id !== skip && was && now && !sameFile(was, now)) {
      trail = { back: pushed(trail?.back ?? [], { tab: plain(was), at: placeOf(was) }), forward: [] };
      changed = true;
    }
    if (trail) next.set(group.id, trail);
  }
  if (next.size !== trails.size) changed = true;
  return changed ? next : trails;
}

const renamed = (trail: Trail, rename: (path: string) => string): Trail => {
  const move = (place: Place): Place => ("path" in place.tab ? { ...place, tab: { ...place.tab, path: rename(place.tab.path) } as Tab } : place);
  return { back: trail.back.map(move), forward: trail.forward.map(move) };
};

/** A jump inside a file shown in a pane: where you were in it is a step back. */
export function jumped(trails: Trails, layout: Layout, path: string, at: unknown): Trails {
  for (const group of groups(layout)) {
    const tab = group.tabs[group.active];
    if (!tab || pathOf(tab) !== path) continue;
    const trail = trails.get(group.id);
    return new Map(trails).set(group.id, { back: pushed(trail?.back ?? [], { tab: plain(tab), at }), forward: [] });
  }
  return trails;
}

/** Only the places still there (a file deleted is forgotten). */
export function keepOnly(trails: Trails, there: (tab: Tab) => boolean): Trails {
  let changed = false;
  const next = new Map<string, Trail>();
  for (const [pane, trail] of trails) {
    const kept = { back: trail.back.filter((p) => there(p.tab)), forward: trail.forward.filter((p) => there(p.tab)) };
    if (kept.back.length !== trail.back.length || kept.forward.length !== trail.forward.length) changed = true;
    next.set(pane, kept);
  }
  return changed ? next : trails;
}

/**
 * A step back or forward in a pane, from where it is (`here`): the place to go to, and the trails
 * after it (`here` is then a step the other way). Null if there's nowhere to go.
 */
export function step(trails: Trails, pane: string, direction: Direction, here: Place): { to: Place; trails: Trails } | null {
  const trail = trails.get(pane);
  const from = direction === "back" ? trail?.back : trail?.forward;
  if (!trail || !from?.length) return null;
  const to = from[from.length - 1];
  const rest = from.slice(0, -1);
  const other = pushed(direction === "back" ? trail.forward : trail.back, { tab: plain(here.tab), at: here.at });
  const next: Trail = direction === "back" ? { back: rest, forward: other } : { back: other, forward: rest };
  return { to, trails: new Map(trails).set(pane, next) };
}

// Where you are in each file, as its view says.

type PlaceView = {
  /** Where you are (undefined if it can't say yet, e.g. before its pages are there). */
  get: () => unknown;
  /** Goes to a place: whether it could (not before what it shows is there). */
  set: (at: unknown) => boolean;
};
const views = new Map<string, PlaceView>();
/** Where you were in files no longer shown. */
const lastPlaces = new Map<string, unknown>();
/** Places to go to once their files' views are ready. */
const pending = new Map<string, unknown>();

/**
 * A view shows a file: where you are in it is read from it, and it's told where to go. Unregister
 * before what it shows goes (in a layout effect's cleanup): where you were is read then.
 */
export function registerPlace(path: string, view: PlaceView) {
  views.set(path, view);
  placeReady(path);
  return () => {
    if (views.get(path) !== view) return;
    rememberPlace(path, view.get());
    views.delete(path);
  };
}

/** Where you are in a file (as you left it, if it isn't shown). */
export function placeOf(path: string): unknown {
  const at = views.get(path)?.get();
  return at !== undefined ? at : lastPlaces.get(path);
}

/** A view says where you are now (as it scrolls), so it's known even once it's gone. */
export function rememberPlace(path: string, at: unknown) {
  if (at !== undefined) lastPlaces.set(path, at);
}

/** Goes to a place in a file: at once if its view is ready, else once it is. */
export function goToPlace(path: string, at: unknown) {
  if (at === undefined) return;
  pending.set(path, at);
  placeReady(path);
}

/** A view is ready (e.g. its pages are there): it goes to the place it's waiting to go to. Whether there was one. */
export function placeReady(path: string): boolean {
  if (!pending.has(path)) return false;
  if (!views.get(path)?.set(pending.get(path))) return false;
  pending.delete(path);
  return true;
}

/** Whether a view is waiting to go to a place (not to where it was last left, then). */
export const placeWaiting = (path: string) => pending.has(path);

let onJump: ((path: string, at: unknown) => void) | null = null;
/** A view jumps somewhere in its file (a PDF's link to another page): where it was is a step back. */
export function jumpedFrom(path: string, at: unknown) {
  onJump?.(path, at);
}
export function setJumpListener(listener: ((path: string, at: unknown) => void) | null) {
  onJump = listener;
}

/** Forgets every place (when the workspace closes; between tests). */
export function forgetPlaces() {
  lastPlaces.clear();
  pending.clear();
}
registerWorkspaceCache(forgetPlaces);
