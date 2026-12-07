// A data file (CSV, JSON, YAML…) dragged from the explorer onto a Typst note writes the code that
// reads it where it's dropped, on lines of its own, instead of opening the file (see
// tests/data-viewer.test.tsx). A CSV file gets a table showing it too, of the columns it has
// (read first, so they're named in the code).

import { EditorView } from "@codemirror/view";
import * as api from "../api";
import { DRAGGED_PATH } from "../explorer/FileTree";
import { isDataFile } from "../workspace/layout";
import { decodeTable } from "../workspace/tableData";
import { type CsvShape, dropCode, readCall } from "./dataCode";
import { notePath } from "./noteLinks";

/** The one data file being dragged from the explorer, if that's what's dragged. */
function draggedDataFile(event: DragEvent) {
  const dragged = event.dataTransfer?.getData(DRAGGED_PATH);
  if (!dragged) return null;
  try {
    const paths = JSON.parse(dragged) as string[];
    return paths.length === 1 && isDataFile(paths[0]) ? paths[0] : null;
  } catch {
    return null;
  }
}

/** A CSV file's names and how many rows it has, or null if Typst can't read it. */
async function shapeOf(file: string): Promise<CsvShape | null> {
  try {
    const table = decodeTable(await api.readTableData(file));
    if (table.rows === 0) return null;
    return { header: Array.from({ length: table.columns }, (_, column) => table.cell(0, column)), rows: table.rows - 1 };
  } catch {
    return null;
  }
}

export function dataDrops() {
  return EditorView.domEventHandlers({
    dragover(event) {
      if (!event.dataTransfer?.types.includes(DRAGGED_PATH)) return false;
      event.preventDefault();
      return false;
    },
    drop(event, view) {
      const file = draggedDataFile(event);
      if (!file) return false;
      event.preventDefault();
      // (The pane it's in would open the file otherwise.)
      event.stopPropagation();
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
      const dropped = view.state.doc;
      const isCsv = readCall(file, null).startsWith("csv(");
      void (isCsv ? shapeOf(file) : Promise.resolve(null)).then((shape) => {
        // (The note may have changed while the file was read: then it goes where that line is now, or at the end.)
        const doc = view.state.doc;
        const line = doc.lineAt(doc === dropped ? at : Math.min(at, doc.length));
        const code = dropCode(file, view.state.facet(notePath) || null, shape);
        // On lines of its own: after the line it's dropped on (on it, if it's empty), ending the
        // note with a line break if it's the last.
        const last = line.number === doc.lines;
        const insert = `${line.length ? "\n" : ""}${code}${last ? "\n" : ""}`;
        const from = line.to;
        view.dispatch({
          changes: { from, insert },
          selection: { anchor: from + insert.length },
          userEvent: "input.drop",
          scrollIntoView: true,
        });
        view.focus();
      });
      return true;
    },
  });
}
