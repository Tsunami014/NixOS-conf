// ==UserScript==
// @name        Independent Windows
// @description Every window starts with a preset space, compact mode state and closed folders
// @include     main
// ==/UserScript==

(() => {
  const P = "independent-windows.";
  const CONFIG = {
    space: Services.prefs.getStringPref(P + "space", ""),
    compact: Services.prefs.getBoolPref(P + "compact", true),
    collapseFolders: Services.prefs.getBoolPref(P + "collapseFolders", true),
  };
  console.log("[independent-windows] loaded", CONFIG);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(cond, timeout = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (cond()) return true; } catch (_) {}
      await sleep(100);
    }
    return false;
  }

  async function setSpace() {
    if (!CONFIG.space || !window.gZenWorkspaces) return;
    await gZenWorkspaces.promiseInitialized;
    const spaces = await gZenWorkspaces.getWorkspaces();
    const target = spaces.find((s) => s.name === CONFIG.space);
    if (!target) return console.warn("[independent-windows] space not found:", CONFIG.space);
    await gZenWorkspaces.changeWorkspace(target);
  }

  function setCompact() {
    const mgr = window.gZenCompactModeManager;
    if (!mgr || mgr.preference === CONFIG.compact) return;
    mgr.preference = CONFIG.compact;
  }

  function collapseFolders() {
    if (!CONFIG.collapseFolders) return;
    for (const folder of document.querySelectorAll("zen-folder")) folder.collapsed = true;
  }

  async function init() {
    await waitFor(() => window.gBrowserInit?.delayedStartupFinished);
    await waitFor(() => window.gZenWorkspaces);
    await setSpace();
    setCompact();
    await sleep(500);
    collapseFolders();
  }

  init().catch((e) => console.error("[independent-windows]", e));
})();
