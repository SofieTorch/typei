// Updates (see tests/updates.test.tsx): when the app opens, and from Typei › Check for Updates…, a
// newer version is looked for and got in the background. Once it's ready, a quiet note in the
// window's corner says so, with Restart; ignored, it's opened the next time the app is (on Linux,
// where Restart puts it in place, it's offered again then).

import { useEffect, useState } from "react";
import * as api from "../api";

export function Updates() {
  /** The new version, once it's ready. */
  const [ready, setReady] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let current = true;
    /** From the menu, says when there's nothing new, or why it couldn't look; at launch, nothing. */
    const look = (asked: boolean) =>
      api.prepareUpdate().then(
        (version) => {
          if (!current) return;
          if (version) {
            setReady(version);
            setDismissed(false);
          } else if (asked) api.showMessage("Typei is up to date.").catch(() => {});
        },
        (reason) => {
          if (asked && current) api.showMessage(`Couldn't look for updates: ${reason}`).catch(() => {});
        },
      );
    look(false);
    const unlisten = api.onMenuAction((action) => {
      if (action === "check-for-updates") look(true);
    });
    return () => {
      current = false;
      unlisten.then((stop) => stop());
    };
  }, []);

  if (!ready || dismissed) return null;
  return (
    <div
      role="status"
      aria-label="Update"
      className="fixed bottom-3 left-3 z-40 flex items-center gap-3 rounded-lg bg-white px-3 py-2 text-xs text-neutral-600 shadow-[0_2px_12px_rgba(0,0,0,0.08)]"
    >
      <span>Typei {ready} is ready</span>
      <button
        onClick={() =>
          api.restartApp().catch((reason) => api.showMessage(`Couldn't install Typei ${ready}: ${reason}`).catch(() => {}))
        }
        className="font-medium text-neutral-800 hover:text-neutral-950"
      >
        Restart
      </button>
      <button onClick={() => setDismissed(true)} className="text-neutral-400 hover:text-neutral-600">
        Later
      </button>
    </div>
  );
}
