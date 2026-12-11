// The PDF reader: clicking a PDF in the explorer opens it in a tab, like a note, so it can sit in
// a pane beside notes (dragged there like any tab or file). It shows the pages one after another,
// fitting the pane's width at first; it zooms in and out, with its buttons or by pinching (or
// ⌘/Ctrl and scrolling), around the point under the pointer. Its toolbar says which page you're on,
// out of how many, and a page number typed there goes to it, like in a browser's PDF reader. A
// PDF's contents (its outline, if it has one) open beside the pages. Links on its pages work:
// websites open in the browser, links to another place in the PDF go there, and links to another
// file open it. After going somewhere (by a link, the contents or a page number), a Back arrow
// (or ⌘[, or the mouse's back button) goes back to where you were, one step at a time. (pdf.js draws the pages;
// here a stand-in does, as the test browser can't draw.)

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import * as pdf from "../src/workspace/pdf";
import { file, folder, setUpFakeBackend, zoteroChangedOnDisk } from "./support/fake-backend";

vi.mock("../src/api");
vi.mock("../src/workspace/pdf");

const drawn: { page: number; scale: number }[] = [];

beforeEach(() => {
  setUpFakeBackend();
  drawn.length = 0;
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  vi.mocked(api.listFiles).mockResolvedValue([folder("Papers", [file("Papers/attention.pdf")]), file("Paper.typ")]);
  vi.mocked(api.readNote).mockResolvedValue("Some text.");
  vi.mocked(api.readWorkspaceFile).mockResolvedValue(new ArrayBuffer(4));
  vi.mocked(pdf.openPdf).mockResolvedValue({
    pages: 3,
    close: () => {},
    page: async (number) => ({
      width: 600,
      height: 800,
      draw: async (_canvas, scale) => void drawn.push({ page: number, scale }),
      text: async () => {},
    }),
  });
});

async function openPdf() {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Papers" }));
  await userEvent.click(screen.getByRole("button", { name: "attention.pdf" }));
  return screen.findByRole("toolbar", { name: "PDF" });
}

describe("The PDF reader", () => {
  it("opens a PDF from the explorer in a tab", async () => {
    await openPdf();

    expect(screen.getByRole("tab", { name: "attention.pdf", selected: true })).toBeInTheDocument();
    expect(api.readWorkspaceFile).toHaveBeenCalledWith("Papers/attention.pdf");
  });

  it("shows every page, and how many there are", async () => {
    const toolbar = await openPdf();

    expect(await within(toolbar).findByText("/ 3")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: /^Page \d$/ })).toHaveLength(3);
    await vi.waitFor(() => expect(drawn.map((d) => d.page).sort()).toEqual([1, 2, 3]));
  });

  it("zooms in and out", async () => {
    const toolbar = await openPdf();
    await within(toolbar).findByText("/ 3");

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    expect(within(toolbar).getByText("125%")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Page 1" })).toHaveStyle({ width: "750px" });

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    expect(within(toolbar).getByText("75%")).toBeInTheDocument();
  });

  it("fit width goes back to fitting the pane", async () => {
    const toolbar = await openPdf();
    await within(toolbar).findByText("/ 3");
    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));

    expect(within(toolbar).getByRole("button", { name: "Fit width" })).toHaveAttribute("aria-pressed", "true");
  });

  it("says why when the PDF can't be opened", async () => {
    vi.mocked(pdf.openPdf).mockRejectedValue("Invalid PDF structure.");

    await openPdf();

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't open the PDF: Invalid PDF structure.");
  });

  it("is a tab like any other: it can go beside a note", async () => {
    await openPdf();
    await userEvent.dblClick(screen.getByRole("tab", { name: "attention.pdf" }));
    await userEvent.click(screen.getByRole("button", { name: "Paper.typ" }));
    await screen.findByRole("textbox", { name: "Paper.typ" });
    const content = screen.getByRole("tabpanel");
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1000, height: 600 } as DOMRect);

    fireEvent.dragStart(screen.getByRole("tab", { name: "attention.pdf" }));
    fireEvent.drop(content, { clientX: 950, clientY: 300 });

    expect(await screen.findByRole("toolbar", { name: "PDF" })).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "Paper.typ" })).toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "Pane" })).toHaveLength(2);
  });

  it("a PDF dragged from the explorer to a note's edge opens beside it", async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Paper.typ" }));
    await screen.findByRole("textbox", { name: "Paper.typ" });
    await userEvent.click(screen.getByRole("button", { name: "Papers" }));
    const content = screen.getByRole("tabpanel");
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1000, height: 600 } as DOMRect);

    fireEvent.dragStart(screen.getByRole("button", { name: "attention.pdf" }));
    fireEvent.drop(content, { clientX: 950, clientY: 300 });

    expect(await screen.findByRole("toolbar", { name: "PDF" })).toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "Pane" })).toHaveLength(2);
  });
});

