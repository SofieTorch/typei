// Memory and lifecycle regression tests for frontend caches, PDF resource cleanup, and the
// session cache registry: every in-memory cache stays bounded, revokes blob URLs on eviction,
// drops dead historical blocks instead of re-compiling them, and clears cleanly on workspace close.

import { EditorState } from "@codemirror/state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { loadFonts } from "../src/editor/fonts";
import { forgetPictures, pictureUrl } from "../src/editor/images";
import {
  blockKey,
  blockPictures,
  drawnPicture,
  drawPicture,
  onBlocksRedrawn,
  redrawBlocksReadingFiles,
} from "../src/editor/mathsPictures";
import { recallNoteState, rememberNoteState } from "../src/editor/noteHistory";
import { readCells, tableCellsNow } from "../src/editor/tableEditing";
import { searchWorkspace } from "../src/explorer/searchWorkspace";
import { getDocument } from "pdfjs-dist";
import { openPdf } from "../src/workspace/pdf";
import { clearWorkspaceCaches, resetAllCaches } from "../src/workspace/sessionCaches";

vi.mock("../src/api");
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(),
  TextLayer: vi.fn(function (this: { render: () => Promise<void> }) {
    this.render = async () => {};
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  resetAllCaches();
});

describe("mathsPictures cache bounds & active-only redraws", () => {
  it("caps maths pictures with LRU eviction (keeping recently read entries)", async () => {
    vi.mocked(api.renderMaths).mockImplementation(async (src) => `<svg>${src}</svg>`);

    for (let i = 0; i < 500; i++) await drawPicture(`$x_${i}$`);
    // Touch entry 0 so it becomes most-recently-used; entry 1 becomes the oldest.
    expect(drawnPicture("$x_0$")).toEqual({ svg: "<svg>$x_0$</svg>" });

    await drawPicture("$x_500$");

    expect(drawnPicture("$x_0$")).toEqual({ svg: "<svg>$x_0$</svg>" });
    expect(drawnPicture("$x_1$")).toBeUndefined();
    expect(drawnPicture("$x_500$")).toEqual({ svg: "<svg>$x_500$</svg>" });
  });

  it("caps drawn block pictures at 200 entries", async () => {
    vi.mocked(api.renderBlock).mockImplementation(async (block) => `<svg>${block}</svg>`);

    for (let i = 0; i < 205; i++) {
      await blockPictures.draw({ block: `#table([${i}])`, context: "", path: "Note.typ" });
    }

    expect(blockPictures.drawn({ block: "#table([0])", context: "", path: "Note.typ" })).toBeUndefined();
    expect(blockPictures.drawn({ block: "#table([4])", context: "", path: "Note.typ" })).toBeUndefined();
    expect(blockPictures.drawn({ block: "#table([5])", context: "", path: "Note.typ" })).toBeDefined();
    expect(blockPictures.drawn({ block: "#table([204])", context: "", path: "Note.typ" })).toBeDefined();
  });

  it("redrawBlocksReadingFiles drops dead historical versions instead of re-compiling them", async () => {
    vi.mocked(api.renderBlock).mockResolvedValue("<svg id='v1'/>");
    const stale = { block: '#table(..csv("data.csv").flatten())', context: "", path: "Paper.typ" };
    const active = { block: '#table(columns: 2, ..csv("data.csv").flatten())', context: "", path: "Paper.typ" };
    await blockPictures.draw(stale);
    await blockPictures.draw(active);
    vi.mocked(api.renderBlock).mockClear();

    const stop = onBlocksRedrawn(
      () => {},
      () => [blockKey(active)],
    );
    try {
      vi.mocked(api.renderBlock).mockResolvedValue("<svg id='v2'/>");
      await redrawBlocksReadingFiles();

      // Only the currently shown block was re-rendered; the dead historical version was dropped.
      expect(api.renderBlock).toHaveBeenCalledTimes(1);
      expect(api.renderBlock).toHaveBeenCalledWith(active.block, active.context, active.path);
      expect(blockPictures.drawn(stale)).toBeUndefined();
      expect(blockPictures.drawn(active)).toEqual({ svg: "<svg id='v2'/>" });
    } finally {
      stop();
    }
  });
});

