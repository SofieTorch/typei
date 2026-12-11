// File, folder, link, delete, move/copy, relinking, and PDF export actions for a workspace,
// plus undo/redo via FileHistory and tree path helpers.

import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { FileEntry, NoteFormat, Workspace } from "../api";
import type { Autosave } from "../editor/autosave";
import { noteFormat } from "../editor/formatting";
import { forgetNoteHistory, moveNoteHistory } from "../editor/noteHistory";
import { type Moved, pdfsIn, relink, relinkPdfs } from "../explorer/relink";
import { followed, just, outermost, type Selection, without } from "../explorer/selection";
import { FileHistory } from "./fileHistory";
import { groups, type Layout, removePath, renamePath } from "./layout";

export const fileName = (path: string) => path.split("/").pop()!;
/** A note's name as the user types it: without folder or extension. */
export const nameOf = (path: string) => fileName(path).replace(/\.[^.]*$/, "");
export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** When a file in the explorer's list last changed. */
export function modifiedOf(entries: FileEntry[], path: string): number | undefined {
  for (const entry of entries) {
    if (entry.path === path) return entry.modified ?? undefined;
    if (entry.kind === "folder" && path.startsWith(`${entry.path}/`)) return modifiedOf(entry.children, path);
  }
  return undefined;
}

/** Every file's path (in folders too). */
export function filesIn(entries: FileEntry[]): string[] {
  return entries.flatMap((entry) => (entry.kind === "folder" ? filesIn(entry.children) : [entry.path]));
}

/** Every note in the workspace's files. */
export function notesIn(entries: FileEntry[]): string[] {
  return entries.flatMap((entry) =>
    entry.kind === "folder" ? notesIn(entry.children) : noteFormat(entry.path) ? [entry.path] : [],
  );
}