/** Where the reader scrolled each page to (as the test browser can't scroll). */
function watchScrolling() {
  const scrolled: number[] = [];
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    const page = (this as HTMLElement).dataset?.page;
    if (page) scrolled.push(Number(page));
  });
  return scrolled;
}

describe("Going to a page", () => {
  it("the toolbar says which page you're on, out of how many", async () => {
    const toolbar = await openPdf();

    expect(await within(toolbar).findByRole("textbox", { name: "Page" })).toHaveValue("1");
    expect(within(toolbar).getByText("/ 3")).toBeInTheDocument();
  });

  it("typing a page number there goes to it", async () => {
    const scrolled = watchScrolling();
    const toolbar = await openPdf();
    const box = await within(toolbar).findByRole("textbox", { name: "Page" });

    await userEvent.click(box);
    await userEvent.keyboard("{Control>}a{/Control}3{Enter}");

    expect(scrolled[scrolled.length - 1]).toBe(3);
    expect(box).toHaveValue("3");
  });

  it("a number that isn't a page goes back to the page you're on", async () => {
    const scrolled = watchScrolling();
    const toolbar = await openPdf();
    const box = await within(toolbar).findByRole("textbox", { name: "Page" });

    await userEvent.click(box);
    await userEvent.keyboard("{Control>}a{/Control}9{Enter}");

    expect(scrolled).toEqual([]);
    expect(box).toHaveValue("1");
  });

  it("the page shown follows scrolling", async () => {
    const toolbar = await openPdf();
    const page = await screen.findByRole("img", { name: "Page 1" });
    const scroller = page.parentElement!.parentElement!;
    // (Pages a thousand pixels apart; the pane shows from the top of where it's scrolled to.)
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const number = Number((this as HTMLElement).dataset?.page ?? 0);
      const top = number ? (number - 1) * 1000 - scroller.scrollTop : 0;
      return { top, bottom: number ? top + 990 : 600, left: 0, right: 600, width: 600, height: number ? 990 : 600 } as DOMRect;
    });
    try {
      scroller.scrollTop = 2100;
      fireEvent.scroll(scroller);

      expect(await within(toolbar).findByRole("textbox", { name: "Page" })).toHaveValue("3");
    } finally {
      vi.mocked(Element.prototype.getBoundingClientRect).mockRestore();
    }
  });
});