describe("images.ts blob URL cache bounds & revocation", () => {
  it("caps cached images at 100 and revokes evicted and forgotten blob URLs", async () => {
    let nextId = 0;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:img-${++nextId}`);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.mocked(api.readWorkspaceFile).mockResolvedValue(new ArrayBuffer(4));

    try {
      for (let i = 0; i < 105; i++) await pictureUrl(`assets/img-${i}.png`);
      // Flush eviction microtasks.
      await Promise.resolve();

      expect(createSpy).toHaveBeenCalledTimes(105);
      expect(revokeSpy).toHaveBeenCalledTimes(5);
      expect(revokeSpy).toHaveBeenCalledWith("blob:img-1");
      expect(revokeSpy).toHaveBeenCalledWith("blob:img-5");

      forgetPictures();
      await Promise.resolve();
      expect(revokeSpy).toHaveBeenCalledTimes(105);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});

describe("tableEditing, noteHistory, and searchWorkspace LRU bounds", () => {
  it("caps cached table reads at 200 entries", async () => {
    vi.mocked(api.readTable).mockResolvedValue({ columns: 1, headers: false, rows: [["A"]] } as never);

    for (let i = 0; i < 205; i++) await readCells(`#table([${i}])`);

    expect(tableCellsNow("#table([0])")).toBeUndefined();
    expect(tableCellsNow("#table([5])")).toBeDefined();
    expect(tableCellsNow("#table([204])")).toBeDefined();
  });

  it("caps remembered CodeMirror note states at 50 entries", () => {
    for (let i = 0; i < 55; i++) {
      rememberNoteState(`note-${i}.typ`, EditorState.create({ doc: `content ${i}` }));
    }

    expect(recallNoteState("note-0.typ", "content 0")).toBeUndefined();
    expect(recallNoteState("note-4.typ", "content 4")).toBeUndefined();
    expect(recallNoteState("note-5.typ", "content 5")).toBeDefined();
    expect(recallNoteState("note-54.typ", "content 54")).toBeDefined();
  });

  it("caps cached PDF texts in workspace search at 50 entries", async () => {
    vi.mocked(api.readWorkspaceFile).mockResolvedValue(new ArrayBuffer(4));
    vi.mocked(getDocument).mockImplementation(
      () =>
        ({
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getViewport: () => ({ width: 100, height: 100, convertToViewportPoint: (x: number, y: number) => [x, y] }),
              streamTextContent: () =>
                new ReadableStream({
                  start(controller) {
                    controller.enqueue({ items: [{ str: "needle" }], styles: {} });
                    controller.close();
                  },
                }),
            }),
          }),
          destroy: async () => {},
        }) as never,
    );

    const paths = Array.from({ length: 55 }, (_, i) => `paper-${i}.pdf`);
    await searchWorkspace(paths, "needle", () => {}, () => false);
    expect(api.readWorkspaceFile).toHaveBeenCalledTimes(55);

    vi.mocked(api.readWorkspaceFile).mockClear();
    // paper-54 is still cached; paper-0 was evicted and must be re-read.
    await searchWorkspace(["paper-54.pdf", "paper-0.pdf"], "needle", () => {}, () => false);
    expect(api.readWorkspaceFile).toHaveBeenCalledTimes(1);
    expect(api.readWorkspaceFile).toHaveBeenCalledWith("paper-0.pdf");
  });
});

describe("pdf.ts page resource cleanup", () => {
  it("calls pdf.js page.cleanup() when a page leaves the viewport", async () => {
    const cleanup = vi.fn();
    vi.mocked(getDocument).mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: () => ({ width: 600, height: 800, convertToViewportPoint: (x: number, y: number) => [x, y] }),
          render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
          getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
          streamTextContent: () =>
            new ReadableStream({
              start(controller) {
                controller.enqueue({ items: [], styles: {} });
                controller.close();
              },
            }),
          cleanup,
        }),
      }),
      destroy: async () => {},
    } as never);

    const pdf = await openPdf(new Uint8Array([37, 80, 68, 70]).buffer);
    const page = await pdf.page(1);
    page.stop?.(document.createElement("canvas"), document.createElement("div"));

    expect(cleanup).toHaveBeenCalledTimes(1);
    pdf.close();
  });
});

describe("sessionCaches registry", () => {
  it("clearWorkspaceCaches clears workspace caches while keeping app-wide caches; resetAllCaches clears both", async () => {
    vi.mocked(api.renderMaths).mockResolvedValue("<svg/>");
    vi.mocked(api.listFonts).mockResolvedValue(["Inter"]);

    await drawPicture("$a$");
    rememberNoteState("a.typ", EditorState.create({ doc: "hi" }));
    expect(await loadFonts()).toEqual(["Inter"]);
    expect(api.listFonts).toHaveBeenCalledTimes(1);

    clearWorkspaceCaches();

    expect(drawnPicture("$a$")).toBeUndefined();
    expect(recallNoteState("a.typ", "hi")).toBeUndefined();
    // App-wide font list survives workspace switch.
    expect(await loadFonts()).toEqual(["Inter"]);
    expect(api.listFonts).toHaveBeenCalledTimes(1);

    resetAllCaches();
    expect(await loadFonts()).toEqual(["Inter"]);
    expect(api.listFonts).toHaveBeenCalledTimes(2);
  });
});
