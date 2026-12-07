// A CSV file's rows as the backend sends them (see src/workspace/tableData.ts), for fake backends.

/** The bytes for rows, as the backend sends them. */
export function encodeTable(rows: string[][]): ArrayBuffer {
  const ends: number[] = [];
  let at = 0;
  for (const row of rows) for (const cell of row) ends.push((at += cell.length));
  const text = new TextEncoder().encode(rows.flat().join(""));
  const numbers = [rows.length, ...rows.map((row) => row.length), ...ends];
  const bytes = new Uint8Array(numbers.length * 4 + text.byteLength);
  const view = new DataView(bytes.buffer);
  numbers.forEach((n, i) => view.setUint32(i * 4, n, true));
  bytes.set(text, numbers.length * 4);
  return bytes.buffer;
}
