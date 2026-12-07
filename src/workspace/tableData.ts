// A CSV file's rows as they arrive from the backend (see data::read_table in src-tauri/src/data.rs):
// little-endian 32-bit numbers (how many rows, how many cells each row has, where each cell ends
// in the text, in UTF-16 code units), then all the cells' text in UTF-8. The text is decoded once;
// a cell is only cut out of it when it's needed (shown, or sorted by), so a big file is quick.

export type TableData = {
  /** How many rows, the header (row 0) included. */
  rows: number;
  /** How many columns: as many as the longest row has cells. */
  columns: number;
  /** A cell's text ("" past the end of its row). */
  cell: (row: number, column: number) => string;
};

export function decodeTable(buffer: ArrayBuffer): TableData {
  const view = new DataView(buffer);
  const number = (i: number) => view.getUint32(i * 4, true);
  const rows = number(0);
  // Where each row's cells start among all the cells, and how many it has.
  const firstCell = new Uint32Array(rows + 1);
  let columns = 0;
  for (let row = 0; row < rows; row++) {
    const length = number(1 + row);
    firstCell[row + 1] = firstCell[row] + length;
    if (length > columns) columns = length;
  }
  const cells = firstCell[rows];
  const ends = new Uint32Array(cells);
  for (let i = 0; i < cells; i++) ends[i] = number(1 + rows + i);
  const text = new TextDecoder().decode(new Uint8Array(buffer, (1 + rows + cells) * 4));
  return {
    rows,
    columns,
    cell(row, column) {
      if (row < 0 || row >= rows || column >= firstCell[row + 1] - firstCell[row]) return "";
      const i = firstCell[row] + column;
      return text.slice(i === 0 ? 0 : ends[i - 1], ends[i]);
    },
  };
}