describe("Drawing only what's near", () => {
  /** Says which pages are near the view, as the browser does while scrolling. */
  let near: (pages: number[]) => void;
  let stopped: number[];

  beforeEach(() => {
    const watched = new Map<Element, (isNear: boolean) => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private report: (entries: { isIntersecting: boolean; target: Element }[]) => void) {}
        observe(element: Element) {
          watched.set(element, (isNear) => this.report([{ isIntersecting: isNear, target: element }]));
        }
        disconnect() {}
        unobserve() {}
      },
    );
    near = (pages) => act(() => watched.forEach((report, element) => report(pages.includes(Number((element as HTMLElement).dataset.page)))));
    stopped = [];
    vi.mocked(pdf.openPdf).mockResolvedValue({
      pages: 3,
      close: () => {},
      page: async (number) => ({
        width: 600,
        height: 800,
        draw: async (canvas, scale) => {
          canvas.width = 600 * scale;
          drawn.push({ page: number, scale });
        },
        text: async () => {},
        stop: () => void stopped.push(number),
      }),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("only the pages near the view are drawn", async () => {
    await openPdf();
    await screen.findByRole("img", { name: "Page 3" });

    near([1, 2]);

    await vi.waitFor(() => expect(drawn.map((d) => d.page).sort()).toEqual([1, 2]));
  });

  it("a page far from the view is let go, and drawn again when it's back", async () => {
    await openPdf();
    const first = await screen.findByRole("img", { name: "Page 1" });
    near([1]);
    await vi.waitFor(() => expect(drawn.map((d) => d.page)).toEqual([1]));

    near([3]);
    await vi.waitFor(() => expect(first.querySelector("canvas")!.width).toBe(0));
    expect(stopped).toContain(1);

    near([1]);
    await vi.waitFor(() => expect(drawn.filter((d) => d.page === 1)).toHaveLength(2));
  });

  it("zooming doesn't lay a page's text out again, nor resize it: the graphics card stretches it (fast)", async () => {
    const laidOut: number[] = [];
    vi.mocked(pdf.openPdf).mockResolvedValue({
      pages: 3,
      close: () => {},
      page: async (number) => ({
        width: 600,
        height: 800,
        draw: async (_canvas, scale) => void drawn.push({ page: number, scale }),
        text: async (container: HTMLElement, scale: number) => {
          laidOut.push(number);
          container.style.setProperty("--total-scale-factor", String(scale));
        },
        stop: () => {},
      }),
    });
    const toolbar = await openPdf();
    const page = await screen.findByRole("img", { name: "Page 2" });
    near([2]);
    await vi.waitFor(() => expect(laidOut).toEqual([2]));

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    const text = page.querySelector<HTMLElement>(".textLayer")!;
    await vi.waitFor(() => expect(text.style.transform).toBe("scale(1.25)"));
    expect(text.style.getPropertyValue("--total-scale-factor")).toBe("1");
    expect(laidOut).toEqual([2]);
  });

  it("a page's stretched text keeps the size it was laid out at (so it isn't stretched twice, and highlights stay on their words)", async () => {
    vi.mocked(pdf.openPdf).mockResolvedValue({
      pages: 3,
      close: () => {},
      page: async () => ({
        width: 600,
        height: 800,
        draw: async () => {},
        text: async (container: HTMLElement, scale: number) => void container.style.setProperty("--total-scale-factor", String(scale)),
        stop: () => {},
      }),
    });
    const toolbar = await openPdf();
    const page = await screen.findByRole("img", { name: "Page 2" });
    near([2]);
    const text = page.querySelector<HTMLElement>(".textLayer")!;
    await vi.waitFor(() => expect(text.style.getPropertyValue("--total-scale-factor")).toBe("1"));

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    await vi.waitFor(() => expect(text.style.transform).toBe("scale(1.25)"));
    // (The page is 125% as big: its text, laid out at 100%, is 1/1.25 of it, stretched back to all of it.)
    expect(text.style.width).toBe("80%");
    expect(text.style.height).toBe("80%");
  });

  it("each page's drawing and text are layers of their own for the graphics card while near, which moves and stretches them as you zoom and scroll", async () => {
    await openPdf();
    const page = await screen.findByRole("img", { name: "Page 1" });
    const far = await screen.findByRole("img", { name: "Page 2" });
    near([1]);

    expect(page.querySelector("canvas")!.style.willChange).toBe("transform");
    expect(page.querySelector<HTMLElement>(".textLayer")!.style.willChange).toBe("transform");
    expect(far.querySelector("canvas")!.style.willChange).toBe("");
    expect(far.querySelector<HTMLElement>(".textLayer")!.style.willChange).toBe("");
    // (A shadow would have the page painted again at each step of a pinch.)
    expect(page.className).not.toMatch(/shadow/);
  });

  it("the zoom buttons glide to the new size, rather than jumping", async () => {
    const toolbar = await openPdf();
    const pages = (await screen.findByRole("img", { name: "Page 1" })).parentElement!;
    const animate = vi.fn();
    pages.animate = animate;

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    expect(animate).toHaveBeenCalledWith([{ transform: "scale(0.8)" }, { transform: "scale(1)" }], expect.objectContaining({ duration: expect.any(Number) }));
  });

  it("zooming several times quickly draws the page once, at the last zoom", async () => {
    const toolbar = await openPdf();
    await screen.findByRole("img", { name: "Page 2" });
    near([2]);
    await vi.waitFor(() => expect(drawn).toHaveLength(1));

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    await vi.waitFor(() => expect(drawn[drawn.length - 1]).toEqual({ page: 2, scale: 2 }));
    expect(drawn).toHaveLength(2);
  });

  it("zooming draws again only the pages near the view", async () => {
    const toolbar = await openPdf();
    await screen.findByRole("img", { name: "Page 2" });
    near([2]);
    await vi.waitFor(() => expect(drawn).toHaveLength(1));

    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    await vi.waitFor(() => expect(drawn).toEqual([{ page: 2, scale: 1 }, { page: 2, scale: 1.25 }]));
  });
});

describe("Keeping your place", () => {
  it("zooming (or the pane getting narrower, as the contents open) keeps the place you're reading at the top", async () => {
    const toolbar = await openPdf();
    const first = await screen.findByRole("img", { name: "Page 1" });
    const scroller = first.parentElement!.parentElement!;
    // (Pages one after another, as tall as they're drawn.)
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const number = Number((this as HTMLElement).dataset?.page ?? 0);
      if (!number || this.getAttribute("role") !== "img") return { top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 } as DOMRect;
      const pages = [...scroller.querySelectorAll<HTMLElement>('[role="img"][data-page]')];
      const height = (page: HTMLElement) => parseFloat(page.style.height);
      const top = pages.slice(0, number - 1).reduce((sum, page) => sum + height(page), 0) - scroller.scrollTop;
      return { top, bottom: top + height(pages[number - 1]), left: 0, right: 600, width: 600, height: height(pages[number - 1]) } as DOMRect;
    });
    try {
      await within(toolbar).findByText("/ 3");
      // (The reader remembers a PDF's zoom: back to 100%.)
      await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));
      // At 100%: halfway down page 2 (pages are 800 tall).
      scroller.scrollTop = 1200;
      fireEvent.scroll(scroller);

      await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

      // At 125%: still halfway down page 2.
      expect(scroller.scrollTop).toBe(1500);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Contents", () => {
  beforeEach(() => {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => ({
      ...(await opened!(bytes)),
      outline: async () => [
        { title: "Introduction", page: 1, items: [] },
        { title: "Methods", page: 2, items: [{ title: "Attention", page: 3, items: [] }] },
      ],
    }));
  });

  it("a PDF's contents open beside its pages, its sections inside their chapter", async () => {
    const toolbar = await openPdf();

    await userEvent.click(await within(toolbar).findByRole("button", { name: "Contents" }));

    const contents = screen.getByRole("navigation", { name: "Contents" });
    const methods = within(contents).getByRole("button", { name: "Methods" }).closest("li")!;
    expect(within(methods).getByRole("button", { name: "Attention" })).toBeInTheDocument();
    expect(within(contents).getByRole("button", { name: "Introduction" })).toBeInTheDocument();
  });

  it("choosing one goes to its page", async () => {
    const scrolled = watchScrolling();
    const toolbar = await openPdf();
    await userEvent.click(await within(toolbar).findByRole("button", { name: "Contents" }));

    await userEvent.click(within(screen.getByRole("navigation", { name: "Contents" })).getByRole("button", { name: "Attention" }));

    expect(scrolled[scrolled.length - 1]).toBe(3);
    expect(within(toolbar).getByRole("textbox", { name: "Page" })).toHaveValue("3");
  });

  it("the one chosen is the one marked, even when others start on the same page", async () => {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => ({
      ...(await opened!(bytes)),
      outline: async () => [
        { title: "Methods", page: 2, top: 100, items: [] },
        { title: "Data", page: 2, top: 400, items: [] },
      ],
    }));
    const toolbar = await openPdf();
    await userEvent.click(await within(toolbar).findByRole("button", { name: "Contents" }));
    const contents = screen.getByRole("navigation", { name: "Contents" });

    await userEvent.click(within(contents).getByRole("button", { name: "Methods" }));

    expect(within(contents).getByRole("button", { name: "Methods" })).toHaveAttribute("aria-current", "true");
    expect(within(contents).getByRole("button", { name: "Data" })).not.toHaveAttribute("aria-current");
  });

  it("choosing one goes to where it starts on its page", async () => {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => ({
      ...(await opened!(bytes)),
      outline: async () => [{ title: "Data", page: 2, top: 400, items: [] }],
    }));
    const toolbar = await openPdf();
    const page = await screen.findByRole("img", { name: "Page 2" });
    const scroller = page.parentElement!.parentElement!;
    // (Page 2 is 1000 pixels down; the reader is at 100%.)
    vi.spyOn(page, "getBoundingClientRect").mockImplementation(() => ({ top: 1000 - scroller.scrollTop }) as DOMRect);
    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));
    await userEvent.click(await within(toolbar).findByRole("button", { name: "Contents" }));

    await userEvent.click(within(screen.getByRole("navigation", { name: "Contents" })).getByRole("button", { name: "Data" }));

    // (A little room above it.)
    expect(scroller.scrollTop).toBe(1000 + 400 - 12);
  });

  it("the button closes them again", async () => {
    const toolbar = await openPdf();
    const button = await within(toolbar).findByRole("button", { name: "Contents" });

    await userEvent.click(button);
    await userEvent.click(button);

    expect(screen.queryByRole("navigation", { name: "Contents" })).not.toBeInTheDocument();
  });

  it("a PDF without contents has no Contents button", async () => {
    vi.mocked(pdf.openPdf).mockResolvedValue({ pages: 3, close: () => {}, outline: async () => [], page: async () => ({ width: 600, height: 800, draw: async () => {}, text: async () => {} }) });
    const toolbar = await openPdf();
    await within(toolbar).findByText("/ 3");

    expect(within(toolbar).queryByRole("button", { name: "Contents" })).not.toBeInTheDocument();
  });
});

