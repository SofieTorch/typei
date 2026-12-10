import { mdiDockRight, mdiFilePlusOutline, mdiFolderPlusOutline, mdiLinkPlus, mdiMicrosoftVisualStudioCode, mdiPencilOutline, mdiTrashCanOutline } from "@mdi/js";
import { Menu } from "../ui/Menu";

type Props = {
  /** Where it was opened (the mouse), in the window. */
  at: { x: number; y: number };
  /** What was right-clicked: a file, a folder, or the empty space below the files. */
  on: "file" | "folder" | "space";
  /** How many items it's about, when it's several selected ones: they can only be deleted. */
  items?: number;
  /** Opens the file in a new pane, if the app opens such files. */
  onOpenInNewPane?: () => void;
  /** Opens it in VS Code (the empty space: the whole workspace), if that's offered. */
  onOpenInVsCode?: () => void;
  onNewNote: () => void;
  onNewFolder: () => void;
  onNewLink: () => void;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
};

/** The right-click menu of a file, a folder (new notes, folders and links go in it), or the empty space (they go at the top). */
export function FileMenu({ at, on, items, onOpenInNewPane, onOpenInVsCode, onNewNote, onNewFolder, onNewLink, onRename, onDelete, onClose }: Props) {
  const making = [
    { label: "New note", icon: mdiFilePlusOutline, run: onNewNote },
    { label: "New folder", icon: mdiFolderPlusOutline, run: onNewFolder },
    { label: "New link", icon: mdiLinkPlus, run: onNewLink },
  ];
  const opening = onOpenInNewPane ? [{ label: "Open in new pane", icon: mdiDockRight, run: onOpenInNewPane }] : [];
  const vsCode = onOpenInVsCode ? [{ label: "Open in VS Code", icon: mdiMicrosoftVisualStudioCode, run: onOpenInVsCode }] : [];
  const changing = [
    { label: "Rename", icon: mdiPencilOutline, run: onRename },
    { label: items ? `Delete ${items} ${items === 1 ? "item" : "items"}` : "Delete", icon: mdiTrashCanOutline, danger: true, run: onDelete },
  ];
  return (
    <Menu
      label={items ? "Selection" : on === "folder" ? "Folder" : on === "file" ? "File" : "Files"}
      at={at}
      onClose={onClose}
      items={
        items
          ? changing.slice(-1)
          : on === "file"
            ? [...opening, ...vsCode, ...changing]
            : on === "folder"
              ? [...making, ...vsCode, ...changing]
              : [...making, ...vsCode]
      }
    />
  );
}
