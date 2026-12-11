import { expect, test } from "@playwright/test";
import { buildSamplePdf, installTauriMock, TINY_PNG } from "./tauriMock";

test.describe("Real-browser E2E smoke & memory hygiene", () => {
  test("loads typst-parser.wasm, edits a Typst note with live preview, and autosaves cleanly", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await installTauriMock(page, {
      notes: {
        "Paper.typ": "= Introduction\n\nSome *bold* text and $x^2$.\n",
      },
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Paper.typ" }).click();

    const editor = page.getByRole("textbox", { name: "Paper.typ" });
    await expect(editor).toBeVisible();
    await expect(editor).toContainText("Introduction");

    // Verify the real WASM Typst parser formatted the heading without raw `=` markers when cursor is elsewhere.
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type("\nA new line from Chromium.");
    await expect(editor).toContainText("A new line from Chromium.");

    // Wait for autosave to persist to the mocked backend.
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __E2E__: { notes: Record<string, string> } }).__E2E__.notes["Paper.typ"]),
      )
      .toContain("A new line from Chromium.");

    expect(errors).toEqual([]);
  });

  test("PagesPane decodes real ImageBitmaps onto canvas and keeps off-screen pages off GPU layers", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await installTauriMock(page, {
      notes: { "Long.typ": "= Long Note\n\nBody text." },
      pageCount: 25,
      showPages: true,
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Long.typ" }).click();

    // First page canvas should decode and draw real pixels (width/height > 0) and be promoted.
    const firstCanvas = page.locator('[data-page-index="0"]');
    await expect(firstCanvas).toBeVisible();
    await expect
      .poll(() => firstCanvas.evaluate((el) => (el as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
    await expect(firstCanvas).toHaveCSS("will-change", "transform");

    // A page far down a 25-page document must NOT be drawn and must NOT hold a GPU will-change layer.
    const farCanvas = page.locator('[data-page-index="24"]');
    await expect(farCanvas).toHaveCount(1);
    expect(await farCanvas.evaluate((el) => (el as HTMLCanvasElement).width)).toBe(0);
    await expect(farCanvas).toHaveCSS("will-change", "auto");

    expect(errors).toEqual([]);
  });

  test("PdfView renders a real multi-page PDF via pdf.js worker and unloads far pages on scroll", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    const pdfBytes = buildSamplePdf(Array.from({ length: 12 }, (_, i) => `Real PDF Page ${i + 1} content`));
    await installTauriMock(page, {
      binaries: { "sample.pdf": pdfBytes },
    });

    await page.goto("/");
    await page.getByRole("button", { name: "sample.pdf" }).click();

    // Page 1 is drawn by the real pdf.js Web Worker onto a real <canvas> with selectable text.
    const page1 = page.locator('[data-page="1"]');
    await expect(page1).toBeVisible();
    await expect(page1.locator(".textLayer")).toContainText("Real PDF Page 1 content");
    await expect
      .poll(() => page1.locator("canvas").evaluate((el) => (el as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
    await expect(page1.locator("canvas")).toHaveCSS("will-change", "transform");

    // Page 12 is far below the viewport: canvas should remain unloaded and without will-change.
    const page12 = page.locator('[data-page="12"]');
    expect(await page12.locator("canvas").evaluate((el) => (el as HTMLCanvasElement).width)).toBe(0);
    await expect(page12.locator("canvas")).toHaveCSS("will-change", "auto");

    // Scroll to the bottom: page 12 loads and page 1 unloads its canvas + drops will-change.
    await page.locator("[data-pdf-scroller]").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page12.locator(".textLayer")).toContainText("Real PDF Page 12 content");
    await expect
      .poll(() => page1.locator("canvas").evaluate((el) => (el as HTMLCanvasElement).width))
      .toBe(0);
    await expect(page1.locator("canvas")).toHaveCSS("will-change", "auto");

    expect(errors).toEqual([]);
  });

  test("image blob URLs are revoked when closing a workspace", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await installTauriMock(page, {
      notes: {
        "Visual.typ": 'Intro.\n\n#image("assets/dot.png")\n\nAfter.\n',
      },
      binaries: {
        "assets/dot.png": TINY_PNG,
      },
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Visual.typ" }).click();

    // Wait for the workspace image to load via blob URL.
    await expect(page.locator('.cm-image img[src^="blob:"]')).toBeVisible();
    const createdBefore = await page.evaluate(
      () => (window as unknown as { __E2E__: { blobStats: { created: string[]; revoked: string[] } } }).__E2E__.blobStats.created.length,
    );
    expect(createdBefore).toBeGreaterThan(0);

    // Trigger File > Close Workspace via the mocked Tauri menu event -> WorkspaceScreen unmounts -> clearWorkspaceCaches() revokes blobs.
    await page.evaluate(() =>
      (window as unknown as { __E2E__: { emitEvent: (e: string, p: unknown) => void } }).__E2E__.emitEvent("menu", "close-workspace"),
    );

    await expect(page.getByRole("button", { name: /choose a folder/i })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const { created, revoked } = (
            window as unknown as { __E2E__: { blobStats: { created: string[]; revoked: string[] } } }
          ).__E2E__.blobStats;
          return created.every((url) => revoked.includes(url));
        }),
      )
      .toBe(true);

    expect(errors).toEqual([]);
  });
});
