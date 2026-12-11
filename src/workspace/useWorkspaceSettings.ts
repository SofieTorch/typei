// Persisted workspace UI settings: explorer layout, editor settings, page preview toggle,
// code-view toggles per Typst note, VS Code availability, and Zotero paper tab titles.

import { type MutableRefObject, useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { EditorSettings, ExplorerLayout } from "../api";
import { showBlockHandles } from "../editor/blockHandles";
import { noteFormat } from "../editor/formatting";
import type { Section } from "../explorer/FileExplorer";
import { findPaper, zoteroPath } from "../explorer/Library";
import { showCodeFont } from "../ui/codeFont";
import { activePath, groups, type Layout } from "./layout";

export function useWorkspaceSettings({
  panes,
  panesRef,
  settingsOpen,
  setHovering,
  setSearchShown,
  setProblem,
  openNote,
}: {
  panes: Layout;
  panesRef: MutableRefObject<Layout>;
  settingsOpen: boolean;
  setHovering: (value: boolean) => void;
  setSearchShown: (value: boolean) => void;
  setProblem: (message: string | undefined) => void;
  openNote: (path: string, options?: { preview?: boolean; newPane?: boolean }) => void;
}) {
  const [layout, setLayout] = useState<ExplorerLayout | null>(null);
  // Mirrors `layout`, so menu events always change the latest layout.
  const layoutRef = useRef<ExplorerLayout | null>(null);

  /** The Typst notes shown as code (their raw text), not formatted: each note has its own switch. */
  const [codeNotes, setCodeNotes] = useState<ReadonlySet<string>>(new Set());
  /** Shows a Typst note as code, or formatted again (the active note's, if none is said). */
  function toggleCode(path = activePath(panesRef.current)) {
    if (!path || noteFormat(path) !== "typst") return;
    setCodeNotes((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  // Whether Typst notes are also shown as pages; mirrored in a ref for menu events.
  const [showPages, setShowPages] = useState(false);
  const showPagesRef = useRef(false);

  const [editorSettings, setEditorSettings] = useState<EditorSettings>({
    blockHandles: true,
    boardBackground: "plain",
  });

  /** Whether VS Code is on the computer (looked for again as Settings opens). */
  const [vsCodeFound, setVsCodeFound] = useState<boolean>();
  const vsCodeOffered = !!editorSettings.openInVsCode && !!vsCodeFound;

  useEffect(() => {
    api.vsCodeInstalled().then(setVsCodeFound, () => setVsCodeFound(false));
  }, [settingsOpen]);

  function showLayout(next: ExplorerLayout) {
    layoutRef.current = next;
    setLayout(next);
  }

  useEffect(() => {
    api.getExplorerLayout().then(showLayout, () => showLayout({ side: "left", mode: "pinned" }));
  }, []);

  function changeLayout(change: (current: ExplorerLayout) => ExplorerLayout) {
    if (!layoutRef.current) return;
    const next = change(layoutRef.current);
    showLayout(next);
    api.saveExplorerLayout(next).catch(console.error);
  }

  function applyEditorSettings(settings: EditorSettings) {
    setEditorSettings(settings);
    showBlockHandles(settings.blockHandles);
    showCodeFont(settings.codeFont);
  }

  useEffect(() => {
    api
      .getEditorSettings()
      .then(applyEditorSettings, () => applyEditorSettings({ blockHandles: true, boardBackground: "plain" }));
  }, []);

  function changeEditorSettings(settings: EditorSettings) {
    applyEditorSettings(settings);
    api
      .saveEditorSettings(settings)
      .catch((reason) => setProblem(`Couldn't save the settings: ${reason}`));
  }

  useEffect(() => {
    api.getShowPages().then(
      (show) => {
        showPagesRef.current = show;
        setShowPages(show);
      },
      () => {},
    );
  }, []);

  function toggleShowPages() {
    const show = !showPagesRef.current;
    showPagesRef.current = show;
    setShowPages(show);
    api.saveShowPages(show).catch(console.error);
  }

  /** Folds a sidebar section away, or opens it again. */
  const toggleSection = (section: Section) =>
    changeLayout((l) => {
      const collapsed = l.collapsed ?? { files: false, library: false };
      return {
        ...l,
        collapsed: { ...collapsed, [section]: !collapsed[section] },
      };
    });

  const togglePinned = () => {
    // Unpinned, it goes out of view until the mouse comes to its edge again, even with the mouse
    // still over it (on its button).
    setHovering(false);
    setSearchShown(false);
    changeLayout((l) => ({
      ...l,
      mode: l.mode === "pinned" ? "auto-hide" : "pinned",
    }));
  };

  const moveToOtherSide = () => changeLayout((l) => ({ ...l, side: l.side === "left" ? "right" : "left" }));

  /** Zotero papers' titles, by the path their PDFs are open with (for their tabs). */
  const [paperTitles, setPaperTitles] = useState<ReadonlyMap<string, string>>(new Map());
  // Zotero papers opened some other way (from a link, or open last time) are named by their titles too.
  const papersOpen = groups(panes)
    .flatMap((group) => group.tabs.flatMap((tab) => ("path" in tab ? [tab.path] : [])))
    .filter((path) => path.startsWith("zotero:"));
  const untitled = papersOpen.filter((path) => !paperTitles.has(path)).join("\n");
  useEffect(() => {
    if (!untitled) return;
    let current = true;
    for (const path of untitled.split("\n")) {
      findPaper(path.slice("zotero:".length)).then((paper) => {
        if (current && paper) setPaperTitles((titles) => new Map(titles).set(path, paper.title));
      });
    }
    return () => {
      current = false;
    };
  }, [untitled]);

  function openPaper(paper: api.ZoteroItem, newPane: boolean) {
    const path = zoteroPath(paper.id);
    setPaperTitles((titles) => new Map(titles).set(path, paper.title));
    openNote(path, { newPane });
  }

  return {
    layout,
    changeLayout,
    togglePinned,
    moveToOtherSide,
    toggleSection,
    codeNotes,
    toggleCode,
    showPages,
    toggleShowPages,
    editorSettings,
    changeEditorSettings,
    vsCodeFound,
    vsCodeOffered,
    paperTitles,
    openPaper,
  };
}
