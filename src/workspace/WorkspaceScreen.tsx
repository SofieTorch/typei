import {
  mdiCodeTags,
  mdiFileDocumentMultipleOutline,
  mdiMicrosoftVisualStudioCode,
} from "@mdi/js";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { FileEntry, FileOrder, Workspace } from "../api";
import { BoardView } from "../board/BoardView";
import { createAutosave } from "../editor/autosave";
import { zoteroChanged } from "../editor/citations";
import { noteFormat } from "../editor/formatting";
import { setImageProblemReporter } from "../editor/images";
import { redrawBlocksReadingFiles } from "../editor/mathsPictures";
import {
  forgetZoteroPapers,
  type LinkTarget,
  setLinkCopiedReporter,
  setLinkStyle,
  setNoteLinkOpener,
  setWorkspaceNotes,
} from "../editor/noteLinks";
import { NotePane } from "../editor/NotePane";
import { FileExplorer } from "../explorer/FileExplorer";
import { isLinkFile, opensInBrowser } from "../explorer/links";
import type { Match } from "../explorer/searchWorkspace";
import { clearWorkspaceCaches } from "./sessionCaches";
import { NotebookView } from "../notebook/NotebookView";
import { isMac } from "../ui/platform";
import { CommandPalette } from "./CommandPalette";
import { ConfirmDelete } from "./ConfirmDelete";
import { DataView } from "./DataView";
import { GraphView } from "./GraphView";
import { ImageView } from "./ImageView";
import {
  activeFile,
  activePath,
  closeGroup,
  closeTab,
  emptyLayout,
  findTab,
  groups,
  isImageFile,
  keepTab,
  type Layout,
  openTab,
  placeTab,
  removePath,
  split,
  tabFor,
} from "./layout";
import { jumpedFrom, placeOf } from "./navigation";
import { Panes } from "./Panes";
import { type FindAt, PdfView } from "./PdfView";
import { SettingsDialog } from "./SettingsDialog";
import { TextView } from "./TextView";
import { fileName, modifiedOf, nameOf, useFileActions } from "./useFileActions";
import { useNavigationTrails } from "./useNavigationTrails";
import { useWorkspaceSettings } from "./useWorkspaceSettings";
import { buildCommands, readerTookIt, showSuggestions, undoOrRedo } from "./workspaceCommands";

const SAVE_PROBLEM = "Couldn't save the note:";