export function useFileActions({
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
}: {
  workspace: Workspace;
  autosave: Autosave;
  filesRef: MutableRefObject<FileEntry[]>;
  loadFiles: () => Promise<FileEntry[]>;
  openPathRef: MutableRefObject<string | undefined>;
  movedRef: MutableRefObject<((path: string) => string) | null>;
  setPanes: Dispatch<SetStateAction<Layout>>;
  openNote: (path: string, options?: { preview?: boolean; newPane?: boolean }) => void;
  closeNote: (path: string) => void;
  setSaves: Dispatch<SetStateAction<number>>;
  setProblem: Dispatch<SetStateAction<string | undefined>>;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
}) {
  const [fileHistory] = useState(() => new FileHistory());
  // A new note's name is ready to type over until it's saved or kept.
  const [renamingPath, setRenamingPath] = useState<string>();
  /** What the explorer scrolls to: a file or folder just made or renamed. */
  const [revealInExplorer, setRevealInExplorer] = useState<{ path: string }>();
  /**
   * Files and folders the user asked to delete, waiting for them to confirm (with how many files
   * are in the folders, and the one folder they're in, if it's one).
   */
  const [deleting, setDeleting] = useState<{
    paths: string[];
    files?: number;
    folder?: string;
  }>();

  /** The explorer's open folders (kept for the workspace), and the rows selected. */
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(new Set());
  const [selection, setSelection] = useState<Selection>(just(null));
  const selected = selection.lead;
  const setSelected = (path: string | null) => setSelection(just(path));

  function changeOpenFolders(change: (open: Set<string>) => void) {
    setOpenFolders((current) => {
      const next = new Set(current);
      change(next);
      api.saveOpenFolders([...next]).catch(() => {});
      return next;
    });
  }

  useEffect(() => {
    api.getOpenFolders().then(
      (open) => setOpenFolders((current) => (current.size ? current : new Set(open))),
      () => {},
    );
  }, []);

  /** Opens a folder and the folders it's in, to show something in it. */
  const showFolder = (folder: string) =>
    changeOpenFolders((open) => {
      for (let at = folder; at; at = parentOf(at)) open.add(at);
    });

  const isFolder = (path: string) => {
    const find = (entries: FileEntry[]): FileEntry | undefined => {
      for (const entry of entries) {
        if (entry.path === path) return entry;
        const inside = entry.kind === "folder" && path.startsWith(`${entry.path}/`) ? find(entry.children) : undefined;
        if (inside) return inside;
      }
    };
    return find(filesRef.current)?.kind === "folder";
  };

  /** Where new notes and folders go: the selected folder, or the selected file's, or the top. */
  const targetFolder = () => (selected === null ? "" : isFolder(selected) ? selected : parentOf(selected));
  const selectedRef = useRef(targetFolder);
  selectedRef.current = targetFolder;

  /**
   * A new note (Typst unless told), or a new board, opened to name it. Notes go in a folder (else
   * the one selected in the explorer); boards at the top.
   */
  async function newNote(format?: NoteFormat | "board", into?: string) {
    try {
      const folder = into ?? selectedRef.current();
      const path =
        format === "board"
          ? await api.createBoard()
          : folder
            ? await api.createNote(format, folder)
            : format
              ? await api.createNote(format)
              : await api.createNote();
      setProblem(undefined);
      if (parentOf(path)) showFolder(parentOf(path));
      setSelected(path);
      openNote(path, { preview: false });
      setRenamingPath(path);
      await loadFiles();
      fileHistory.record({
        description: `creating "${fileName(path)}"`,
        undo: async () => {
          await autosave.flush(); // anything typed in it counts, so it's kept
          await api.removeEmptyNote(path);
          forgetNoteHistory(path);
          setRenamingPath(undefined);
          closeNote(path);
          await loadFiles();
        },
        redo: async () => {
          await api.restoreEmptyNote(path);
          await loadFiles();
          openNote(path, { preview: false });
        },
      });
    } catch (error) {
      setProblem(`Couldn't create the ${format === "board" ? "board" : "note"}: ${error}`);
    }
  }

  /** Every PDF that may have links: the workspace's, and Zotero papers with annotations here. */
  async function pdfsWithLinks(listed: FileEntry[]) {
    const papers = await api.zoteroPapersWithAnnotations().catch(() => [] as string[]);
    return [...pdfsIn(listed), ...papers.map((id) => `zotero:${id}`)];
  }

  /**
   * After files or folders moved: open notes, their histories, open folders and the selection
   * follow them, and links to them (or in them) are changed.
   */
  async function followMoves(moves: Moved[]) {
    const after = (path: string) => {
      for (const { from, to } of moves) {
        if (path === from) return to;
        if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
      }
      return path;
    };
    const listed = await loadFiles();
    for (const note of notesIn(listed)) {
      const before = moves.reduce(
        (p, { from, to }) => (p === to || p.startsWith(`${to}/`) ? from + p.slice(to.length) : p),
        note,
      );
      if (before !== note) moveNoteHistory(before, note);
    }
    await relink(notesIn(listed), moves, [], filesIn(listed));
    await relinkPdfs(await pdfsWithLinks(listed), moves);
    // (Open PDFs read their links again.)
    setSaves((count) => count + 1);
    movedRef.current = after;
    setPanes((current) => {
      let next = current;
      for (const group of groups(current)) {
        for (const tab of group.tabs)
          if ("path" in tab && after(tab.path) !== tab.path) next = renamePath(next, tab.path, after(tab.path));
      }
      return next;
    });
    changeOpenFolders((open) => {
      const now = [...open].map(after);
      open.clear();
      for (const folder of now) open.add(folder);
    });
    setSelection((current) => followed(current, after));
  }

  /** Renames a note (or any file) on disk; its open editor, undo history and the links to it follow it. */
  async function renameFile(path: string, newName: string) {
    // Save what was typed first, or it would be saved under the old name afterwards.
    await autosave.flush();
    const newPath = await api.renameNote(path, newName);
    if (newPath !== path) {
      await followMoves([{ from: path, to: newPath }]);
      setRevealInExplorer({ path: newPath });
    }
    return newPath;
  }

  async function renameNote(path: string, newName: string) {
    const newPath = await renameFile(path, newName);
    setRenamingPath(undefined);
    fileHistory.record({
      description: `renaming "${fileName(path)}" to "${fileName(newPath)}"`,
      undo: () => renameFile(newPath, nameOf(path)).then(() => {}),
      redo: () => renameFile(path, nameOf(newPath)).then(() => {}),
    });
  }

  async function renameFolder(path: string, newName: string) {
    await autosave.flush();
    const newPath = await api.renameFolder(path, newName);
    setRenamingPath(undefined);
    if (newPath === path) return;
    await followMoves([{ from: path, to: newPath }]);
    setRevealInExplorer({ path: newPath });
  }

  /** A new folder in a folder (else the one selected), its name ready to type. */
  async function newFolder(into?: string) {
    try {
      const path = await api.createFolder(into ?? selectedRef.current());
      setProblem(undefined);
      if (parentOf(path)) showFolder(parentOf(path));
      await loadFiles();
      setSelected(path);
      setRenamingPath(path);
    } catch (error) {
      setProblem(`Couldn't create the folder: ${error}`);
    }
  }

  /** A new link file in a folder; `naming`, its name is ready to type. */
  async function newLink(folder: string, name: string, address: string, naming = false) {
    let path = await api.createLink(folder, name, address);
    setProblem(undefined);
    if (folder) showFolder(folder);
    await loadFiles();
    setSelected(path);
    if (naming) setRenamingPath(path);
    else setRevealInExplorer({ path });
    fileHistory.record({
      description: `creating "${fileName(path)}"`,
      undo: async () => {
        await api.deleteFile(path);
        setRenamingPath(undefined);
        await loadFiles();
      },
      redo: async () => {
        path = await api.createLink(folder, name, address);
        await loadFiles();
        setRevealInExplorer({ path });
      },
    });
  }

  /** A web address pasted in the explorer: a link file in the folder selected. */
  async function pasteLink(name: string, address: string) {
    try {
      await newLink(selectedRef.current(), name, address, true);
    } catch (reason) {
      setProblem(`Couldn't create the link: ${reason}`);
    }
  }

  /**
   * Moves files and folders, each into a folder; open notes, the selection and links follow. One
   * that can't go stays where it is: why is said in `problems`.
   */
  async function moveAll(items: { path: string; folder: string }[]) {
    await autosave.flush();
    const moves: Moved[] = [];
    const problems: string[] = [];
    for (const { path, folder } of items) {
      try {
        const to = await api.moveInto(path, folder);
        if (to !== path) moves.push({ from: path, to });
      } catch (reason) {
        problems.push(`Couldn't move “${fileName(path)}”: ${reason}`);
      }
    }
    if (moves.length) await followMoves(moves);
    return { moves, problems };
  }

  async function copyInto(paths: string[], folder: string) {
    const copies: Moved[] = [];
    const problems: string[] = [];
    try {
      await autosave.flush();
      for (const path of paths) {
        try {
          copies.push({ from: path, to: await api.copyInto(path, folder) });
        } catch (reason) {
          problems.push(`Couldn't copy “${fileName(path)}”: ${reason}`);
        }
      }
      setProblem(problems.length ? problems.join(" ") : undefined);
      if (!copies.length) return;
      if (folder) showFolder(folder);
      const listed = await loadFiles();
      await relink(notesIn(listed), [], copies, filesIn(listed));
      await relinkPdfs(await pdfsWithLinks(listed), [], copies);
    } catch (reason) {
      setProblem(`Couldn't copy “${fileName(paths[0])}”: ${reason}`);
    }
  }

  /** Moves (or copies) files and folders into a folder ("" for the top): one Undo takes a move back. */
  async function moveInto(paths: string[], folder: string, copy: boolean) {
    if (copy) return copyInto(paths, folder);
    try {
      const { moves, problems } = await moveAll(paths.map((path) => ({ path, folder })));
      setProblem(problems.length ? problems.join(" ") : undefined);
      if (!moves.length) return;
      if (folder) showFolder(folder);
      /** Moves them (back, or again): it fails, saying why, if any of them can't. */
      const step = async (items: { path: string; folder: string }[]) => {
        const { problems } = await moveAll(items);
        if (problems.length) throw problems.join(" ");
      };
      const what = moves.length === 1 ? `"${fileName(moves[0].from)}"` : `${moves.length} items`;
      fileHistory.record({
        description: `moving ${what} to ${folder ? `"${fileName(folder)}"` : "the top"}`,
        undo: () => step(moves.map(({ from, to }) => ({ path: to, folder: parentOf(from) }))),
        redo: () => step(moves.map(({ from }) => ({ path: from, folder }))),
      });
    } catch (reason) {
      setProblem(`Couldn't move “${fileName(paths[0])}”: ${reason}`);
    }
  }

  /** Deletes files, and folders with what's in them (to the system's Trash); notes open from them close. */
  async function deleteAll(paths: string[]) {
    setDeleting(undefined);
    const problems: string[] = [];
    const gone: string[] = [];
    // (As they are before: the files are listed again as they go.)
    const folders = paths.filter(isFolder);
    const notes = notesIn(filesRef.current);
    try {
      // What was typed is saved first, so the Trash has the notes as they were.
      await autosave.flush();
      for (const path of paths) {
        try {
          await (folders.includes(path) ? api.deleteFolder(path) : api.deleteFile(path));
          gone.push(path);
        } catch (reason) {
          problems.push(`Couldn't delete “${fileName(path)}”: ${reason}`);
        }
      }
    } catch (reason) {
      problems.push(`Couldn't delete “${fileName(paths[0])}”: ${reason}`);
    }
    const inside = (p: string) => gone.some((path) => p === path || p.startsWith(`${path}/`));
    for (const path of [...gone, ...notes.filter(inside)]) forgetNoteHistory(path);
    setPanes((current) => {
      let next = current;
      for (const group of groups(current))
        for (const tab of group.tabs)
          if ("path" in tab && inside(tab.path)) next = removePath(next, tab.path);
      return next;
    });
    if (gone.some((path) => folders.includes(path)))
      changeOpenFolders((open) => {
        for (const folder of [...open]) if (inside(folder)) open.delete(folder);
      });
    setSelection((current) => without(current, inside));
    setProblem(problems.length ? problems.join(" ") : undefined);
    await loadFiles();
  }

  /**
   * Delete (right-click, or the keyboard): asks first, once for all of them; only a single empty
   * folder just goes. What's in a selected folder goes with it.
   */
  async function askToDelete(selectedPaths: string[]) {
    const paths = outermost(selectedPaths);
    const [path] = paths;
    try {
      const counts = new Map<string, number>();
      for (const folder of paths.filter(isFolder)) {
        const count = await api.filesInFolder(folder);
        if (count) counts.set(folder, count);
      }
      if (paths.length === 1 && isFolder(path) && !counts.size) return await deleteAll(paths);
      const [only] = counts.keys();
      setDeleting({
        paths,
        files: counts.size ? [...counts.values()].reduce((sum, count) => sum + count, 0) : undefined,
        folder: counts.size === 1 ? fileName(only) : undefined,
      });
    } catch (reason) {
      setProblem(`Couldn't delete “${fileName(path)}”: ${reason}`);
    }
  }

  /** Makes sure a note exists, creating it if a link points to it but it isn't created yet. */
  async function ensureNote(path: string) {
    const exists = (entries: FileEntry[]): boolean =>
      entries.some((entry) => entry.path === path || (entry.kind === "folder" && exists(entry.children)));
    if (exists(filesRef.current)) return true;
    try {
      await api.createNoteAt(path);
      await loadFiles();
      return true;
    } catch (reason) {
      setProblem(`Couldn't create “${fileName(path)}”: ${reason}`);
      return false;
    }
  }

  /**
   * Exports a Typst note (the one shown, unless said) as a PDF, where the user chooses: the Save
   * dialog starts beside the note, with its name. What's typed counts, even if not saved yet.
   */
  async function exportPdf(path = openPathRef.current) {
    if (!path) return setProblem("Open a Typst note to export it as a PDF.");
    if (noteFormat(path) !== "typst") return setProblem("Only Typst notes can be exported as PDFs.");
    const destination = await api.pickPdfDestination(`${workspace.path}/${path.replace(/\.typ$/i, "")}.pdf`);
    if (!destination) return;
    try {
      await autosave.flush();
      await api.exportPdf(await api.readNote(path), path, destination);
      setProblem(undefined);
      setNotice(`Exported “${fileName(destination)}”.`);
    } catch (reason) {
      setProblem(`Couldn't export “${fileName(path)}”: ${reason}`);
    }
  }

  /** Undo or redo the latest file action, and say what it was. */
  async function stepFileHistory(kind: "undo" | "redo") {
    try {
      const action = await (kind === "undo" ? fileHistory.undo() : fileHistory.redo());
      if (action) setNotice(`${kind === "undo" ? "Undone" : "Redone"}: ${action.description}`);
    } catch (reason) {
      setProblem(`Couldn't ${kind}: ${reason}`);
    }
  }

  return {
    renamingPath,
    setRenamingPath,
    revealInExplorer,
    deleting,
    setDeleting,
    openFolders,
    changeOpenFolders,
    selection,
    setSelection,
    isFolder,
    newNote,
    newFolder,
    newLink,
    pasteLink,
    renameNote,
    renameFolder,
    moveInto,
    askToDelete,
    deleteAll,
    ensureNote,
    exportPdf,
    stepFileHistory,
  };
}
