import { mdiArrowLeft, mdiArrowRight, mdiClose, mdiCloseBoxMultipleOutline } from "@mdi/js";
import { Icon } from "@mdi/react";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { IconButton } from "../ui/IconButton";
import { Menu, type MenuItem } from "../ui/Menu";
import { isLinux, isMac } from "../ui/platform";
import { AppMenuButton, WindowButtons } from "../ui/WindowControls";
import { type SwipeDirection, useSwipe } from "../ui/swipe";
import {
  closeGroup,
  type Drop,
  focusGroup,
  groups,
  type Group,
  type Layout,
  moveTab,
  type Pane,
  resize,
  placeTab,
  type Side,
  tabFor,
  showTab,
  type Split,
  type Tab,
  type TabPlace,
  closeTab,
  closeTabs,
  keepTab,
  isDataFile,
} from "./layout";

type Props = {
  layout: Layout;
  onChange: (change: (layout: Layout) => Layout) => void;
  /** What a tab shows. */
  content: (tab: Tab, group: Group) => ReactNode;
  /** What a pane without tabs shows. */
  empty: ReactNode;
  /** A tab's name. */
  label: (tab: Tab) => string;
  /** A tab's tooltip, like a note's path. */
  title?: (tab: Tab) => string;
  /** What a tab's right-click menu offers (none: no menu). */
  tabMenu?: (tab: Tab) => MenuItem[];
  /**
   * The tab row is the top of the window (it drags it): the top left pane leaves room for the
   * window's buttons (on a Mac) when nothing else is under them.
   */
  roomForWindowButtons?: boolean;
  /** On Linux: the top right pane has the window's buttons (nothing else is in that corner). */
  windowButtonsHere?: boolean;
  /**
   * Going back and forward in a pane: where Back and Forward go (said as "Intro.typ", "page 3"),
   * if anywhere, and going there.
   */
  navigation?: (group: Group) => { back?: string; forward?: string; go: (direction: SwipeDirection) => void };
};

/** Whether a pane is at the window's top left (where a Mac's window buttons are) or top right. */
type Place = { topLeft?: boolean; topRight?: boolean };

/** What's being dragged: a tab (from any pane), or a note (from the explorer). One at a time. */
let dragging: { tab: TabPlace } | { note: string } | null = null;

/** A note is dragged from the explorer: dropped on a pane, it opens there (at an edge: beside). */
export function startDraggingNote(path: string) {
  dragging = { note: path };
}

export function stopDragging() {
  dragging = null;
}

/** The file being dragged from the explorer, if one is. */
export const draggedNote = () => (dragging && "note" in dragging ? dragging.note : null);

/** Where a tab dropped on a pane's content goes: its edges split it, its middle adds it there. */
function dropSide(element: HTMLElement, x: number, y: number, edge = 0.25): Side | "middle" {
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height) return "middle";
  const across = (x - box.left) / box.width;
  const down = (y - box.top) / box.height;
  if (across < edge) return "left";
  if (across > 1 - edge) return "right";
  if (down < edge) return "up";
  if (down > 1 - edge) return "down";
  return "middle";
}

/**
 * A tab whose content takes files dropped on it (a board, or a Typst note a data file is dropped
 * on, which writes the code reading it): only the pane's narrow edges split it.
 */
const takesDrops = (tab: Tab | undefined) =>
  tab?.kind === "board" || (tab?.kind === "note" && tab.path.toLowerCase().endsWith(".typ") && isDataFile(draggedNote() ?? ""));
const edgeFor = (tab: Tab | undefined) => (takesDrops(tab) ? 0.08 : 0.25);

/**
 * The window's panes, like VS Code's: each has tabs (click to show, × or middle-click to close,
 * drag to reorder or into another pane), and the lines between panes can be dragged to resize
 * them. Panes are made by dragging: a tab, or a note from the explorer, dropped at a pane's edge
 * splits it. A pane goes with its last tab, or with its "Close pane" button.
 */
export function Panes(props: Props) {
  return <PaneView pane={props.layout.root} {...props} topLeft={props.roomForWindowButtons} topRight={props.windowButtonsHere} />;
}