export function WorkspaceScreen({ workspace }: { workspace: Workspace }) {
  const [hovering, setHovering] = useState(false);
  const [files, setFiles] = useState<FileEntry[] | null>(null);
  const [filesError, setFilesError] = useState<string>();
  const filesRef = useRef<FileEntry[]>([]);
  /** The panes and their tabs; the active pane's note is highlighted in the explorer. */
  const [panes, setPanes] = useState<Layout>(emptyLayout);
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const openPath = activePath(panes);
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;
  // The note last shown, even while the graph's pane is the active one.
  const lastNoteRef = useRef<string>(undefined);
  if (openPath) lastNoteRef.current = openPath;
  const lastNote = lastNoteRef.current;

  /**
   * Opens a note (or a PDF, in the reader) in the active pane, or shows it where it's open already.
   * By default in a preview tab (the next file opened replaces it); `newPane` opens it beside the
   * active pane (⌘-click).
   */
  const openNote = (path: string, { preview = true, newPane = false } = {}) =>
    setPanes((current) => {
      const tab = { ...tabFor(path), preview };
      return newPane
        ? placeTab(current, tab, { group: current.active, side: "right" })
        : openTab(current, tab);
    });
  /** A note typed in is kept: its preview tab becomes an ordinary one. */
  const keepNote = (path: string) => setPanes((current) => keepTab(current, tabFor(path)));
  const closeNote = (path: string) => setPanes((current) => removePath(current, path));

  const [problem, setProblem] = useState<string>();
  /** A short message about what Undo or Redo just did. */
  const [notice, setNotice] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The palette, when open: what was typed at first ("" for notes, ">" for commands). */
  const [palette, setPalette] = useState<string>();
  /** A match to select in a note, once it's open (a new object each time, to select it again). */
  const [reveal, setReveal] = useState<api.TextMatch>();
  /** Where a note or PDF just opened goes: a part of it, or a match of a text found in it. */
  const [goTo, setGoTo] = useState<{ path: string; part?: string; find?: FindAt }>();
  /** The search of the whole workspace (⌘⇧F): whether it's open, and the times it was asked for. */
  const [search, setSearch] = useState({ open: false, focus: 0 });
  /** A hidden sidebar comes out for ⌘⇧F, until a match is opened or the mouse leaves it. */
  const [searchShown, setSearchShown] = useState(false);
  const openSearch = () => {
    setSearch((current) => ({ open: true, focus: current.focus + 1 }));
    setSearchShown(true);
  };

  /** Notes found to have mistakes (only notes opened in this session are known). */
  const [withMistakes, setWithMistakes] = useState<ReadonlySet<string>>(new Set());
  function noteMistakes(path: string, hasMistakes: boolean) {
    setWithMistakes((current) => {
      if (current.has(path) === hasMistakes) return current;
      const next = new Set(current);
      if (hasMistakes) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  /** Counts saves, for the graph to look at the links again. */
  const [saves, setSaves] = useState(0);
  const [autosave] = useState(() =>
    createAutosave({
      onSaved: () => {
        setProblem((p) => (p?.startsWith(SAVE_PROBLEM) ? undefined : p));
        setSaves((count) => count + 1);
      },
      onFailed: (reason) => setProblem(`${SAVE_PROBLEM} ${reason}`),
    }),
  );
  useEffect(() => () => autosave.dispose(), [autosave]);

  // What was just typed is saved first, so it's found too.
  const searchText = useCallback(
    async (query: string) => {
      await autosave.flush();
      return api.searchNotes(query);
    },
    [autosave],
  );

  // Notes' undo histories and workspace caches only last while the workspace is open.
  useEffect(() => () => clearWorkspaceCaches(), []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function loadFiles() {
    try {
      const listed = await api.listFiles();
      setFiles(listed);
      filesRef.current = listed;
      setFilesError(undefined);
      return listed;
    } catch (error) {
      setFilesError(String(error));
      return filesRef.current;
    }
  }

  useEffect(() => {
    loadFiles();
    // Files made, renamed or deleted outside the app show up (or go) by themselves.
    // (A file a drawn block reads, like a CSV file, may have changed: those blocks are drawn again.)
    const unlisten = api.onFilesChanged(() => {
      loadFiles();
      redrawBlocksReadingFiles();
    });
    // In an Obsidian vault, [[ writes wikilinks.
    api.usesWikilinks().then(setLinkStyle, () => setLinkStyle(false));
    return () => {
      unlisten.then((stop) => stop());
      setLinkStyle(false);
    };
  }, []);

  // Notes for the editor's [[ list, and what clicking a link to a note does.
  useEffect(() => {
    filesRef.current = files ?? [];
    setWorkspaceNotes(files ?? []);
  }, [files]);

  // (Zotero's papers, for the [[ and @ lists, are read again once Zotero changes, and the papers
  // cited brought up to date.)
  useEffect(() => {
    const unlisten = api.onZoteroChanged(() => {
      forgetZoteroPapers();
      zoteroChanged();
    });
    return () => {
      unlisten.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, []);

  const settings = useWorkspaceSettings({
    panes,
    panesRef,
    settingsOpen,
    setHovering,
    setSearchShown,
    setProblem,
    openNote,
  });

  const { movedRef, navigate, stepLabel } = useNavigationTrails({
    panes,
    panesRef,
    setPanes,
    files,
    paperTitles: settings.paperTitles,
  });

  const actions = useFileActions({
    workspace,
    autosave,
    filesRef,
    loadFiles,
    openPathRef,
    movedRef,
    setPanes,
    openNote,
    closeNote,
    setSaves,
    setProblem,
    setNotice,
  });

  /** Opens a file the app doesn't show: a link file's address in the browser, others in their own app. */
  const openOutside = (path: string) => (isLinkFile(path) ? api.openLink(path) : api.openFile(path));

  /** Opens a file, a folder or ("") the whole workspace in VS Code. */
  function openInVsCode(path: string) {
    api.openInVsCode(path).then(
      () => setProblem(undefined),
      (reason) =>
        setProblem(`Couldn't open “${path ? fileName(path) : workspace.name}” in VS Code: ${reason}`),
    );
  }

  /** A file clicked in the explorer. */
  function openFromExplorer(path: string, newPane: boolean) {
    if (!opensInBrowser(path)) return openNote(path, { newPane });
    openOutside(path).then(
      () => setProblem(undefined),
      (reason) => setProblem(`Couldn't open “${fileName(path)}”: ${reason}`),
    );
  }

  /**
   * Follows a link: a note opens (created first if it doesn't exist yet, like in Obsidian), and so
   * does a PDF, in the reader; other files open in their own app, websites in the browser. With
   * ⌘ (`newPane`), the note or PDF opens in a new pane beside the one the link is in.
   */
  async function followLink(target: LinkTarget, newPane: boolean) {
    try {
      if ("url" in target) return await api.openUrl(target.url);
      const { path } = target;
      const exists = (entries: FileEntry[]): boolean =>
        entries.some((entry) => entry.path === path || (entry.kind === "folder" && exists(entry.children)));
      const inApp =
        noteFormat(path) ||
        /\.(pdf|canvas|ipynb)$/i.test(path) ||
        isImageFile(path) ||
        path.startsWith("zotero:");
      if (!inApp) return await openOutside(path);
      if (path.startsWith("zotero:")) {
        // (A Zotero paper: its PDF opens from Zotero, which says if it can't.)
      } else if (noteFormat(path)) {
        if (!(await actions.ensureNote(path))) return;
      } else if (!exists(filesRef.current)) {
        return setProblem(`“${fileName(path)}” isn't in the workspace.`);
      }
      // (To a part of the file shown already: where you were in it is a step back.)
      if (
        target.part &&
        !newPane &&
        groups(panesRef.current).some((g) => {
          const t = g.tabs[g.active];
          return t && "path" in t && t.path === path;
        })
      )
        jumpedFrom(path, placeOf(path));
      openNote(path, { newPane });
      if (target.part) setGoTo({ path, part: target.part });
    } catch (reason) {
      setProblem(`Couldn't open the link: ${reason}`);
    }
  }

  /** The graph view, as a tab in the active pane (or shown where it's open already). */
  const openGraph = () => setPanes((current) => openTab(current, { kind: "graph" }));

  /** A note chosen in the graph opens beside it, in another pane if there's one, so the graph stays. */
  async function openFromGraph(path: string, graphPane: string) {
    // (A note not created yet is made; a PDF opens in the reader.)
    const tab = { ...tabFor(path), preview: true };
    if (tab.kind === "note" && !(await actions.ensureNote(path))) return;
    setPanes((current) => {
      if (findTab(current, tab)) return openTab(current, tab);
      const other = groups(current).find((group) => group.id !== graphPane);
      return other ? openTab(current, tab, other.id) : split(current, graphPane, "right", tab);
    });
  }

  /**
   * Opens a file beside a pane (what a board's card shows, a PDF's note), so that pane stays in
   * view: in the pane next to it (or a new one at its right), at a part. With ⌘, in a new pane.
   */
  function openBeside(path: string, part: string | undefined, newPane: boolean, boardPane: string) {
    const tab = { ...tabFor(path), preview: true };
    setPanes((current) => {
      if (newPane) return placeTab(current, tab, { group: boardPane, side: "right" });
      if (findTab(current, tab)) return openTab(current, tab);
      const other = groups(current).find((group) => group.id !== boardPane);
      return other ? openTab(current, tab, other.id) : split(current, boardPane, "right", tab);
    });
    if (part) setGoTo({ path, part });
  }

  const closeActivePane = () => setPanes((current) => closeGroup(current, current.active));

  function closeActiveTab() {
    setPanes((current) => {
      const group = groups(current).find((g) => g.id === current.active);
      return group && group.tabs.length ? closeTab(current, group.id, group.active) : current;
    });
  }

  /** ⌘W: closes the shown tab; with no tab open anywhere, the window (the app quits). */
  function closeTabOrWindow() {
    if (groups(panesRef.current).some((group) => group.tabs.length)) closeActiveTab();
    else api.closeWindow().catch(() => {});
  }

  // Keep global listeners wired to the latest handlers without tearing them down on every render.
  const latestRef = useRef({
    followLink,
    newNote: actions.newNote,
    exportPdf: actions.exportPdf,
    stepFileHistory: actions.stepFileHistory,
    togglePinned: settings.togglePinned,
    moveToOtherSide: settings.moveToOtherSide,
    toggleShowPages: settings.toggleShowPages,
    toggleCode: settings.toggleCode,
    openGraph,
    closeActivePane,
    closeTabOrWindow,
  });
  latestRef.current = {
    followLink,
    newNote: actions.newNote,
    exportPdf: actions.exportPdf,
    stepFileHistory: actions.stepFileHistory,
    togglePinned: settings.togglePinned,
    moveToOtherSide: settings.moveToOtherSide,
    toggleShowPages: settings.toggleShowPages,
    toggleCode: settings.toggleCode,
    openGraph,
    closeActivePane,
    closeTabOrWindow,
  };

  useEffect(() => {
    setNoteLinkOpener((target, newPane) => latestRef.current.followLink(target, newPane));
    setLinkCopiedReporter(setNotice);
    setImageProblemReporter(setProblem);
    return () => {
      setNoteLinkOpener(null);
      setLinkCopiedReporter(null);
    };
  }, []);

  // ⌘⇧F (Ctrl+Shift+F elsewhere): search the whole workspace, in the sidebar.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      openSearch();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // ⌘Z / ⌘⇧Z (Ctrl on Windows and Linux) outside the editor and text fields: file actions.
  // The editor handles its own shortcut first, so typing is never undone from here.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey) return;
      if (!(isMac ? event.metaKey : event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const isRedo = (key === "z" && event.shiftKey) || (!isMac && key === "y");
      if (key !== "z" && !isRedo) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      const kind = isRedo ? "redo" : "undo";
      if (!readerTookIt(kind)) latestRef.current.stepFileHistory(kind);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const unlisten = api.onMenuAction((action) => {
      const h = latestRef.current;
      if (action === "new-note") h.newNote();
      if (action === "new-markdown-note") h.newNote("markdown");
      if (action === "new-board") h.newNote("board");
      if (action === "toggle-explorer-pinned") h.togglePinned();
      if (action === "move-explorer-to-other-side") h.moveToOtherSide();
      // (A Markdown note has no pages: it would be switched unseen.)
      if (action === "toggle-pages" && noteFormat(activePath(panesRef.current) ?? "") !== "markdown") h.toggleShowPages();
      if (action === "toggle-code") h.toggleCode();
      if (action === "undo" || action === "redo") undoOrRedo(action, h.stepFileHistory);
      if (action === "show-suggestions") showSuggestions();
      if (action === "open-settings") setSettingsOpen(true);
      if (action === "go-to-file") setPalette("");
      if (action === "command-palette") setPalette(">");
      if (action === "graph-view") h.openGraph();
      if (action === "close-pane") h.closeActivePane();
      if (action === "close-tab") h.closeTabOrWindow();
      if (action === "export-pdf") h.exportPdf();
    });
    return () => {
      unlisten.then((stopListening) => stopListening());
    };
  }, []);

  // Don't show anything until we know where the explorer goes, so it doesn't jump.
  const { layout } = settings;
  if (!layout) return null;

  const pinned = layout.mode === "pinned";
  const explorerProps = {
    layout,
    files,
    error: filesError,
    highlightedPath: activeFile(panes),
    withMistakes,
    onOpen: openFromExplorer,
    onOpenInVsCode: settings.vsCodeOffered ? openInVsCode : undefined,
    renaming: actions.renamingPath
      ? {
          path: actions.renamingPath,
          onRename: (newName: string) =>
            actions.isFolder(actions.renamingPath!)
              ? actions.renameFolder(actions.renamingPath!, newName)
              : actions.renameNote(actions.renamingPath!, newName),
          onCancel: () => actions.setRenamingPath(undefined),
        }
      : undefined,
    onTogglePinned: settings.togglePinned,
    onNewNote: (folder?: string) => actions.newNote(undefined, folder),
    onNewFolder: actions.newFolder,
    onNewLink: actions.newLink,
    onPasteLink: actions.pasteLink,
    onStartRenaming: actions.setRenamingPath,
    onDelete: actions.askToDelete,
    openFolders: actions.openFolders,
    onToggleFolder: (path: string) =>
      actions.changeOpenFolders((open) => {
        if (!open.delete(path)) open.add(path);
      }),
    onCollapseAll: () => actions.changeOpenFolders((open) => open.clear()),
    selection: actions.selection,
    onSelection: actions.setSelection,
    reveal: actions.revealInExplorer,
    onMove: actions.moveInto,
    workspaceName: workspace.name,
    onOrder: (order: FileOrder) => settings.changeLayout((l) => ({ ...l, order })),
    onToggleSection: settings.toggleSection,
    onOpenPaper: settings.openPaper,
    search: {
      ...search,
      onOpen: openSearch,
      onClose: () => {
        setSearch((current) => ({ ...current, open: false }));
        setSearchShown(false);
      },
      onOpenMatch: (path: string, query: string, match: Match, newPane: boolean) => {
        setSearchShown(false);
        openNote(path, { newPane });
        // (A notebook's match: its cell.)
        if (match.cell !== undefined) return setGoTo({ path, part: `cell=${match.cell}` });
        setGoTo({
          path,
          find: {
            query,
            nth: match.nth,
            ...(match.page === undefined ? {} : { page: match.page }),
          },
        });
      },
    },
  };

  const commands = buildCommands({
    layout,
    panes,
    openPath,
    showPages: settings.showPages,
    codeNotes: settings.codeNotes,
    editorSettings: settings.editorSettings,
    openSettings: () => setSettingsOpen(true),
    changeEditorSettings: settings.changeEditorSettings,
    newNote: actions.newNote,
    openSearch,
    exportPdf: actions.exportPdf,
    toggleShowPages: settings.toggleShowPages,
    toggleCode: settings.toggleCode,
    togglePinned: settings.togglePinned,
    moveToOtherSide: settings.moveToOtherSide,
    openGraph,
    closeActiveTab,
    closeActivePane,
  });

  return (
    <div className="flex h-full flex-col bg-white">
      <div className={`relative flex min-h-0 flex-1 ${layout.side === "right" ? "flex-row-reverse" : ""}`}>
        {/* (The same panel pinned or floating, so it slides out when it's unpinned, and keeps its
            open folders and where it's scrolled.) */}
        <div
          aria-label={pinned ? undefined : "Show file explorer"}
          data-side={layout.side}
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => {
            setHovering(false);
            setSearchShown(false);
          }}
          // Floating, on the left it lies over the panes' edge, taking no room of its own (nothing's
          // there but the tabs' padding); on the right it keeps its own, off the panes' scrollbars.
          className={
            pinned
              ? "h-full shrink-0"
              : `z-10 h-full w-2 shrink-0 ${layout.side === "left" ? "absolute inset-y-0 left-0" : "relative"}`
          }
        >
          {/* Stays out while a new note is being named, so the name field doesn't vanish. */}
          <FileExplorer
            {...explorerProps}
            floating={!pinned}
            visible={pinned || hovering || !!actions.renamingPath || searchShown}
          />
        </div>
        <main className="relative min-w-0 flex-1 overflow-hidden">
          <Panes
            layout={panes}
            onChange={setPanes}
            // (With the sidebar on the left, the window's buttons are on it, or hidden with it.)
            roomForWindowButtons={layout.side === "right"}
            // (On Linux: unless the sidebar is pinned there, in the top right corner.)
            windowButtonsHere={!(pinned && layout.side === "right")}
            navigation={(group) => ({
              back: stepLabel(group.id, "back"),
              forward: stepLabel(group.id, "forward"),
              go: (direction) => navigate(direction, group.id),
            })}
            tabMenu={(tab) => [
              ...(tab.kind === "note" && noteFormat(tab.path) === "typst"
                ? [
                    {
                      label: settings.showPages ? "Hide Preview" : "Show Preview",
                      icon: mdiFileDocumentMultipleOutline,
                      run: settings.toggleShowPages,
                    },
                    {
                      label: settings.codeNotes.has(tab.path) ? "Show Formatted" : "Show Code",
                      icon: mdiCodeTags,
                      run: () => settings.toggleCode(tab.path),
                    },
                  ]
                : []),
              // (Not for the graph, or a Zotero paper: they aren't files in the workspace.)
              ...(settings.vsCodeOffered && "path" in tab && !tab.path.startsWith("zotero:")
                ? [
                    {
                      label: "Open in VS Code",
                      icon: mdiMicrosoftVisualStudioCode,
                      run: () => openInVsCode(tab.path),
                    },
                  ]
                : []),
            ]}
            label={(tab) =>
              tab.kind === "graph"
                ? "Graph"
                : tab.kind === "pdf"
                  ? (settings.paperTitles.get(tab.path) ?? fileName(tab.path))
                  : tab.kind === "image" || tab.kind === "data" || tab.kind === "text"
                    ? fileName(tab.path)
                    : nameOf(tab.path)
            }
            title={(tab) =>
              tab.kind === "graph" ? "Graph" : (settings.paperTitles.get(tab.path) ?? tab.path)
            }
            content={(tab, group) =>
              tab.kind === "board" ? (
                <BoardView
                  key={tab.path}
                  path={tab.path}
                  autosave={autosave}
                  version={saves}
                  background={settings.editorSettings.boardBackground}
                  onEdited={keepNote}
                  onOpen={(path, part, newPane) => openBeside(path, part, newPane, group.id)}
                />
              ) : tab.kind === "pdf" ? (
                <PdfView
                  key={tab.path}
                  path={tab.path}
                  goTo={goTo?.path === tab.path ? goTo : undefined}
                  version={saves}
                  onOpenNote={(note, part) => openBeside(note, part, false, group.id)}
                />
              ) : tab.kind === "image" ? (
                <ImageView key={tab.path} path={tab.path} version={saves} />
              ) : tab.kind === "data" ? (
                <DataView
                  key={tab.path}
                  path={tab.path}
                  autosave={autosave}
                  modified={modifiedOf(files ?? [], tab.path)}
                />
              ) : tab.kind === "text" ? (
                <TextView key={tab.path} path={tab.path} autosave={autosave} onEdited={keepNote} />
              ) : tab.kind === "notebook" ? (
                <NotebookView
                  key={tab.path}
                  path={tab.path}
                  goTo={goTo?.path === tab.path ? goTo : undefined}
                  version={saves}
                />
              ) : tab.kind === "graph" ? (
                <GraphView
                  files={files ?? []}
                  activePath={lastNote}
                  version={saves}
                  onOpen={(path) => openFromGraph(path, group.id)}
                />
              ) : (
                <NotePane
                  key={tab.path}
                  path={tab.path}
                  autosave={autosave}
                  showPages={settings.showPages}
                  showCode={settings.codeNotes.has(tab.path)}
                  onHidePages={settings.toggleShowPages}
                  onExportPdf={() => actions.exportPdf(tab.path)}
                  reveal={reveal?.path === tab.path ? reveal : undefined}
                  goTo={goTo?.path === tab.path ? goTo : undefined}
                  onEdited={keepNote}
                  onMissingPart={(path, part) => setProblem(`Couldn't find “${part}” in ${fileName(path)}.`)}
                  onWentTo={(done) => setGoTo((current) => (current === done ? undefined : current))}
                  onMistakes={noteMistakes}
                />
              )
            }
            empty={
              <p className="flex h-full items-center justify-center px-6 text-center text-sm text-neutral-400">
                Open a note from the explorer, or create one with {isMac ? "⌘N" : "Ctrl+N"}.
              </p>
            }
          />
          {notice && !problem && (
            <p
              role="status"
              className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-white px-4 py-2 text-sm text-neutral-700 shadow-[0_2px_12px_rgba(0,0,0,0.08)]"
            >
              {notice}
            </p>
          )}
          {problem && (
            <p
              role="alert"
              className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-white px-4 py-2 text-sm text-red-600 shadow-[0_2px_12px_rgba(0,0,0,0.08)]"
            >
              {problem}
            </p>
          )}
        </main>
      </div>
      {palette !== undefined && (
        <CommandPalette
          initial={palette}
          files={files ?? []}
          commands={commands}
          onOpenFile={(path) => openFromExplorer(path, false)}
          onOpenPaper={(paper) => settings.openPaper(paper, false)}
          searchText={searchText}
          onOpenMatch={(match) => {
            openNote(match.path);
            setReveal({ ...match });
          }}
          onOpenPdfMatch={(path, query, match, paper) => {
            if (paper) settings.openPaper(paper, false);
            else openNote(path);
            setGoTo({ path, find: { query, nth: match.nth, page: match.page } });
          }}
          onClose={() => setPalette(undefined)}
        />
      )}
      {actions.deleting && (
        <ConfirmDelete
          name={
            actions.deleting.paths.length === 1
              ? fileName(actions.deleting.paths[0])
              : actions.deleting.paths.length
          }
          files={actions.deleting.files}
          folder={actions.deleting.paths.length === 1 ? undefined : actions.deleting.folder}
          onDelete={() => actions.deleteAll(actions.deleting!.paths)}
          onCancel={() => actions.setDeleting(undefined)}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          settings={settings.editorSettings}
          onChange={settings.changeEditorSettings}
          vsCodeFound={settings.vsCodeFound}
          sidebarSide={layout.side}
          onSidebarSideChange={(side) => settings.changeLayout((l) => ({ ...l, side }))}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
