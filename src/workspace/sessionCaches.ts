// Central registry for module-level caches, split by lifetime:
// - Workspace caches: cleared automatically when closing/switching workspaces (and before tests).
// - App caches: kept across workspaces (e.g. system fonts, static slash commands), cleared before tests.

type Clear = () => void;

const workspaceCaches = new Set<Clear>();
const appCaches = new Set<Clear>();

/** Registers a cache whose entries belong to the open workspace. */
export function registerWorkspaceCache(clear: Clear) {
  workspaceCaches.add(clear);
}

/** Registers a cache that lasts across workspaces while the app runs. */
export function registerAppCache(clear: Clear) {
  appCaches.add(clear);
}

/** Clears every cache tied to the current workspace (e.g. when a workspace closes). */
export function clearWorkspaceCaches() {
  for (const clear of workspaceCaches) clear();
}

/** Clears every registered cache (for tests, which each start with a fresh fake backend). */
export function resetAllCaches() {
  for (const clear of workspaceCaches) clear();
  for (const clear of appCaches) clear();
}
