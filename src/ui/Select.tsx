import { mdiCheck, mdiChevronDown } from "@mdi/js";
import { Icon } from "@mdi/react";
import { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { itemStyle } from "./Menu";
import { isLinux } from "./platform";

type Props = {
  value: string | undefined;
  onChange: (value: string) => void;
  /** `<option>`s, and `<optgroup>`s of them, as in a `<select>`. */
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
};

/**
 * A drop-down list: the native `<select>`, except on Linux. There, WebKitGTK opens it as a menu of
 * GTK's, in the system's theme (dark, in a light app), and that menu taking the focus closes it at
 * once in some places (the format toolbar): the app draws its own instead, like its other menus.
 */
export function Select(props: Props) {
  if (!isLinux) {
    const { value, onChange, children, ...rest } = props;
    return (
      <select value={value} onChange={(event) => onChange(event.target.value)} {...rest}>
        {children}
      </select>
    );
  }
  return <DrawnSelect {...props} />;
}

type Entry = { kind: "option"; value: string; label: string; disabled?: boolean } | { kind: "group"; label: string };

const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : ""))
    .join("");

/** The options in a `<select>`'s children, with their groups' names in between. */
function entries(children: ReactNode): Entry[] {
  return Children.toArray(children).flatMap((child): Entry[] => {
    if (!isValidElement<{ children?: ReactNode; value?: string; label?: string; disabled?: boolean }>(child)) return [];
    if (child.type === Fragment) return entries(child.props.children);
    if (child.type === "optgroup") return [{ kind: "group", label: child.props.label ?? "" }, ...entries(child.props.children)];
    if (child.type !== "option") return [];
    const label = text(child.props.children);
    return [{ kind: "option", value: child.props.value ?? label, label, disabled: child.props.disabled }];
  });
}

const LIST_HEIGHT = 288;

function DrawnSelect({ value, onChange, children, className, disabled, ...labels }: Props) {
  const all = entries(children);
  const options = all.filter((entry) => entry.kind === "option");
  const chosen = options.find((option) => option.value === value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number }>();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });

  function show() {
    const box = button.current!.getBoundingClientRect();
    // Below it, or above if there's no room below (and more above).
    const below = window.innerHeight - box.bottom;
    const up = below < LIST_HEIGHT && box.top > below;
    setPlace({ left: box.left, width: box.width, ...(up ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }) });
    setActive(Math.max(0, options.findIndex((option) => option.value === value)));
    setOpen(true);
  }

  function pick(option: Entry & { kind: "option" }) {
    setOpen(false);
    if (option.value !== value) onChange(option.value);
  }

  // The chosen one in view as it opens.
  useLayoutEffect(() => {
    if (open) list.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "center" });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const inside = (target: EventTarget | null) =>
      target instanceof Node && (button.current?.contains(target) || list.current?.contains(target));
    const onMouseDown = (event: MouseEvent) => !inside(event.target) && close();
    const onScroll = (event: Event) => !inside(event.target) && close();
    // The keyboard while it's open (wherever the focus is: clicking it leaves it where it was).
    const onKeyDown = (event: KeyboardEvent) => {
      const handled = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      const step = (by: number) =>
        setActive((at) => {
          for (let next = at + by; next >= 0 && next < options.length; next += by) if (!options[next].disabled) return next;
          return at;
        });
      if (event.key === "Escape" || event.key === "Tab") return handled(), close();
      if (event.key === "ArrowDown") return handled(), step(1);
      if (event.key === "ArrowUp") return handled(), step(-1);
      if (event.key === "Home") return handled(), setActive(0);
      if (event.key === "End") return handled(), setActive(options.length - 1);
      if (event.key === "Enter" || event.key === " ") {
        handled();
        const option = options[activeRef.current];
        if (option && !option.disabled) pick(option);
        return;
      }
      // Typing a name goes to it.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        handled();
        const now = Date.now();
        typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + event.key.toLowerCase(), at: now };
        const found = options.findIndex((option) => option.label.toLowerCase().startsWith(typed.current.text));
        if (found >= 0) setActive(found);
      }
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
    // (options are read fresh: they're the same while it's open.)
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  // A click in the list is the list's: what it's in (a popover, a dialog) doesn't close, and the
  // focus stays where it was (in the note, for the format toolbar's).
  const keep = (element: HTMLDivElement | null) => {
    if (!element || element.dataset.kept) return;
    element.dataset.kept = "true";
    for (const type of ["pointerdown", "mousedown"]) {
      element.addEventListener(type, (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        {...labels}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            show();
          }
        }}
        className={`inline-flex items-center gap-1 text-left ${className ?? ""}`}
      >
        <span className="min-w-0 flex-1 truncate">{chosen?.label ?? value ?? ""}</span>
        <Icon path={mdiChevronDown} size="14px" className="shrink-0 opacity-50" />
      </button>
      {open &&
        place &&
        createPortal(
          <div
            ref={(element) => {
              list.current = element;
              keep(element);
            }}
            role="listbox"
            aria-label={labels["aria-label"]}
            style={{ left: place.left, top: place.top, bottom: place.bottom, minWidth: place.width, maxHeight: LIST_HEIGHT }}
            className="fixed z-[60] max-w-80 overflow-y-auto rounded-lg bg-white p-1 text-[13px] shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
          >
            {all.map((entry, index) => {
              if (entry.kind === "group")
                return (
                  <p key={`group-${index}`} className="px-2 pt-1.5 pb-0.5 text-[11px] tracking-wide text-neutral-400 uppercase">
                    {entry.label}
                  </p>
                );
              const at = options.indexOf(entry);
              const selected = entry.value === value;
              return (
                <button
                  key={`${entry.value}-${index}`}
                  type="button"
                  role="option"
                  data-index={at}
                  aria-selected={selected}
                  disabled={entry.disabled}
                  onMouseEnter={() => setActive(at)}
                  onClick={() => pick(entry)}
                  className={`${itemStyle} whitespace-nowrap ${entry.disabled ? "text-neutral-300" : "text-neutral-700"} ${
                    at === active ? "bg-neutral-100" : ""
                  }`}
                >
                  <span className="w-4 shrink-0">{selected && <Icon path={mdiCheck} size="15px" className="text-neutral-500" />}</span>
                  <span className="truncate">{entry.label}</span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