describe("Zooming by pinching", () => {
  /** Opens the PDF at 100%. */
  async function atFullSize() {
    const toolbar = await openPdf();
    await within(toolbar).findByText("/ 3");
    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));
    const scroller = screen.getByRole("img", { name: "Page 1" }).parentElement!.parentElement!;
    return { toolbar, scroller };
  }

  it("pinching on a trackpad (or ⌘/Ctrl and the mouse wheel) zooms in and out", async () => {
    const { toolbar, scroller } = await atFullSize();

    fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true, clientX: 100, clientY: 100 });

    await within(toolbar).findByText("125%");
    expect(screen.getByRole("img", { name: "Page 1" })).toHaveStyle({ width: "750px" });

    fireEvent.wheel(scroller, { deltaY: 100, ctrlKey: true, clientX: 100, clientY: 100 });
    fireEvent.wheel(scroller, { deltaY: 100, ctrlKey: true, clientX: 100, clientY: 100 });

    await within(toolbar).findByText("80%");
  });

  it("scrolling without ⌘ or Ctrl only scrolls", async () => {
    const { toolbar, scroller } = await atFullSize();

    const zoomed = !fireEvent.wheel(scroller, { deltaY: -100 });
    await new Promise((done) => setTimeout(done, 300));

    expect(zoomed).toBe(false);
    expect(within(toolbar).getByText("100%")).toBeInTheDocument();
  });

  it("while pinching, the pages are scaled at once, and drawn again sharp after", async () => {
    const { toolbar, scroller } = await atFullSize();
    const pages = screen.getByRole("img", { name: "Page 1" }).parentElement!;

    fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true, clientX: 100, clientY: 100 });

    expect(pages.style.transform).toBe("scale(1.25)");
    await within(toolbar).findByText("125%");
    expect(pages.style.transform).toBe("");
  });

  it("pinching in Safari's way (gesture events) zooms too", async () => {
    const { toolbar, scroller } = await atFullSize();
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: 100, clientY: 100 });
      fireEvent(scroller, event);
      return event;
    };

    expect(gesture("gesturestart", 1).defaultPrevented).toBe(true);
    gesture("gesturechange", 1.2);
    gesture("gesturechange", 1.5);
    gesture("gestureend", 1.5);

    await within(toolbar).findByText("150%");
  });

  it("goes no smaller than 25% and no bigger than 400%", async () => {
    const { toolbar, scroller } = await atFullSize();

    for (let i = 0; i < 20; i++) fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true });
    await within(toolbar).findByText("400%");

    for (let i = 0; i < 40; i++) fireEvent.wheel(scroller, { deltaY: 100, ctrlKey: true });
    await within(toolbar).findByText("25%");
  });

  it("the point under the pointer stays under it", async () => {
    const { toolbar, scroller } = await atFullSize();
    // (Pages one after another, as tall as they're drawn.)
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const number = Number((this as HTMLElement).dataset?.page ?? 0);
      if (!number || this.getAttribute("role") !== "img") return { top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 } as DOMRect;
      const pages = [...scroller.querySelectorAll<HTMLElement>('[role="img"][data-page]')];
      const height = (page: HTMLElement) => parseFloat(page.style.height);
      const top = pages.slice(0, number - 1).reduce((sum, page) => sum + height(page), 0) - scroller.scrollTop;
      return { top, bottom: top + height(pages[number - 1]), left: 0, right: 600, width: 600, height: height(pages[number - 1]) } as DOMRect;
    });
    try {
      // At 100%, the pointer 300 down the pane is 700 into page 2 (pages are 800 tall).
      scroller.scrollTop = 1200;
      fireEvent.scroll(scroller);

      fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true, clientX: 0, clientY: 300 });
      await within(toolbar).findByText("125%");

      // At 125%, page 2 starts at 1000, and 700 into it is 875 further: still 300 down the pane.
      expect(scroller.scrollTop).toBe(1575);
    } finally {
      spy.mockRestore();
    }
  });

  it("the point under the pointer stays under it, measured while the pages are still stretched by the pinch", async () => {
    const { toolbar, scroller } = await atFullSize();
    // (Pages one after another, as tall as they're drawn; while pinching, stretched around the point pinched.)
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const number = Number((this as HTMLElement).dataset?.page ?? 0);
      if (!number || this.getAttribute("role") !== "img") return { top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 } as DOMRect;
      const pages = [...scroller.querySelectorAll<HTMLElement>('[role="img"][data-page]')];
      const height = (page: HTMLElement) => parseFloat(page.style.height);
      const width = parseFloat(pages[number - 1].style.width);
      let top = pages.slice(0, number - 1).reduce((sum, page) => sum + height(page), 0) - scroller.scrollTop;
      let left = -scroller.scrollLeft;
      let [w, h] = [width, height(pages[number - 1])];
      const scaled = scroller.querySelector<HTMLElement>("[data-scaling]");
      const by = Number(/scale\(([\d.]+)\)/.exec(scaled?.style.transform ?? "")?.[1] ?? 1);
      if (scaled && by !== 1) {
        const [x, y] = scaled.style.transformOrigin.split(" ").map((v) => parseFloat(v));
        [left, top, w, h] = [x + (left - x) * by, y + (top - y) * by, w * by, h * by];
      }
      return { top, bottom: top + h, left, right: left + w, width: w, height: h } as DOMRect;
    });
    try {
      // At 100%, the pointer 300 down the pane is 700 into page 2 (pages are 800 tall), 300 into its width.
      scroller.scrollTop = 1200;
      fireEvent.scroll(scroller);

      fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true, clientX: 300, clientY: 300 });
      await within(toolbar).findByText("125%");

      // At 125%, page 2 starts at 1000, and 700 into it is 875 further: still 300 down the pane;
      // 300 into its width is 375: 75 scrolled across.
      expect(scroller.scrollTop).toBe(1575);
      expect(scroller.scrollLeft).toBe(75);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Links on the pages", () => {
  /** A PDF whose first page has these links. */
  function withLinks(links: pdf.PdfLink[]) {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => {
      const document = await opened!(bytes);
      return { ...document, page: async (number) => ({ ...(await document.page(number)), links: async () => (number === 1 ? links : []) }) };
    });
  }
  const box = { x: 60, y: 80, width: 100, height: 20 };

  it("a link to a website opens it in the browser", async () => {
    withLinks([{ ...box, url: "https://arxiv.org/abs/2501.12407" }]);
    await openPdf();

    await userEvent.click(await screen.findByRole("link", { name: "https://arxiv.org/abs/2501.12407" }));

    expect(api.openUrl).toHaveBeenCalledWith("https://arxiv.org/abs/2501.12407");
  });

  it("a link to another page goes to it", async () => {
    const scrolled = watchScrolling();
    withLinks([{ ...box, page: 3 }]);
    await openPdf();

    await userEvent.click(await screen.findByRole("link", { name: "Page 3" }));

    expect(scrolled[scrolled.length - 1]).toBe(3);
  });

  it("a link to a place on a page goes to where it is (like a reference at the end)", async () => {
    withLinks([{ ...box, page: 2, top: 400 }]);
    const toolbar = await openPdf();
    const page = await screen.findByRole("img", { name: "Page 2" });
    const scroller = page.parentElement!.parentElement!;
    // (Page 2 is 1000 pixels down; the reader is at 100%.)
    vi.spyOn(page, "getBoundingClientRect").mockImplementation(() => ({ top: 1000 - scroller.scrollTop }) as DOMRect);
    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));

    await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));

    expect(scroller.scrollTop).toBe(1000 + 400 - 12);
  });

  it("a link to another file next to the PDF opens it", async () => {
    vi.mocked(api.listFiles).mockResolvedValue([folder("Papers", [file("Papers/attention.pdf"), file("Papers/appendix.pdf")])]);
    withLinks([{ ...box, file: "appendix.pdf" }]);
    await openPdf();

    await userEvent.click(await screen.findByRole("link", { name: "appendix.pdf" }));

    expect(await screen.findByRole("tab", { name: "appendix.pdf", selected: true })).toBeInTheDocument();
  });

  it("a link is where it is on the page, at any zoom", async () => {
    withLinks([{ ...box, url: "https://example.com" }]);
    const toolbar = await openPdf();
    await within(toolbar).findByText("/ 3");
    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));
    await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));

    expect(await screen.findByRole("link", { name: "https://example.com" })).toHaveStyle({ left: "75px", top: "100px", width: "125px", height: "25px" });
  });

  it("while choosing an area or placing a note, links can't be clicked", async () => {
    withLinks([{ ...box, url: "https://example.com" }]);
    const toolbar = await openPdf();
    const link = await screen.findByRole("link", { name: "https://example.com" });

    await userEvent.click(within(toolbar).getByRole("button", { name: "Select an area" }));

    expect(link).toHaveClass("pointer-events-none");
  });
});

