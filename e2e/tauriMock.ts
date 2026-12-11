import type { Page } from "@playwright/test";

export type MockWorkspaceOptions = {
  workspaceName?: string;
  notes?: Record<string, string>;
  /** Binary files as byte arrays (e.g. PNGs, PDFs). */
  binaries?: Record<string, number[]>;
  /** Number of pages reported by `render_pages` (default 1). */
  pageCount?: number;
  showPages?: boolean;
};

/** Valid 1x1 white PNG (68 bytes) so `createImageBitmap` and `<img>` decode real PNGs. */
export const TINY_PNG: number[] = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83,
  222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 255, 255, 63, 0, 5, 254, 2, 254, 220, 204, 89, 231, 0, 0, 0, 0, 73,
  69, 78, 68, 174, 66, 96, 130,
];

/** Builds a valid, uncompressed multi-page PDF 1.4 with selectable text on every page for real pdf.js parsing. */
export function buildSamplePdf(pageTexts: string[]): number[] {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = add(""); // placeholder 1
  const pagesId = add(""); // placeholder 2
  const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];

  for (const text of pageTexts) {
    const escaped = text.replace(/([\\()])/g, "\\$1");
    const stream = `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET`;
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Array.from(new TextEncoder().encode(out));
}

/**
 * Injects a lightweight Tauri v2 IPC bridge before the app loads so the real Vite app
 * (including typst-parser.wasm, CodeMirror 6, pdf.js worker, and real canvases) runs in Chromium.
 */
export async function installTauriMock(page: Page, options: MockWorkspaceOptions = {}) {
  await page.addInitScript(
    ({ opts, tinyPng }) => {
      const notes: Record<string, string> = { ...(opts.notes ?? {}) };
      const binaries: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(opts.binaries ?? {})) binaries[k] = new Uint8Array(v);
      let showPages = opts.showPages ?? false;
      let explorerLayout = { side: "left", mode: "pinned" };
      let drawing = 0;
      let callbackSeq = 0;
      const callbacks = new Map<number, (payload: unknown) => void>();
      const listeners = new Map<string, Set<number>>();

      // Track blob URLs created/revoked for real-browser leak assertions.
      const blobStats = { created: [] as string[], revoked: [] as string[] };
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        const url = origCreate(obj);
        blobStats.created.push(url);
        return url;
      };
      URL.revokeObjectURL = (url: string) => {
        blobStats.revoked.push(url);
        return origRevoke(url);
      };

      const listEntries = () => {
        const allPaths = [...new Set([...Object.keys(notes), ...Object.keys(binaries)])].sort();
        const root: Array<Record<string, unknown>> = [];
        const folders = new Map<string, Record<string, unknown>>();
        const ensureFolder = (folderPath: string): Array<Record<string, unknown>> => {
          if (!folderPath) return root;
          const existing = folders.get(folderPath);
          if (existing) return existing.children as Array<Record<string, unknown>>;
          const parent = folderPath.includes("/") ? folderPath.slice(0, folderPath.lastIndexOf("/")) : "";
          const name = folderPath.split("/").pop()!;
          const entry = { name, path: folderPath, kind: "folder", children: [] as Array<Record<string, unknown>> };
          folders.set(folderPath, entry);
          ensureFolder(parent).push(entry);
          return entry.children;
        };
        for (const path of allPaths) {
          const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
          const name = path.split("/").pop()!;
          ensureFolder(parent).push({ name, path, kind: "file", children: [] });
        }
        return root;
      };

      const emitEvent = (event: string, payload: unknown) => {
        for (const id of listeners.get(event) ?? []) {
          callbacks.get(id)?.({ event, id, payload });
        }
      };

      (window as unknown as Record<string, unknown>).__E2E__ = {
        blobStats,
        emitEvent,
        notes,
      };

      (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener(event: string, eventId: number) {
          listeners.get(event)?.delete(eventId);
          callbacks.delete(eventId);
        },
      };

      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main" },
        },
        transformCallback(callback: (payload: unknown) => void, once = false) {
          const id = ++callbackSeq;
          callbacks.set(id, (payload) => {
            if (once) callbacks.delete(id);
            callback(payload);
          });
          return id;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(cmd: string, args: Record<string, unknown> = {}) {
          if (cmd === "plugin:event|listen") {
            const event = args.event as string;
            const handler = args.handler as number;
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(handler);
            return handler;
          }
          if (cmd === "plugin:event|unlisten") {
            listeners.get(args.event as string)?.delete(args.eventId as number);
            return;
          }
          if (cmd === "plugin:updater|check") return null;

          switch (cmd) {
            case "get_last_workspace":
              return { name: opts.workspaceName ?? "Research", path: "/Research" };
            case "get_recent_workspaces":
              return [];
            case "close_workspace":
              return;
            case "list_files":
              return listEntries();
            case "get_explorer_layout":
              return explorerLayout;
            case "save_explorer_layout":
              explorerLayout = args.layout as typeof explorerLayout;
              return;
            case "get_sidebar_sizes":
              return { width: 256, filesShare: 0.5 };
            case "save_sidebar_sizes":
              return;
            case "get_open_folders":
              return [];
            case "save_open_folders":
            case "save_open_in_library":
            case "save_hidden_in_library":
            case "show_window_buttons":
            case "save_editor_settings":
              return;
            case "get_open_in_library":
              return null;
            case "get_hidden_in_library":
              return [];
            case "get_editor_settings":
              return { blockHandles: true, boardBackground: "plain" };
            case "get_show_pages":
              return showPages;
            case "save_show_pages":
              showPages = Boolean(args.show);
              return;
            case "uses_wikilinks":
              return false;
            case "vscode_installed":
              return false;
            case "zotero_library":
              return null;
            case "zotero_folder":
              return { path: null, chosen: false };
            case "zotero_papers_with_annotations":
            case "notes_linking_to":
            case "note_links":
            case "search_notes":
            case "suggest_properties":
            case "shown_citations":
            case "check_note":
            case "page_places":
            case "slash_commands":
            case "list_fonts":
              return [];
            case "read_note": {
              const p = args.path as string;
              if (p in notes) return notes[p];
              throw new Error(`Not found: ${p}`);
            }
            case "save_note":
              notes[args.path as string] = args.contents as string;
              return;
            case "read_workspace_file": {
              const p = args.path as string;
              const bytes = binaries[p];
              if (!bytes) throw new Error(`Not found: ${p}`);
              return bytes.slice().buffer;
            }
            case "open_pdf_pages":
              // Reject so PdfView exercises the real pdf.js worker renderer in-browser.
              throw new Error("Rendered by pdf.js in E2E");
            case "close_pdf_pages":
              return;
            case "render_pages": {
              drawing += 1;
              const count = opts.pageCount ?? 1;
              return {
                drawing,
                pages: Array.from({ length: count }, () => ({ width: 595, height: 842 })),
              };
            }
            case "page_picture":
            case "page_piece":
              return new Uint8Array(tinyPng).buffer;
            case "render_maths":
            case "render_block":
              return '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="16"/>';
            case "read_page_settings":
              return { values: {}, locked: [] };
            case "read_citation_style":
              return { cites: false, style: null, locked: false };
            case "citation_styles":
              return [];
            case "parse_properties":
              return [];
            case "complete_typst":
              return null;
            default:
              return null;
          }
        },
      };
    },
    { opts: options, tinyPng: TINY_PNG },
  );
}
