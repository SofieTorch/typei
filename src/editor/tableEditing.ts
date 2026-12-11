// Which tables are typed in a note, so their picture's toolbar can change them (tableToolbar.tsx):
// those the backend reads. Kept here, so the note can be drawn without waiting.

import * as api from "../api";
import { registerWorkspaceCache } from "../workspace/sessionCaches";

type Read = api.TableCells | { error: string };

// What each table's cells were read as, so they're only read once per version of the table (bounded LRU).
const MAX_READS = 200;
const reads = new Map<string, Read>();
const reading = new Map<string, Promise<Read>>();
const readListeners = new Set<() => void>();

/** Reads a table's cells (once per version of it). */
export function readCells(source: string): Promise<Read> {
  const done = reads.get(source);
  if (done) {
    reads.delete(source);
    reads.set(source, done);
    return Promise.resolve(done);
  }
  let read = reading.get(source);
  if (!read) {
    read = api.readTable(source).then(
      (cells): Read => cells,
      (reason): Read => ({ error: String(reason) }),
    );
    reading.set(source, read);
    read.then((result) => {
      reads.delete(source);
      reads.set(source, result);
      while (reads.size > MAX_READS) {
        const oldest = reads.keys().next().value;
        if (oldest === undefined) break;
        reads.delete(oldest);
      }
      reading.delete(source);
      readListeners.forEach((listener) => listener());
    });
  }
  return read;
}

/** A table's cells if they're read already (undefined while they're read: told by `onTablesRead`). */
export function tableCellsNow(source: string): Read | undefined {
  const done = reads.get(source);
  if (!done) void readCells(source);
  return done;
}

/** Told when a table's cells were read. */
export function onTablesRead(listener: () => void) {
  readListeners.add(listener);
  return () => readListeners.delete(listener);
}

/** Forgets what tables were read as (for tests, and when a workspace closes). */
export function forgetTableReads() {
  reads.clear();
  reading.clear();
}
registerWorkspaceCache(forgetTableReads);