function PaneView({ pane, ...props }: Props & Place & { pane: Pane }) {
  return pane.kind === "group" ? <GroupView group={pane} {...props} /> : <SplitView split={pane} {...props} />;
}

function SplitView({ split: node, topLeft, topRight, ...props }: Props & Place & { split: Split }) {
  const box = useRef<HTMLDivElement>(null);
  const row = node.direction === "row";

  function startResize(event: React.PointerEvent, at: number) {
    event.preventDefault();
    const container = box.current!.getBoundingClientRect();
    const length = row ? container.width : container.height;
    const start = row ? event.clientX : event.clientY;
    const [before, after] = [node.sizes[at - 1], node.sizes[at]];
    const onMove = (move: PointerEvent) => {
      const moved = ((row ? move.clientX : move.clientY) - start) / (length || 1);
      // Each pane keeps at least a little room.
      const least = 0.1 * (before + after);
      const first = Math.min(before + after - least, Math.max(least, before + moved));
      const sizes = [...node.sizes];
      sizes[at - 1] = first;
      sizes[at] = before + after - first;
      props.onChange((layout) => resize(layout, node.id, sizes));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove(row ? "resizing-row" : "resizing-column");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    document.body.classList.add(row ? "resizing-row" : "resizing-column");
  }

  return (
    <div ref={box} className={`flex h-full min-h-0 w-full min-w-0 ${row ? "flex-row" : "flex-col"}`}>
      {node.children.map((child, i) => (
        <Fragment key={child.id}>
          {i > 0 && (
            <div
              role="separator"
              aria-orientation={row ? "vertical" : "horizontal"}
              aria-label="Resize panes"
              onPointerDown={(event) => startResize(event, i)}
              className={`group/divider relative shrink-0 ${row ? "w-px cursor-col-resize" : "h-px cursor-row-resize"} bg-neutral-200`}
            >
              {/* A wider area to grab than the hairline. */}
              <span className={`absolute ${row ? "inset-y-0 -left-1 -right-1" : "inset-x-0 -top-1 -bottom-1"} group-hover/divider:bg-neutral-300/40`} />
            </div>
          )}
          <div style={{ flexGrow: node.sizes[i], flexShrink: 1, flexBasis: 0 }} className="flex min-h-0 min-w-0">
            <PaneView
              pane={child}
              {...props}
              topLeft={topLeft && i === 0}
              topRight={topRight && i === (row ? node.children.length - 1 : 0)}
            />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/** Back or Forward, at the left of a pane's tabs: a small arrow, where it goes in its tooltip. */
function StepButton({ direction, to, onClick }: { direction: SwipeDirection; to?: string; onClick: () => void }) {
  const name = direction === "back" ? "Back" : "Forward";
  const label = to ? `${name} to ${to}` : name;
  return (
    <button
      onClick={onClick}
      disabled={!to}
      aria-label={label}
      title={label}
      className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-neutral-400 transition-colors hover:text-neutral-800 disabled:text-neutral-200"
    >
      <Icon path={direction === "back" ? mdiArrowLeft : mdiArrowRight} size="14px" />
    </button>
  );
}

function GroupView({ group, layout, onChange, content, empty, label, title, tabMenu, topLeft, topRight, navigation }: Props & Place & { group: Group }) {
  /** A tab's right-click menu: for which tab, and where. */
  const [menu, setMenu] = useState<{ tab: Tab; index: number; at: { x: number; y: number } }>();
  const active = layout.active === group.id;
  const panel = useRef<HTMLDivElement>(null);
  /** Where a dragged tab would go: an edge of this pane, its middle, or before a tab. */
  const [dropAt, setDropAt] = useState<Side | "middle" | null>(null);
  const [beforeTab, setBeforeTab] = useState<number | null>(null);
  const tab = group.tabs[group.active];
  // Back and Forward: the arrows, a two-finger swipe sideways, the mouse's buttons.
  const steps = navigation?.(group);
  const can = (direction: SwipeDirection) => !!steps?.[direction];
  const [pull, setPull] = useState<{ direction: SwipeDirection; amount: number } | null>(null);
  useSwipe(panel, {
    onSwipe: (direction) => can(direction) && steps?.go(direction),
    onPull: (direction, amount) => setPull(amount && can(direction) ? { direction, amount } : null),
  });

  const drop = (to: Drop) => {
    const from = dragging;
    dragging = null;
    setDropAt(null);
    setBeforeTab(null);
    if (!from) return;
    if ("tab" in from) onChange((current) => moveTab(current, from.tab, to));
    else onChange((current) => placeTab(current, tabFor(from.note), to));
  };

  return (
    <section
      aria-label="Pane"
      data-active={active}
      onMouseDownCapture={() => !active && onChange((current) => focusGroup(current, group.id))}
      onFocusCapture={() => !active && onChange((current) => focusGroup(current, group.id))}
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      <div
        role="tablist"
        aria-label="Tabs"
        onDragOver={(event) => {
          if (!dragging) return;
          event.preventDefault();
          setBeforeTab(group.tabs.length);
        }}
        onDragEnter={(event) => dragging && event.preventDefault()}
        onDragLeave={() => setBeforeTab(null)}
        onDrop={(event) => {
          event.preventDefault();
          drop({ group: group.id, index: beforeTab ?? group.tabs.length });
        }}
        // (Its empty part moves the window: there's no title bar.)
        data-tauri-drag-region
        className={`flex h-8 shrink-0 items-center gap-0.5 border-b border-neutral-100 pr-1 ${topLeft && isMac ? "pl-20" : "pl-1"} ${
          active ? "" : "opacity-80"
        }`}
      >
        {isLinux && topLeft && <AppMenuButton />}
        {steps && (steps.back || steps.forward) && (
          // (Small and quiet: Forward only once you've gone back.)
          <div className="flex shrink-0 items-center">
            <StepButton direction="back" to={steps.back} onClick={() => steps.go("back")} />
            {steps.forward && <StepButton direction="forward" to={steps.forward} onClick={() => steps.go("forward")} />}
          </div>
        )}
        <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-x-auto">
          {group.tabs.map((t, i) => {
            const name = label(t);
            const shown = i === group.active;
            return (
              <div
                key={"path" in t ? t.path : t.kind}
                role="tab"
                aria-label={name}
                aria-selected={shown}
                aria-description={t.preview ? "Preview" : undefined}
                title={title?.(t) ?? name}
                draggable
                tabIndex={shown ? 0 : -1}
                onClick={() => onChange((current) => showTab(current, group.id, i))}
                onDoubleClick={() => onChange((current) => keepTab(current, t))}
                onAuxClick={(event) => event.button === 1 && onChange((current) => closeTab(current, group.id, i))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ tab: t, index: i, at: { x: event.clientX, y: event.clientY } });
                }}
                onDragStart={(event) => {
                  dragging = { tab: { group: group.id, index: i } };
                  event.dataTransfer?.setData("text/plain", name);
                  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => {
                  dragging = null;
                  setDropAt(null);
                  setBeforeTab(null);
                }}
                onDragOver={(event) => {
                  if (!dragging) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const box = event.currentTarget.getBoundingClientRect();
                  setBeforeTab(box.width && event.clientX > box.left + box.width / 2 ? i + 1 : i);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  drop({ group: group.id, index: beforeTab ?? i });
                }}
                className={`group/tab relative flex h-6 max-w-48 shrink-0 cursor-default items-center gap-1 rounded-md pr-1 pl-2 text-xs select-none ${
                  shown ? "bg-neutral-100 text-neutral-800" : "text-neutral-500 hover:bg-neutral-50 hover:text-neutral-700"
                }`}
              >
                {beforeTab === i && <span className="absolute inset-y-1 -left-0.5 w-0.5 rounded bg-accent-500" />}
                {beforeTab === i + 1 && i === group.tabs.length - 1 && (
                  <span className="absolute inset-y-1 -right-0.5 w-0.5 rounded bg-accent-500" />
                )}
                <span className={`truncate ${t.preview ? "italic" : ""}`}>{name}</span>
                <button
                  aria-label={`Close ${name}`}
                  title="Close"
                  onClick={(event) => {
                    event.stopPropagation();
                    onChange((current) => closeTab(current, group.id, i));
                  }}
                  className={`flex size-4 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700 ${
                    shown ? "" : "opacity-0 group-hover/tab:opacity-100"
                  }`}
                >
                  <Icon path={mdiClose} size="12px" />
                </button>
              </div>
            );
          })}
        </div>
        {groups(layout).length > 1 && (
          <IconButton small icon={mdiCloseBoxMultipleOutline} label="Close pane" onClick={() => onChange((current) => closeGroup(current, group.id))} />
        )}
        {isLinux && topRight && <WindowButtons />}
      </div>
      <div
        ref={panel}
        role="tabpanel"
        aria-label={tab ? label(tab) : "Empty pane"}
        onDragOver={(event) => {
          if (!dragging) return;
          const side = group.tabs.length ? dropSide(panel.current!, event.clientX, event.clientY, edgeFor(tab)) : "middle";
          // (A file dropped on a board, away from its edges, is the board's: it becomes a card.)
          if (side === "middle" && takesDrops(tab) && "note" in dragging) return setDropAt(null);
          event.preventDefault();
          setDropAt(side);
        }}
        // (Safari only lets a drop happen where the drag's arrival is accepted too.)
        onDragEnter={(event) => dragging && event.preventDefault()}
        onDragLeave={(event) => {
          if (!panel.current?.contains(event.relatedTarget as Node)) setDropAt(null);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const side = dropSide(panel.current!, event.clientX, event.clientY, edgeFor(tab));
          if (side === "middle" && takesDrops(tab) && dragging && "note" in dragging) return;
          drop(side === "middle" ? { group: group.id, index: group.tabs.length } : { group: group.id, side });
        }}
        // (The mouse's back and forward buttons.)
        onMouseUp={(event) => {
          const direction = event.button === 3 ? "back" : event.button === 4 ? "forward" : null;
          if (direction && can(direction)) steps?.go(direction);
        }}
        // (A layer of its own: nothing in a note or PDF, like a PDF's note marks, can go over the floating sidebar.)
        className="relative isolate min-h-0 flex-1"
      >
        {tab ? content(tab, group) : empty}
        {pull && (
          // (Swiping: an arrow comes in from the side it goes to, until it goes.)
          <div
            aria-hidden
            className={`pointer-events-none absolute top-1/2 z-20 flex size-9 items-center justify-center rounded-full bg-white text-neutral-600 shadow-[0_1px_6px_rgba(0,0,0,0.18)] ${
              pull.direction === "back" ? "left-2" : "right-2"
            }`}
            style={{
              opacity: pull.amount,
              transform: `translate(${(pull.direction === "back" ? -1 : 1) * (1 - pull.amount) * 24}px, -50%) scale(${0.7 + pull.amount * 0.3})`,
            }}
          >
            <Icon path={pull.direction === "back" ? mdiArrowLeft : mdiArrowRight} size="18px" />
          </div>
        )}
        {dropAt && (
          <div
            className={`pointer-events-none absolute rounded-md bg-accent-500/10 ring-1 ring-accent-500/50 ${
              {
                middle: "inset-1",
                left: "inset-y-1 left-1 w-1/2",
                right: "inset-y-1 right-1 w-1/2",
                up: "inset-x-1 top-1 h-1/2",
                down: "inset-x-1 bottom-1 h-1/2",
              }[dropAt]
            }`}
          />
        )}
      </div>
      {menu && (
        <Menu
          label={label(menu.tab)}
          at={menu.at}
          items={[...closingItems(group, menu.index, (close) => onChange((current) => closeTabs(current, group.id, menu.index, close))), ...(tabMenu?.(menu.tab) ?? []).map((item, n) => (n === 0 ? { ...item, divider: true } : item))]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </section>
  );
}

/** A tab's right-click menu's closing items, like VS Code's; one that would close nothing can't be chosen. */
function closingItems(group: Group, index: number, close: (which: (i: number) => boolean) => void): MenuItem[] {
  const count = group.tabs.length;
  return [
    { label: "Close", run: () => close((i) => i === index) },
    { label: "Close Others", disabled: count < 2, run: () => close((i) => i !== index) },
    { label: "Close to the Right", disabled: index === count - 1, run: () => close((i) => i > index) },
    { label: "Close to the Left", disabled: index === 0, run: () => close((i) => i < index) },
    { label: "Close All", run: () => close(() => true) },
  ];
}
