// Back and forward navigation trails per pane, keyboard shortcuts (⌘[/⌘], Alt+←/→, ⌃-/⌃⇧-),
// and step labels for each pane's arrows.

import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FileEntry } from "../api";
import { type Layout, openTab, type Tab } from "./layout";
import {
  type Direction,
  followLayout,
  forgetPlaces,
  goToPlace,
  jumped,
  keepOnly,
  placeOf,
  sameFile,
  setJumpListener,
  shownTab,
  step,
  type Trails,
} from "./navigation";

const fileName = (path: string) => path.split("/").pop()!;
const nameOf = (path: string) => fileName(path).replace(/\.[^.]*$/, "");

export function useNavigationTrails({
  panes,
  panesRef,
  setPanes,
  files,
  paperTitles,
}: {
  panes: Layout;
  panesRef: MutableRefObject<Layout>;
  setPanes: Dispatch<SetStateAction<Layout>>;
  files: FileEntry[] | null;
  paperTitles: ReadonlyMap<string, string>;
}) {
  const [trails, setTrails] = useState<Trails>(() => new Map());
  const trailsRef = useRef(trails);
  const changeTrails = (change: (trails: Trails) => Trails) => {
    const next = change(trailsRef.current);
    if (next === trailsRef.current) return;
    trailsRef.current = next;
    setTrails(next);
  };
  const tabPlace = (tab: Tab) => ("path" in tab ? placeOf(tab.path) : undefined);
  const shownBefore = useRef(panes);
  /** Files moved (renamed): the same files, not a step. */
  const movedRef = useRef<((path: string) => string) | null>(null);
  /** The pane that just went back or forward (it's counted already). */
  const steppedRef = useRef<string | null>(null);

  // (A layout effect: where you were in a file is read as its view goes, just before.)
  useLayoutEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = panes;
    const rename = movedRef.current ?? undefined;
    const skip = steppedRef.current ?? undefined;
    movedRef.current = null;
    steppedRef.current = null;
    changeTrails((current) => followLayout(current, before, panes, tabPlace, { rename, skip }));
  }, [panes]);

  // A file deleted is forgotten.
  useEffect(() => {
    if (!files) return;
    const there = new Set<string>();
    const walk = (entries: FileEntry[]) => entries.forEach((e) => (e.kind === "folder" ? walk(e.children) : there.add(e.path)));
    walk(files);
    changeTrails((current) => keepOnly(current, (tab) => !("path" in tab) || tab.path.startsWith("zotero:") || there.has(tab.path)));
  }, [files]);

  // A jump inside a file (a PDF's link to another of its pages).
  useEffect(() => {
    setJumpListener((path, at) => changeTrails((current) => jumped(current, panesRef.current, path, at)));
    return () => {
      setJumpListener(null);
      forgetPlaces();
    };
  }, [panesRef]);

  /** Back or forward in a pane (the active one, by default). */
  function navigate(direction: Direction, pane = panesRef.current.active) {
    const here = shownTab(panesRef.current, pane);
    if (!here) return;
    const gone = step(trailsRef.current, pane, direction, { tab: here, at: tabPlace(here) });
    if (!gone) return;
    changeTrails(() => gone.trails);
    const { tab, at } = gone.to;
    if ("path" in tab) goToPlace(tab.path, at);
    if (sameFile(tab, here)) return;
    steppedRef.current = pane;
    setPanes((current) => openTab(current, { ...tab, preview: true }, pane));
  }
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // ⌘[ and ⌘] (Alt+← and Alt+→ elsewhere) outside text, where they indent; ⌃- and ⌃⇧- anywhere (as in VS Code).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      let direction: Direction | null = null;
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.code === "Minus") direction = event.shiftKey ? "forward" : "back";
      else {
        const bracket = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "[" || event.key === "]");
        const arrow = event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowLeft" || event.key === "ArrowRight");
        if (!bracket && !arrow) return;
        const target = event.target;
        if (target instanceof Element && target.closest("input, textarea, [contenteditable='true'], .cm-editor")) return;
        direction = event.key === "[" || event.key === "ArrowLeft" ? "back" : "forward";
      }
      event.preventDefault();
      navigateRef.current(direction);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** Where Back or Forward goes in a pane, said for its arrow: the file, or the page in this one. */
  function stepLabel(pane: string, direction: Direction) {
    const trail = trails.get(pane);
    const list = (direction === "back" ? trail?.back : trail?.forward) ?? [];
    const to = list[list.length - 1];
    if (!to) return undefined;
    const here = shownTab(panes, pane);
    const page = (to.at as { page?: number } | undefined)?.page;
    if (here && sameFile(here, to.tab) && page) return `page ${page}`;
    // (As its tab is named.)
    const tab = to.tab;
    if (tab.kind === "graph") return "Graph";
    if (tab.kind === "pdf") return paperTitles.get(tab.path) ?? fileName(tab.path);
    return tab.kind === "image" || tab.kind === "data" || tab.kind === "text" ? fileName(tab.path) : nameOf(tab.path);
  }

  return { movedRef, navigate, stepLabel };
}
