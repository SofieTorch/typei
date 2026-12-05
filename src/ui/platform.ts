/** On macOS the top bar replaces the native title bar, so it leaves room for the window buttons. */
export const isMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");
/** On Linux the app draws its own menu and window buttons (see WindowControls.tsx). */
export const isLinux = typeof navigator !== "undefined" && !isMac && navigator.userAgent.includes("Linux");