describe("Previewing where a link goes, like a reference", () => {
  // A citation in a paper ("[12]") is usually a link to its reference in the bibliography: hovering
  // it shows the reference as the paper has it, and the paper in Zotero, if it's there.
  const REFERENCE = "[12] A. Vaswani, N. Shazeer, et al. Attention is all you need. In NeurIPS, 2017.";
  const textAt = vi.fn(async () => REFERENCE);
  function withCitation(link: pdf.PdfLink = { x: 60, y: 80, width: 20, height: 12, page: 3, top: 400, left: 50 }) {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => {
      const document = await opened!(bytes);
      return {
        ...document,
        page: async (number) => ({ ...(await document.page(number)), textAt, links: async () => (number === 1 ? [link] : []) }),
      };
    });
  }
  beforeEach(() => {
    textAt.mockClear();
    vi.mocked(api.zoteroLibrary).mockResolvedValue({
      libraries: [
        {
          id: "user",
          name: "My Library",
          collections: [],
          items: [{ id: "VASW2017", title: "Attention Is All You Need", authors: ["Vaswani", "Shazeer"], year: 2017, kind: "conferencePaper", pdf: true }],
        },
      ],
    });
  });

  it("hovering a link to a place in the PDF shows the text there: the reference", async () => {
    withCitation();
    await openPdf();

    await userEvent.hover(await screen.findByRole("link", { name: "Page 3" }));

    expect(await screen.findByRole("tooltip")).toHaveTextContent(REFERENCE);
    expect(textAt).toHaveBeenCalledWith(400, 50);
  });

  it("a link to a figure shows the figure: its part of the page, drawn, down to its caption", async () => {
    const region = { x: 40, y: 380, width: 260, height: 200 };
    const figureAt = vi.fn(async () => region);
    const drawPart = vi.fn(async () => {});
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => {
      const document = await opened!(bytes);
      const link = { x: 60, y: 80, width: 40, height: 12, page: 3, top: 400, left: 50, figure: { name: "Figure 1" } };
      return { ...document, page: async (number) => ({ ...(await document.page(number)), textAt, figureAt, drawPart, links: async () => (number === 1 ? [link] : []) }) };
    });
    await openPdf();

    await userEvent.hover(await screen.findByRole("link", { name: "Page 3" }));

    const preview = await screen.findByRole("tooltip");
    expect(within(preview).getByRole("img", { name: "Figure on page 3" })).toBeInTheDocument();
    expect(figureAt).toHaveBeenCalledWith(400, 50, "Figure 1");
    await vi.waitFor(() => expect(drawPart).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), region, expect.any(Number)));
    expect(textAt).not.toHaveBeenCalled();
  });

  it("a reference to a paper in Zotero shows it, and Open opens it beside", async () => {
    withCitation();
    await openPdf();
    await userEvent.hover(await screen.findByRole("link", { name: "Page 3" }));

    const preview = await screen.findByRole("tooltip");
    await within(preview).findByText("In your Zotero library");
    expect(preview).toHaveTextContent("Attention Is All You Need");
    expect(preview).toHaveTextContent("Vaswani, Shazeer · 2017");
    await userEvent.click(within(preview).getByRole("button", { name: "Open" }));

    await vi.waitFor(() => expect(api.readZoteroPdf).toHaveBeenCalledWith("VASW2017"));
  });

  it("a paper added to Zotero while the PDF is open is found, without opening it again", async () => {
    const zotero = await vi.mocked(api.zoteroLibrary)();
    vi.mocked(api.zoteroLibrary).mockResolvedValue({ libraries: [{ ...zotero!.libraries[0], items: [] }] });
    withCitation();
    await openPdf();
    const link = await screen.findByRole("link", { name: "Page 3" });
    await userEvent.hover(link);
    await screen.findByRole("tooltip");
    await userEvent.unhover(link);
    await vi.waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());

    vi.mocked(api.zoteroLibrary).mockResolvedValue(zotero);
    await zoteroChangedOnDisk();
    await userEvent.hover(link);

    expect(await within(await screen.findByRole("tooltip")).findByText("In your Zotero library")).toBeInTheDocument();
  });

  it("a reference to a paper that isn't in Zotero shows only the reference", async () => {
    vi.mocked(api.zoteroLibrary).mockResolvedValue(null);
    withCitation();
    await openPdf();

    await userEvent.hover(await screen.findByRole("link", { name: "Page 3" }));

    const preview = await screen.findByRole("tooltip");
    expect(preview).toHaveTextContent(REFERENCE);
    expect(within(preview).queryByText("In your Zotero library")).not.toBeInTheDocument();
  });

  it("stays while the mouse is over it, and goes once it leaves", async () => {
    withCitation();
    await openPdf();
    const link = await screen.findByRole("link", { name: "Page 3" });
    await userEvent.hover(link);
    const preview = await screen.findByRole("tooltip");

    await userEvent.unhover(link);
    await userEvent.hover(preview);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    await userEvent.unhover(preview);
    await vi.waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });

  it("stays inside the reader: moved left when it would go past its right edge, above the link when past its bottom", async () => {
    withCitation();
    await openPdf();
    const link = await screen.findByRole("link", { name: "Page 3" });
    // (The reader shows 600 × 800; the preview would be at 500–820 across, 760–860 down.)
    const layout = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.hasAttribute("data-pdf-scroller")) return { left: 0, right: 600, top: 0, bottom: 800, width: 600, height: 800 } as DOMRect;
      if (this.getAttribute("role") === "tooltip") return { left: 500, right: 820, top: 760, bottom: 860, width: 320, height: 100 } as DOMRect;
      return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
    });

    await userEvent.hover(link);

    const preview = await screen.findByRole("tooltip");
    // (Above the link: back by its own height, the link's as drawn, and the gaps.)
    const above = 100 + Number.parseFloat(link.style.height) + 8;
    await vi.waitFor(() => expect(preview.style.transform).toBe(`translate(-228px, -${Math.round(above)}px)`));
    layout.mockRestore();
  });

  it("links to websites have no preview", async () => {
    withCitation({ x: 60, y: 80, width: 100, height: 20, url: "https://arxiv.org" });
    await openPdf();

    await userEvent.hover(await screen.findByRole("link", { name: "https://arxiv.org" }));
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

describe("Going back", () => {
  /** A PDF whose first page links to 400 down page 2; pages one after another, 800 tall (at 100%). */
  async function readingWithALink() {
    const opened = vi.mocked(pdf.openPdf).getMockImplementation();
    vi.mocked(pdf.openPdf).mockImplementation(async (bytes) => {
      const document = await opened!(bytes);
      const link = { x: 60, y: 80, width: 100, height: 20, page: 2, top: 400 };
      return { ...document, page: async (number) => ({ ...(await document.page(number)), links: async () => (number === 1 ? [link] : []) }) };
    });
    const toolbar = await openPdf();
    const first = await screen.findByRole("img", { name: "Page 1" });
    const scroller = first.parentElement!.parentElement!;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const number = Number((this as HTMLElement).dataset?.page ?? 0);
      if (!number || this.getAttribute("role") !== "img") return { top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 } as DOMRect;
      const top = (number - 1) * 800 - scroller.scrollTop;
      return { top, bottom: top + 800, left: 0, right: 600, width: 600, height: 800 } as DOMRect;
    });
    await within(toolbar).findByText("/ 3");
    await userEvent.click(within(toolbar).getByRole("button", { name: "Fit width" }));
    // Reading 200 down page 1.
    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    return { toolbar, scroller, spy };
  }

  it("there's no Back arrow until you've gone somewhere", async () => {
    const { spy } = await readingWithALink();
    try {
      expect(screen.queryByRole("button", { name: /^Back/ })).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("after following a link, Back goes to exactly where you were", async () => {
    const { scroller, spy } = await readingWithALink();
    try {
      await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));
      expect(scroller.scrollTop).toBe(800 + 400 - 12);

      await userEvent.click(screen.getByRole("button", { name: "Back to page 1" }));

      expect(scroller.scrollTop).toBe(200);
      expect(screen.getByRole("button", { name: /^Back/ })).toBeDisabled();

      await userEvent.click(screen.getByRole("button", { name: "Forward to page 2" }));
      expect(scroller.scrollTop).toBe(800 + 400 - 12);
    } finally {
      spy.mockRestore();
    }
  });

  it("goes back one step at a time, through page numbers typed too", async () => {
    const { toolbar, scroller, spy } = await readingWithALink();
    try {
      await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));
      const box = within(toolbar).getByRole("textbox", { name: "Page" });
      await userEvent.click(box);
      await userEvent.keyboard("{Control>}a{/Control}3{Enter}");

      await userEvent.click(screen.getByRole("button", { name: "Back to page 2" }));
      expect(scroller.scrollTop).toBe(800 + 400 - 12);
      await userEvent.click(screen.getByRole("button", { name: "Back to page 1" }));
      expect(scroller.scrollTop).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });

  it("⌘[ and the mouse's back button go back too", async () => {
    const { scroller, spy } = await readingWithALink();
    try {
      await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));
      fireEvent.keyDown(scroller, { key: "[", metaKey: true });
      expect(scroller.scrollTop).toBe(200);

      await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));
      fireEvent.mouseUp(scroller, { button: 3 });
      expect(scroller.scrollTop).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });

  it("Back is still there after zooming, and goes to the same place in the text", async () => {
    const { toolbar, scroller, spy } = await readingWithALink();
    try {
      await userEvent.click(await screen.findByRole("link", { name: "Page 2" }));
      await userEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
      spy.mockImplementation(function (this: Element) {
        const number = Number((this as HTMLElement).dataset?.page ?? 0);
        if (!number || this.getAttribute("role") !== "img") return { top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 } as DOMRect;
        const top = (number - 1) * 1000 - scroller.scrollTop;
        return { top, bottom: top + 1000, left: 0, right: 750, width: 750, height: 1000 } as DOMRect;
      });

      await userEvent.click(screen.getByRole("button", { name: "Back to page 1" }));

      // 200 down page 1 at 100% is 250 at 125%.
      expect(scroller.scrollTop).toBe(250);
    } finally {
      spy.mockRestore();
    }
  });
});
