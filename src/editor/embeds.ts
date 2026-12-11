// Obsidian's embeds of notes (see tests/wikilinks.test.tsx › An embed): `![[Ideas]]` on a line of
// its own shows that note's text in place of the line, styled as in the editor but not editable
// there; `![[Paper#Methods]]` shows only that heading's section, `![[Paper#^p-1a2b]]` only that
// paragraph. Its name, above it, opens it. The code shows while the cursor is on its line.
// Obsidian writes them as Markdown links too, when its wikilinks are turned off:
// `![Ideas](Ideas.md)`, `![Paper](Paper.md#methods)`. (Pictures are shown by images.ts.)

import { EditorState, Facet, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { editorFeatures } from "./features";
import { type Format, noteFormat } from "./formatting";
import { findPart } from "./linkParts";
import { followLinkTarget, notePath, partOf, resolvePath, textOf, workspaceFilePaths } from "./noteLinks";
import { parseWikilink, resolveWikilink } from "./wikilinks";

/** `![[…]]` alone on its line; pictures are left to images.ts. */
const EMBED = /^ {0,3}!\[\[([^[\]\n]+)\]\]\s*$/;
const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
/** `![name](address)` alone on its line: an embed when the address is a note. */
const MARKDOWN_EMBED = /^ {0,3}!\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^)\s]+))\s*\)\s*$/;

/** The notes an embed is shown inside (itself in a note, in a note…): one of them isn't shown again. */
const shownIn = Facet.define<string[], string[]>({ combine: (values) => values[0] ?? [] });

const nameOf = (path: string) => path.split("/").pop()!;

/** The text of a part of a note: a heading's section (to the next heading as big or bigger), or a paragraph. */
function partText(text: string, format: Format, part: string) {
  const found = findPart(text, format, part);
  if (!found) return null;
  const marker = format === "markdown" ? "#" : "=";
  const heading = new RegExp(`^(\\${marker}{1,6})\\s`).exec(text.slice(found.from));
  if (!heading) return text.slice(found.from, found.to);
  const level = heading[1].length;
  const next = new RegExp(`^\\${marker}{1,${level}}\\s`, "m");
  const after = text.indexOf("\n", found.from);
  if (after < 0) return text.slice(found.from);
  const end = next.exec(text.slice(after + 1));
  return text.slice(found.from, end ? after + 1 + end.index : text.length).trimEnd();
}

class NoteEmbed extends WidgetType {
  private shown: EditorView | null = null;
  private destroyed = false;

  constructor(
    /** The note shown (null when there's none), and its part. */
    readonly path: string | null,
    readonly part: string | undefined,
    /** What the embed names, said when there's no such note. */
    readonly target: string,
    readonly chain: string[],
  ) {
    super();
  }

  eq(other: NoteEmbed) {
    return other.path === this.path && other.part === this.part && other.target === this.target;
  }

  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-embed";
    const { target, part } = this;
    const say = (message: string) => {
      box.replaceChildren(Object.assign(document.createElement("span"), { className: "cm-embed-missing", textContent: message }));
    };
    const path = this.path;
    const format = path ? noteFormat(path) : null;
    if (!path || !format) {
      say(`Note not found: ${target}`);
      return box;
    }
    if (this.chain.includes(path)) {
      say(`${nameOf(path)} is already shown here`);
      return box;
    }
    const open = document.createElement("button");
    open.type = "button";
    open.className = "cm-embed-name";
    open.textContent = part ? `${nameOf(path)} › ${part.replace(/^\^/, "")}` : nameOf(path);
    open.setAttribute("aria-label", `Open ${nameOf(path)}`);
    open.addEventListener("mousedown", (event) => event.preventDefault());
    open.addEventListener("click", () => followLinkTarget(part ? { path, part } : { path }));
    const body = document.createElement("div");
    box.append(open, body);
    textOf(path).then(
      (text) => {
        if (this.destroyed) return;
        const shown = part ? partText(text, format, part.split("#").filter(Boolean).pop()!) : text;
        if (shown === null) return say(`Couldn't find “${part}” in ${nameOf(path)}`);
        this.shown = new EditorView({
          parent: body,
          state: EditorState.create({
            doc: shown,
            extensions: [
              EditorState.readOnly.of(true),
              EditorView.editable.of(false),
              EditorView.contentAttributes.of({ "aria-label": `Shown from ${nameOf(path)}` }),
              notePath.of(path),
              shownIn.of([...this.chain, path]),
              editorFeatures(format, { inCard: true, readOnly: true }),
            ],
          }),
        });
      },
      () => say(`Note not found: ${target}`),
    );
    return box;
  }

  destroy() {
    this.destroyed = true;
    this.shown?.destroy();
    this.shown = null;
  }

  ignoreEvent() {
    return true;
  }
}

/** The embed of a note written on a line, if there's one. */
function embedOn(text: string, note: string, chain: string[]) {
  const wiki = EMBED.exec(text);
  if (wiki) {
    const { target, part } = parseWikilink(wiki[1]);
    if (PICTURE.test(target)) return null;
    const path = target ? resolveWikilink(note, target, workspaceFilePaths()) : note;
    return new NoteEmbed(path, part, target, chain);
  }
  const markdown = MARKDOWN_EMBED.exec(text);
  const address = markdown?.[1] ?? markdown?.[2];
  const path = address ? resolvePath(note, address, true) : null;
  if (!address || !path || !noteFormat(path)) return null;
  return new NoteEmbed(path, partOf(address, true), address.split("#")[0], chain);
}

function findEmbeds(state: EditorState): DecorationSet {
  const note = state.facet(notePath);
  const chain = [...state.facet(shownIn), note];
  const head = state.selection.main.head;
  const found: Range<Decoration>[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    if (!line.text.trimStart().startsWith("![")) continue;
    // (While the cursor is on its line, the code shows, to change it.)
    if (!state.readOnly && head >= line.from && head <= line.to) continue;
    const widget = embedOn(line.text, note, chain);
    if (widget) found.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
  }
  return Decoration.set(found);
}

/** Obsidian's embeds of notes, in Markdown notes. */
export function noteEmbeds() {
  return [
    StateField.define<DecorationSet>({
      create: findEmbeds,
      update: (value, transaction) => (transaction.docChanged || transaction.selection ? findEmbeds(transaction.state) : value),
      provide: (f) => EditorView.decorations.from(f),
    }),
    EditorView.theme({
      ".cm-embed": { margin: "6px 0", padding: "4px 0 4px 14px", borderLeft: "2px solid #e5e5e5" },
      ".cm-embed-name": { fontSize: "12px", color: "#a3a3a3", cursor: "pointer", background: "none", border: "none", padding: "0" },
      ".cm-embed-name:hover": { color: "#404040" },
      ".cm-embed-missing": { fontSize: "13px", color: "#a3a3a3", lineHeight: "1.6" },
    }),
  ];
}
