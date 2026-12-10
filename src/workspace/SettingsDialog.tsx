import { mdiClose } from "@mdi/js";
import { useEffect, useId, useRef, useState } from "react";
import * as api from "../api";
import type { EditorSettings, ExplorerLayout } from "../api";
import { SYSTEM_CODE_FONT } from "../ui/codeFont";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/Select";

type Props = {
  settings: EditorSettings;
  onChange: (settings: EditorSettings) => void;
  /** Whether VS Code is on the computer (not known yet: undefined). */
  vsCodeFound?: boolean;
  /** The open workspace's sidebar side (kept for that workspace). */
  sidebarSide: ExplorerLayout["side"];
  onSidebarSideChange: (side: ExplorerLayout["side"]) => void;
  onClose: () => void;
};

/**
 * Settings for how the app behaves in every workspace, and for the open workspace, in a floating
 * card over the window.
 */
export function SettingsDialog({ settings, onChange, vsCodeFound, sidebarSide, onSidebarSideChange, onClose }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const [fonts, setFonts] = useState<string[]>([]);

  useEffect(() => {
    api.listFonts().then(setFonts, () => {});
  }, []);

  useEffect(() => {
    card.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      // Taken here: left unhandled, the Mac also gets it, and leaves full screen.
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/10 pt-[15vh]" onMouseDown={onClose}>
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        className="w-[26rem] max-w-[calc(100vw-2rem)] rounded-xl bg-white p-4 shadow-[0_4px_24px_rgba(0,0,0,0.12)] outline-none"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 id="settings-title" className="text-sm font-semibold text-neutral-800">
            Settings
          </h2>
          <IconButton icon={mdiClose} label="Close" onClick={onClose} />
        </div>
        <h3 className="mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">Editor</h3>
        <Toggle
          label="Block handles"
          description="Show a handle beside each block, to drag it somewhere else."
          checked={settings.blockHandles}
          onChange={(blockHandles) => onChange({ ...settings, blockHandles })}
        />
        <CodeFont fonts={fonts} value={settings.codeFont ?? null} onChange={(codeFont) => onChange({ ...settings, codeFont })} />
        <h3 className="mt-3 mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">Boards</h3>
        <Choice
          label="Background"
          options={[
            { value: "plain", label: "Plain" },
            { value: "grid", label: "Grid" },
          ]}
          value={settings.boardBackground}
          onChange={(boardBackground) => onChange({ ...settings, boardBackground })}
        />
        <h3 className="mt-3 mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">Zotero</h3>
        <ZoteroFolder />
        <h3 className="mt-3 mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">Developer</h3>
        <Toggle
          label="Open in VS Code"
          description={
            vsCodeFound === false
              ? "VS Code wasn't found on this computer."
              : "In the right-click menus of files, folders and tabs."
          }
          checked={settings.openInVsCode ?? false}
          onChange={(openInVsCode) => onChange({ ...settings, openInVsCode })}
        />
        <h3 className="mt-3 mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">This workspace</h3>
        <Choice
          label="Sidebar"
          options={[
            { value: "left", label: "Left" },
            { value: "right", label: "Right" },
          ]}
          value={sidebarSide}
          onChange={onSidebarSideChange}
        />
      </div>
    </div>
  );
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-md py-2">
      <div>
        <div id={id} className="text-sm text-neutral-800">
          {label}
        </div>
        <div className="text-xs text-neutral-500">{description}</div>
      </div>
      <button
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-neutral-800" : "bg-neutral-300"}`}
      >
        <span
          className={`absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform ${
            checked ? "translate-x-4" : ""
          }`}
        />
      </button>
    </div>
  );
}

/** The font code is written in: the app's own (JetBrains Mono), the system's, or one on the computer. */
function CodeFont({ fonts, value, onChange }: { fonts: string[]; value: string | null; onChange: (font: string | null) => void }) {
  const id = useId();
  const others = fonts.filter((font) => font !== "JetBrains Mono" && font !== "Menlo");
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div>
        <div id={id} className="text-sm text-neutral-800">
          Code font
        </div>
        <div className="text-xs text-neutral-500">For Typst's code, code blocks and inline code.</div>
      </div>
      <Select
        aria-labelledby={id}
        value={value ?? ""}
        onChange={(value) => onChange(value || null)}
        className="w-40 shrink-0 rounded-md bg-neutral-100 px-2 py-1 text-xs text-neutral-800 outline-none focus:ring-1 focus:ring-neutral-300"
      >
        <option value="">JetBrains Mono (default)</option>
        <option value={SYSTEM_CODE_FONT}>System (SF Mono)</option>
        <option value="Menlo">Menlo</option>
        {value && value !== SYSTEM_CODE_FONT && value !== "Menlo" && !others.includes(value) && <option value={value}>{value}</option>}
        {others.length > 0 && (
          <optgroup label="On this computer">
            {others.map((font) => (
              <option key={font} value={font}>
                {font}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
    </div>
  );
}

/** Zotero's data folder: the one found, or one chosen (for when it isn't found). */
function ZoteroFolder() {
  const [folder, setFolder] = useState<api.ZoteroFolder>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.zoteroFolder().then(setFolder, () => {});
  }, []);

  async function choose(path: string | null) {
    setError(undefined);
    try {
      await api.chooseZoteroFolder(path);
      setFolder(await api.zoteroFolder());
    } catch (reason) {
      setError(String(reason));
    }
  }
  async function pick() {
    const path = await api.pickFolder();
    if (path) await choose(path);
  }

  const button = "rounded-md bg-neutral-100 px-2 py-1 text-xs text-neutral-800 hover:bg-neutral-200";
  return (
    <div className="py-2">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm text-neutral-800">Data folder</div>
          {folder && (
            <div className="truncate text-xs text-neutral-500" title={folder.path ?? undefined}>
              {folder.path ?? "Not found"}
            </div>
          )}
          {folder?.path && !folder.chosen && <div className="text-xs text-neutral-400">Found automatically</div>}
        </div>
        <div className="flex shrink-0 gap-1">
          <button onClick={pick} className={button}>
            Choose…
          </button>
          {folder?.chosen && (
            <button onClick={() => choose(null)} className={button}>
              Automatic
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

/** One of a few options, side by side (like a segmented control). */
function Choice<Value extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div id={id} className="text-sm text-neutral-800">
        {label}
      </div>
      <div role="radiogroup" aria-labelledby={id} className="flex rounded-md bg-neutral-100 p-0.5">
        {options.map((option) => (
          <button
            key={option.value}
            role="radio"
            aria-checked={option.value === value}
            onClick={() => onChange(option.value)}
            className={`rounded px-2.5 py-1 text-xs ${option.value === value ? "bg-white text-neutral-800 shadow-sm" : "text-neutral-500 hover:text-neutral-700"}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
