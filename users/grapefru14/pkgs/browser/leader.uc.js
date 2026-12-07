(() => {
  "use strict";

  if (location.href !== "chrome://browser/content/browser.xhtml") return;
  if (window.__zenLeader) {
    try { window.__zenLeader.destroy(); } catch (e) { console.error(e); }
  }

  // ───────────────────────────── Config ─────────────────────────────
  const CONFIG = {
    leader: { code: "Space", alt: true, ctrl: false, shift: false, meta: false },
    // 0 = popup shows instantly. e.g. 400 = which-key style delay; fast chords never show it.
    popupDelayMs: 200,
    // Whether "unload all / unload space" also unload Essentials.
    unloadEssentials: false,
    // When "close tab, select none" hits a pinned/Essential tab it unloads it (never deletes it).
    // Set true to also reset it to its pinned URL first, like Zen's own close shortcut.
    resetPinnedOnClose: true,
    toastMs: 1800,
    // Extension ID of uBlock Origin (Firefox AMO build).
    ublockId: "uBlock0@raymondhill.net",
    // Shown in front of keybinds that need Alt held (keymap entries prefixed with "A-").
    altLabel: "⌥",
  };

  const XHTML = "http://www.w3.org/1999/xhtml";

  // ───────────────────────────── Helpers ─────────────────────────────
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElementNS(XHTML, tag);
    for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Fire a XUL command/key element by id; throws if it doesn't exist. */
  function cmd(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Command not found: ${id}`);
    el.doCommand();
    return true;
  }

  /** Try each strategy in order; first one that doesn't throw / return false wins. */
  async function first(...fns) {
    let last;
    for (const fn of fns) {
      try {
        const r = await fn();
        if (r !== false) return r;
      } catch (e) {
        last = e;
        console.error("[zen-leader] strategy failed", e);
      }
    }
    throw last ?? new Error("Not available in this Zen version");
  }

  function copy(text, msg) {
    Cc["@mozilla.org/widget/clipboardhelper;1"]
      .getService(Ci.nsIClipboardHelper)
      .copyString(text);
    notify(msg);
  }

  function openTab(url) {
    gBrowser.selectedTab = gBrowser.addTab(url, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
  }

  const pageTitle = () => gBrowser.contentTitle || gBrowser.selectedTab.label;

  /**
   * Lists property names (and, for the window, element ids) matching a term, to help find
   * Zen internals. e.g. __zenLeader.discover("library") or
   * __zenLeader.discover("select", gZenWorkspaces)
   */
  function discover(term, obj = window) {
    const re = new RegExp(term, "i");
    const names = new Set();
    for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const n of Object.getOwnPropertyNames(o)) if (re.test(n)) names.add(n);
    }
    const out = { names: Array.from(names) };
    if (obj === window) {
      out.ids = Array.from(document.querySelectorAll("[id]"), (e) => e.id).filter((id) => re.test(id));
    }
    console.log("[zen-leader] discover", term, out);
    return out;
  }

  // ───────────────────────────── Space / tab helpers ─────────────────────────────
  async function getSpaces() {
    const zw = window.gZenWorkspaces;
    if (!zw) return [];
    try {
      const r = typeof zw.getWorkspaces === "function"
        ? await zw.getWorkspaces()
        : zw._workspaceCache;
      return Array.isArray(r) ? r : (r?.workspaces ?? []);
    } catch { return []; }
  }

  function activeSpaceId() {
    const zw = window.gZenWorkspaces;
    const a = zw?.activeWorkspace;
    const id = typeof a === "string" ? a : a?.uuid;
    return id || gBrowser.selectedTab?.getAttribute("zen-workspace-id") || null;
  }

  const isEssential = (t) => t.hasAttribute("zen-essential");
  const isPinnedLike = (t) => t.pinned || isEssential(t);
  const isLoaded = (t) => !t.hasAttribute("pending");
  const isBlank = (t) => t.hasAttribute("zen-empty-tab") || t === parkTab;
  const tabSpace = (t) => t.getAttribute("zen-workspace-id");
  const inActiveSpace = (t) => {
    const id = tabSpace(t);
    return !id || id === activeSpaceId();
  };

  /**
   * Every real tab across all spaces. gBrowser.tabs alone doesn't include tabs that
   * live in other spaces' containers, so merge in Zen's own list and a DOM scan.
   */
  function realTabs() {
    const set = new Set(gBrowser.tabs);
    try { for (const t of window.gZenWorkspaces?.allStoredTabs ?? []) set.add(t); } catch (e) { console.error(e); }
    for (const t of document.querySelectorAll("tab.tabbrowser-tab")) set.add(t);
    return Array.from(set).filter((t) => !t.closing && !isBlank(t));
  }

  /**
   * Zen remembers the last selected tab of each space and re-selects it (loading it) when you
   * switch back. Drop those memories for tabs we just unloaded so the space opens blank.
   */
  function forgetSelectedTabs(tabs) {
    const zw = window.gZenWorkspaces;
    if (!zw || !tabs.length) return;
    const gone = new Set(tabs);
    const names = new Set();
    for (let o = zw; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const n of Object.getOwnPropertyNames(o)) if (/last.*selected/i.test(n)) names.add(n);
    }
    for (const n of names) {
      let store;
      try { store = zw[n]; } catch { continue; }
      if (store instanceof Map) {
        for (const [k, v] of store) if (gone.has(v)) store.delete(k);
      } else if (store && typeof store === "object" && !store.localName) {
        const proto = Object.getPrototypeOf(store);
        if (proto !== Object.prototype && proto !== null) continue;
        for (const [k, v] of Object.entries(store)) if (gone.has(v)) delete store[k];
      }
    }
  }

  // ───────────────────────────── Peek (show space background) ─────────────────────────────
  let lastTab = null;       // tab to return to when toggling the background off
  let parkTab = null;       // blank tab used when nothing else is left to land on
  let ignoreSelectUntil = 0;

  function setPeek(on) {
    ignoreSelectUntil = Date.now() + 300;
    document.documentElement.toggleAttribute("zl-peek", on);
  }
  const isPeeking = () => document.documentElement.hasAttribute("zl-peek");

  function removePark() {
    const t = parkTab;
    parkTab = null;
    if (t && t.isConnected && !t.closing) {
      try { gBrowser.removeTab(t, { animate: false, skipPermitUnload: true }); } catch (e) { console.error(e); }
    }
  }

  function onTabSelect() {
    if (Date.now() < ignoreSelectUntil) return;
    if (parkTab && gBrowser.selectedTab !== parkTab) removePark();
    if (isPeeking() && gBrowser.selectedTab !== parkTab) setPeek(false);
  }

  function onTabClose(e) {
    if (e.target === parkTab) {
      parkTab = null;
      setPeek(false);
    }
  }

  /**
   * Zen's "no tab selected" state (what closing a pinned tab gives you): the hidden
   * placeholder tab with the zen-empty-tab attribute. Returns true on success.
   */
  async function selectEmptyState() {
    const zw = window.gZenWorkspaces;
    try {
      if (typeof zw?.selectEmptyTab === "function") {
        await zw.selectEmptyTab();
        if (gBrowser.selectedTab?.hasAttribute("zen-empty-tab")) return true;
      }
    } catch (e) { console.error("[zen-leader] selectEmptyTab failed", e); }
    const et = zw?._emptyTab ?? Array.from(gBrowser.tabs).find((t) => t.hasAttribute("zen-empty-tab"));
    if (et) {
      gBrowser.selectedTab = et;
      await sleep(30);
      if (gBrowser.selectedTab === et) return true;
    }
    return false;
  }

  function createParkTab() {
    const tab = gBrowser.addTab("about:blank", {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      inBackground: false,
    });
    parkTab = tab;
    gBrowser.selectedTab = tab;
    return tab;
  }

  /** Leave the current tab for the blank state. Returns true if a park tab had to be created. */
  async function goBlank() {
    if (await selectEmptyState()) return false;
    createParkTab();
    return true;
  }

  async function togglePeek() {
    const sel = gBrowser.selectedTab;
    if (sel.hasAttribute("zen-empty-tab") || parkTab) {
      // Already showing the background: go back to where we were.
      setPeek(false);
      const back = lastTab;
      if (back?.isConnected && !back.closing) gBrowser.selectedTab = back;
      removePark();
      return;
    }
    if (isPeeking()) { setPeek(false); return; }
    lastTab = sel;
    if (await selectEmptyState()) return;
    setPeek(true); // fallback: just hide the page, keep the tab selected
  }

  // ───────────────────────────── Unloading ─────────────────────────────
  /** Unload the given tabs; returns how many actually ended up unloaded. */
  async function unloadTabs(tabs) {
    const targets = tabs.filter((t) => t.isConnected && isLoaded(t));
    if (!targets.length) return 0;
    try {
      if (typeof gBrowser.explicitUnloadTabs === "function") gBrowser.explicitUnloadTabs(targets);
    } catch (e) { console.error("[zen-leader] explicitUnloadTabs failed", e); }
    await sleep(80);
    // Anything it skipped (e.g. tabs in other spaces) gets discarded directly.
    for (const t of targets) {
      if (t.isConnected && isLoaded(t) && !t.selected) {
        try { gBrowser.discardBrowser(t, true); } catch (e) { console.error("[zen-leader] discardBrowser failed", e); }
      }
    }
    const done = targets.filter((t) => !isLoaded(t));
    forgetSelectedTabs(done);
    return done.length;
  }

  async function unload(scope) {
    const sel = gBrowser.selectedTab;
    if (scope === "current" && isBlank(sel)) { notify("No tab selected"); return; }

    const tabs = realTabs();
    const eligible = (t) => CONFIG.unloadEssentials || !isEssential(t);

    let targets;
    switch (scope) {
      case "current": targets = [sel]; break;
      case "rest":    targets = tabs.filter((t) => t !== sel && inActiveSpace(t) && eligible(t)); break;
      case "space":   targets = tabs.filter((t) => inActiveSpace(t) && eligible(t)); break;
      case "others":  targets = tabs.filter((t) => tabSpace(t) && !inActiveSpace(t) && eligible(t)); break;
      case "all":     targets = tabs.filter(eligible); break;
      default: throw new Error(`Unknown unload scope: ${scope}`);
    }
    targets = targets.filter(isLoaded);
    if (!targets.length) { notify("Nothing to unload"); return; }

    let parked = false;
    if (targets.includes(sel)) {
      lastTab = sel;
      let moved = false;
      // For a single tab, hop to a neighbour that's already loaded (selecting an unloaded
      // one would load it). For anything bigger, go to Zen's empty state.
      if (scope === "current") {
        const cands = tabs.filter(
          (t) => !targets.includes(t) && isLoaded(t) && (inActiveSpace(t) || isEssential(t))
        );
        const idx = tabs.indexOf(sel);
        const cand = cands.find((t) => tabs.indexOf(t) > idx) ?? cands[cands.length - 1];
        if (cand) { gBrowser.selectedTab = cand; moved = true; }
      }
      if (!moved) parked = await goBlank();
      await sleep(60);
    }

    const n = await unloadTabs(targets);
    notify(n ? `Unloaded ${n} tab${n === 1 ? "" : "s"}` : "Couldn't unload those tabs");
    if (parked) setPeek(true);
  }

  // ───────────────────────────── Tab actions ─────────────────────────────
  /**
   * Close the current tab and land on the blank state instead of selecting a neighbour.
   * Pinned/Essential tabs are unloaded rather than removed, like Zen's own close shortcut.
   */
  async function closeAndDeselect() {
    const sel = gBrowser.selectedTab;
    if (isBlank(sel)) { notify("No tab to close"); return; }
    const keep = isPinnedLike(sel);
    lastTab = null;
    // Leave the tab first; closing a non-selected tab never triggers a new selection.
    const parked = await goBlank();
    await sleep(60);
    if (keep) {
      if (CONFIG.resetPinnedOnClose) {
        try { await window.gZenPinnedTabManager?.resetPinnedTab?.(sel); await sleep(100); }
        catch (e) { console.error("[zen-leader] reset on close failed", e); }
      }
      await unloadTabs([sel]);
    } else {
      gBrowser.removeTab(sel);
    }
    if (parked) setPeek(true);
  }

  async function closeUnpinned() {
    const targets = realTabs().filter((t) => !isPinnedLike(t) && inActiveSpace(t));
    if (!targets.length) { notify("No unpinned tabs"); return; }
    gBrowser.removeTabs(targets, { animate: false });
    notify(`Closed ${targets.length} tab${targets.length === 1 ? "" : "s"}`);
  }

  // ───────────────────────────── Pinned tabs ─────────────────────────────
  /** Find an item in the tab context menu whose id / l10n id / label matches every pattern. */
  function tabMenuItem(...patterns) {
    const menu = document.getElementById("tabContextMenu");
    if (!menu) return null;
    return Array.from(menu.querySelectorAll("menuitem, menu")).find((i) => {
      const s = `${i.id} ${i.getAttribute("data-l10n-id") ?? ""} ${i.getAttribute("label") ?? ""}`;
      return patterns.every((p) => p.test(s));
    }) ?? null;
  }

  /** Run a tab context-menu command against a specific tab. */
  function viaContextMenu(tab, ...patterns) {
    const item = tabMenuItem(...patterns);
    if (!item) return false;
    TabContextMenu.contextTab = tab;
    item.doCommand();
    return true;
  }

  function pinnedTarget() {
    const t = gBrowser.selectedTab;
    if (isBlank(t) || !isPinnedLike(t)) { notify("Not a pinned tab"); return null; }
    return t;
  }

  async function resetPinnedTab() {
    const t = pinnedTarget();
    if (!t) return;
    await first(
      () => {
        const mgr = window.gZenPinnedTabManager;
        if (typeof mgr?.resetPinnedTab !== "function") return false;
        return mgr.resetPinnedTab(t);
      },
      () => viaContextMenu(t, /reset.*pin/i)
    );
  }

  /** Make a pinned tab's pinned URL match whatever it's showing right now. */
  async function replacePinnedUrl(t) {
    TabContextMenu.contextTab = t;
    await first(
      () => viaContextMenu(t, /replace.*pin.*url|pin.*url.*current/i),
      () => {
        const mgr = window.gZenPinnedTabManager;
        if (typeof mgr?.replacePinnedUrlWithCurrent !== "function") return false;
        return mgr.replacePinnedUrlWithCurrent(t);
      }
    );
  }

  async function updatePinnedUrl() {
    const t = pinnedTarget();
    if (!t) return;
    await replacePinnedUrl(t);
    notify("Pinned URL updated");
  }

  /** Ask for a URL, load it in the pinned tab, then pin that URL. */
  async function editPinnedUrl() {
    const t = pinnedTarget();
    if (!t) return;
    gBrowser.selectedTab = t; // also loads it if it was unloaded
    const browser = t.linkedBrowser;
    const before = browser.currentURI.spec;

    const input = { value: t._zenPinnedInitialState?.entry?.url ?? before };
    if (!Services.prompt.prompt(window, "Edit pinned URL", "New URL for this pinned tab:", input, null, {})) return;
    let url = input.value.trim();
    if (!url) return;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
    let target;
    try { target = Services.io.newURI(url).spec; } catch { throw new Error("Invalid URL"); }

    if (target !== before) {
      const principal = Services.scriptSecurityManager.getSystemPrincipal();
      await first(
        () => browser.fixupAndLoadURIString(target, { triggeringPrincipal: principal }),
        () => browser.loadURI(Services.io.newURI(target), { triggeringPrincipal: principal })
      );
      const start = Date.now();
      while (Date.now() - start < 10000 && browser.currentURI.spec === before) await sleep(100);
      await sleep(200);
    }
    await replacePinnedUrl(t);
    notify(`Pinned URL set to ${browser.currentURI.spec}`);
  }

  // ───────────────────────────── uBlock Origin ─────────────────────────────
  function uboPolicy() {
    const p = WebExtensionPolicy.getByID(CONFIG.ublockId);
    if (!p) throw new Error("uBlock Origin not found");
    return p;
  }

  const uboPage = (page) => openTab(uboPolicy().getURL(page));

  const extParent = () =>
    ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent;

  /** The running parent-process Extension object for uBO. */
  function uboExtension() {
    const policy = uboPolicy();
    const ext = policy.extension ?? extParent().GlobalManager?.getExtension?.(CONFIG.ublockId);
    if (!ext) throw new Error("uBlock Origin is not running");
    return ext;
  }

  const uboWidgetId = () => CONFIG.ublockId.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";

  /** Fire one of uBO's manifest commands (launch-element-picker, etc.) as if its shortcut was pressed. */
  async function uboCommand(name) {
    const ext = uboExtension();
    const tab = gBrowser.selectedTab;
    try { ext.tabManager?.addActiveTabPermission?.(tab); } catch (e) { console.error("[zen-leader] activeTab", e); }
    await first(
      // The same entry point Firefox uses when a registered shortcut is pressed.
      () => {
        if (typeof ext.shortcuts?.onCommand !== "function") return false;
        return ext.shortcuts.onCommand(name);
      },
      // Newer Firefox passes the tab along with the command name.
      () => { ext.emit("command", name, tab); }
    );
  }

  /** Logs what the uBO extension object exposes, for debugging command dispatch. */
  function uboInfo() {
    const policy = uboPolicy();
    const ext = policy.extension ?? null;
    const info = {
      hasPolicyExtension: !!ext,
      hasGlobalManagerExtension: !!extParent().GlobalManager?.getExtension?.(CONFIG.ublockId),
      hasShortcuts: !!ext?.shortcuts,
      shortcutsMethods: ext?.shortcuts ? Object.getOwnPropertyNames(Object.getPrototypeOf(ext.shortcuts)) : [],
    };
    console.log("[zen-leader] uBO info", info);
    return info;
  }

  function uboPopup() {
    return first(
      // Same path as the extension's own _execute_browser_action shortcut.
      () => extParent().apiManager.global.browserActionFor(uboExtension()).triggerAction(window),
      // The toolbar / overflow widget node, wherever it currently lives.
      () => {
        const node = CustomizableUI.getWidget(uboWidgetId())?.forWindow(window)?.node;
        if (!node) return false;
        node.click();
      },
      () => {
        const btn = document.getElementById(uboWidgetId());
        if (!btn) return false;
        btn.click();
      }
    );
  }

  // ───────────────────────────── DevTools ─────────────────────────────
  async function devtool(toolId, { picker = false } = {}) {
    const tab = gBrowser.selectedTab;
    try {
      const { gDevTools } = ChromeUtils.importESModule(
        "resource://devtools/client/framework/devtools.sys.mjs"
      );
      const toolbox = await gDevTools.showToolboxForTab(tab, { toolId });
      if (picker) await toolbox?.nodePicker?.start?.();
    } catch (e) {
      console.error("[zen-leader] devtools", e);
      // Fall back to Firefox's own shortcuts.
      const fallback = {
        inspector: "key_inspector", netmonitor: "key_netmonitor",
        storage: "key_storage", webconsole: "key_webconsole",
      }[toolId];
      if (!fallback) throw e;
      cmd(fallback);
    }
  }

  // ───────────────────────────── Keymap ─────────────────────────────
  const A = (label, run) => ({ label, run });
  const G = (label, children) => ({ label, children });

  const state = { spaces: [] };

  const gotoSpace = (ws) =>
    first(
      () => gZenWorkspaces.changeWorkspaceWithID(ws.uuid),
      () => gZenWorkspaces.changeWorkspace(ws)
    );

  /** Zen's own Library (1.23b+). The internals aren't documented, so look for them by pattern. */
  function toggleZenLibrary() {
    for (const name of Object.getOwnPropertyNames(window).filter((n) => /^g?zen.*library/i.test(n))) {
      let obj;
      try { obj = window[name]; } catch { continue; }
      for (const m of ["toggle", "toggleLibrary", "open", "show"]) {
        if (typeof obj?.[m] === "function") { obj[m](); return; }
      }
    }
    const command = document.querySelector('command[id*="zen" i][id*="library" i], key[id*="zen" i][id*="library" i]');
    if (command) { command.doCommand(); return; }
    const button = document.querySelector('toolbarbutton[id*="zen" i][id*="library" i], #zen-library-button');
    if (button) { button.click(); return; }
    throw new Error("Zen Library not found; run __zenLeader.discover('library') in the Browser Console");
  }

  const toggleReader = () =>
    first(
      () => cmd("View:ReaderView"),
      () => document.getElementById("reader-mode-button").click()
    );

  // Keys: letters (shift = uppercase), digits, punctuation, "Space", "Enter", "Tab".
  // Prefix a key with "A-" (e.g. "A-Space", "A-x") for a keybind that needs Alt held.
  const KEYMAP = {
    // Commands
    "A-Space": A("Deselect tab", togglePeek),
    "A-c": A("Toggle compact mode", () =>
      first(() => cmd("cmd_zenCompactModeToggle"), () => gZenCompactModeManager.toggle())),
    "A-g": A("Expand glance", () =>
      first(() => cmd("cmd_zenGlanceExpand"), () => gZenGlanceManager.fullyOpenGlance())),
    "A-w": A("Close tab, select none", closeAndDeselect),
    "A-l": A("Toggle library", toggleZenLibrary),

    // Submenus
    b: G("uBlock", {
      b: A("Open popup", uboPopup),
      d: A("Open dashboard", () => uboPage("dashboard.html")),
      p: A("Launch picker", () => uboCommand("launch-element-picker")),
      z: A("Launch zapper", () => uboCommand("launch-element-zapper")),
      l: A("Open logger", () => first(
        () => uboCommand("launch-logger"),
        () => uboPage("logger-ui.html")
      )),
    }),

    d: G("Debug", {
      d: A("Toggle developer tools", () => first(() => cmd("key_toggleToolbox"), () => cmd("menu_devToolbox"))),
      c: A("Console", () => devtool("webconsole")),
      i: A("Inspector", () => devtool("inspector")),
      I: A("Page info", () => first(() => BrowserCommands.pageInfo(), () => cmd("View:PageInfo"))),
      p: A("Element picker", () => devtool("inspector", { picker: true })),
      s: A("Storage", () => devtool("storage")),
      S: A("View page source", () => first(() => BrowserCommands.viewSource(gBrowser.selectedBrowser), () => cmd("View:PageSource"))),
      n: A("Network", () => devtool("netmonitor")),
    }),

    p: G("Pinned", {
      p: A("Pin / unpin tab", () => {
        const t = gBrowser.selectedTab;
        t.pinned ? gBrowser.unpinTab(t) : gBrowser.pinTab(t);
      }),
      r: A("Reset to pinned URL", resetPinnedTab),
      u: A("Update pinned URL to current", updatePinnedUrl),
      e: A("Edit pinned URL", editPinnedUrl),
    }),

    s: G("Spaces", () => {
      const m = {};
      state.spaces.slice(0, 9).forEach((ws, i) => {
        m[String(i + 1)] = A(`Go to ${[ws.icon, ws.name].filter(Boolean).join(" ")}`, () => gotoSpace(ws));
      });
      return m;
    }),

    t: G("Tabs", {
      d: A("Duplicate tab", () => duplicateTabIn(gBrowser.selectedTab, "tab")),
      m: A("Mute / unmute tab", () => gBrowser.selectedTab.toggleMuteAudio()),
      C: A("Close all unpinned tabs", closeUnpinned),
    }),

    u: G("Unload", {
      u: A("Current tab", () => unload("current")),
      o: A("Other tabs in this space", () => unload("rest")),
      s: A("All tabs in this space", () => unload("space")),
      e: A("All tabs in other spaces", () => unload("others")),
      a: A("All tabs", () => unload("all")),
    }),

    v: G("View", {
      f: A("Toggle floating sidebar (in compact mode)", () =>
        first(() => cmd("cmd_zenCompactModeShowSidebar"), () => gZenCompactModeManager.toggleSidebar())),
      t: A("Tabs on right / left", () => cmd("cmd_zenToggleTabsOnRight")),

      r: A("Toggle reader view", toggleReader),
    }),

    w: G("Split view", {
      w: A("New empty split", () => cmd("cmd_zenNewEmptySplit")),
      v: A("Vertical split", () => cmd("cmd_zenSplitViewVertical")),
      h: A("Horizontal split", () => cmd("cmd_zenSplitViewHorizontal")),
      g: A("Grid split", () => cmd("cmd_zenSplitViewGrid")),
      u: A("Unsplit", () => cmd("cmd_zenSplitViewUnsplit")),
    }),

    y: G("Yank", {
      u: A("Copy URL", () => copy(gBrowser.currentURI.spec, "Copied URL")),
      m: A("Copy as Markdown link", () =>
        copy(`[${pageTitle()}](${gBrowser.currentURI.spec})`, "Copied Markdown link")),
      t: A("Copy page title", () => copy(pageTitle(), "Copied title")),
    }),
  };

  const ROOT = { label: "Leader", children: KEYMAP };
  const childrenOf = (node) => (typeof node.children === "function" ? node.children() : node.children);

  // ───────────────────────────── Key normalisation ─────────────────────────────
  // Uses event.code so Alt (which changes event.key, notably on macOS) doesn't matter.
  // Punctuation tables assume a US layout; edit if yours differs.
  const PUNCT = {
    Minus: ["-", "_"], Equal: ["=", "+"], BracketLeft: ["[", "{"], BracketRight: ["]", "}"],
    Backslash: ["\\", "|"], Semicolon: [";", ":"], Quote: ["'", '"'], Comma: [",", "<"],
    Period: [".", ">"], Slash: ["/", "?"], Backquote: ["`", "~"],
  };
  const SHIFT_DIGITS = ")!@#$%^&*(";
  const MODIFIER_KEYS = new Set(["Alt", "AltGraph", "Shift", "Control", "Meta", "OS", "CapsLock"]);
  const ALT_PREFIX = "A-";

  function keyName(e) {
    const c = e.code;
    if (/^Key[A-Z]$/.test(c)) return e.shiftKey ? c[3] : c[3].toLowerCase();
    if (/^Digit[0-9]$/.test(c)) return e.shiftKey ? SHIFT_DIGITS[+c[5]] : c[5];
    if (PUNCT[c]) return PUNCT[c][e.shiftKey ? 1 : 0];
    if (c === "Space") return "Space";
    if (c === "Enter" || c === "NumpadEnter") return "Enter";
    if (c === "Tab") return "Tab";
    return null;
  }

  /** Keymap key for an event: the base key, prefixed with "A-" when Alt is held. */
  function chordName(e) {
    const k = keyName(e);
    return k && e.altKey ? ALT_PREFIX + k : k;
  }

  function displayKey(k) {
    if (k.startsWith(ALT_PREFIX)) return CONFIG.altLabel + displayKey(k.slice(ALT_PREFIX.length));
    return k === "Space" ? "␣" : k;
  }

  const isLeader = (e) => {
    const L = CONFIG.leader;
    return e.code === L.code && e.altKey === L.alt && e.ctrlKey === L.ctrl &&
           e.shiftKey === L.shift && e.metaKey === L.meta;
  };

  // ───────────────────────────── UI ─────────────────────────────
  const CSS = `
    .zl-panel {
      all: initial;
      position: fixed; left: 50%; bottom: 32px; transform: translateX(-50%);
      z-index: 2147483647; box-sizing: border-box; max-width: min(940px, 92vw);
      padding: 12px 16px 10px; border-radius: 14px;
      background: rgba(24, 24, 28, 0.95);
      color: #e8e8ee;
      color-scheme: dark;
      border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow: 0 12px 40px rgba(0,0,0,.35);
      backdrop-filter: blur(14px);
      font: 13px/1.45 system-ui, sans-serif;
      pointer-events: none; display: none;
    }
    .zl-panel[open] { display: block; }
    .zl-head { font-weight: 600; opacity: .75; margin-bottom: 8px; }
    .zl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 3px 18px; }
    .zl-item { display: flex; gap: 8px; align-items: baseline; white-space: nowrap; overflow: hidden; }
    .zl-key {
      min-width: 1.7em; text-align: center; padding: 0 6px; border-radius: 5px;
      background: rgba(255, 255, 255, 0.13);
      font: 600 12px ui-monospace, Menlo, Consolas, monospace;
    }
    .zl-alt .zl-key { background: rgba(255, 190, 90, 0.22); }
    .zl-label { overflow: hidden; text-overflow: ellipsis; }
    .zl-group .zl-label { color: #8ab4ff; }
    .zl-group .zl-label::before { content: "+"; margin-right: 2px; opacity: .7; }
    .zl-foot { margin-top: 9px; font-size: 11px; opacity: .5; }
    .zl-toast { padding: 8px 14px; }
    .zl-sink { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; }
    :root[zl-peek] #tabbrowser-tabpanels {
      opacity: 0 !important; pointer-events: none !important; transition: opacity .15s ease;
    }
  `;
  const CSS_URI = "data:text/css;charset=utf-8," + encodeURIComponent(CSS);
  let styleFallback = null;
  try {
    window.windowUtils.loadSheetUsingURIString(CSS_URI, window.windowUtils.AUTHOR_SHEET);
  } catch {
    styleFallback = h("style", {}, CSS);
    document.documentElement.append(styleFallback);
  }

  const menuEl = h("div", { class: "zl-panel" });
  const toastEl = h("div", { class: "zl-panel zl-toast" });
  const sinkEl = h("input", { class: "zl-sink", "aria-hidden": "true", tabindex: "-1" });
  const rootEl = h("div", { id: "zl-root" }, menuEl, toastEl, sinkEl);
  document.documentElement.append(rootEl);

  let toastTimer = null;
  function notify(msg) {
    toastEl.textContent = msg;
    toastEl.setAttribute("open", "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.removeAttribute("open"), CONFIG.toastMs);
  }

  // ───────────────────────────── Leader state machine ─────────────────────────────
  let active = false;
  let shown = false;
  let path = [];  // [{ key, node }]
  let prevFocus = null;
  let showTimer = null;
  let suppressAltUpUntil = 0;

  const currentNode = () => (path.length ? path[path.length - 1].node : ROOT);

  function render() {
    const kids = childrenOf(currentNode());
    const items = Object.entries(kids).map(([k, node]) =>
      h("div", {
          class: "zl-item" + (node.children ? " zl-group" : "") + (k.startsWith(ALT_PREFIX) ? " zl-alt" : ""),
        },
        h("span", { class: "zl-key" }, displayKey(k)),
        h("span", { class: "zl-label" }, node.label))
    );
    menuEl.replaceChildren(
      h("div", { class: "zl-head" }, ["Leader", ...path.map((p) => displayKey(p.key))].join(" › ")),
      h("div", { class: "zl-grid" }, ...items),
      h("div", { class: "zl-foot" }, "esc cancel · ⌫ back")
    );
  }

  function scheduleShow() {
    clearTimeout(showTimer);
    const go = () => {
      if (!active) return;
      render();
      menuEl.setAttribute("open", "");
      shown = true;
    };
    if (shown || CONFIG.popupDelayMs <= 0) { go(); return; }
    menuEl.removeAttribute("open");
    showTimer = setTimeout(go, CONFIG.popupDelayMs);
  }

  function enter() {
    active = true;
    shown = false;
    path = [];
    toastEl.removeAttribute("open");
    prevFocus = document.activeElement;
    // Move focus into chrome so keystrokes never reach the page (e.g. a focused text field).
    sinkEl.focus();
    getSpaces().then((s) => {
      state.spaces = s;
      if (active && menuEl.hasAttribute("open")) render();
    });
    scheduleShow();
  }

  function exit(restoreFocus = true) {
    if (!active) return;
    active = false;
    path = [];
    clearTimeout(showTimer);
    menuEl.removeAttribute("open");
    sinkEl.blur();
    if (restoreFocus) {
      try {
        const pf = prevFocus;
        if (pf && pf.isConnected && pf.localName !== "browser" && pf !== document.body && pf !== sinkEl) pf.focus();
        else gBrowser.selectedBrowser.focus();
      } catch (e) { console.error(e); }
    }
    prevFocus = null;
    suppressAltUpUntil = Date.now() + 400;
  }

  async function execute(node) {
    try {
      await node.run();
    } catch (e) {
      console.error("[zen-leader]", node.label, e);
      notify(`${node.label}: ${e?.message ?? e}`);
    }
  }

  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };

  function onKeyDown(e) {
    if (!active) {
      if (isLeader(e)) { swallow(e); enter(); }
      else if (e.key === "Escape" && isPeeking()) {
        swallow(e);
        setPeek(false);
        removePark();
      }
      return;
    }

    if (MODIFIER_KEYS.has(e.key)) return;

    // Ctrl/Meta combos aren't ours: cancel and let the browser have them.
    if ((e.ctrlKey || e.metaKey) && !isLeader(e)) { exit(); return; }

    swallow(e);

    if (e.key === "Escape") { exit(); return; }
    if (e.key === "Backspace") {
      if (path.length) { path.pop(); scheduleShow(); } else exit();
      return;
    }

    const name = chordName(e);
    const node = name && childrenOf(currentNode())[name];
    if (!node) {
      // The leader chord pressed again cancels, unless it's bound here (e.g. A-Space at the root).
      if (isLeader(e)) { exit(); return; }
      clearTimeout(showTimer);
      render();
      menuEl.setAttribute("open", "");
      shown = true;
      return;
    }

    if (node.children) {
      path.push({ key: name, node });
      scheduleShow();
    } else {
      exit();
      execute(node);
    }
  }

  function onKeyUp(e) {
    if (e.key === "Alt" && Date.now() < suppressAltUpUntil) swallow(e);
  }

  const onMouseDown = () => exit(false);  // clicks in browser chrome
  const onSinkBlur = () => exit(false);   // clicks into page content, or Alt-Tabbing away

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("mousedown", onMouseDown, true);
  gBrowser.tabContainer.addEventListener("TabSelect", onTabSelect);
  gBrowser.tabContainer.addEventListener("TabClose", onTabClose);
  sinkEl.addEventListener("blur", onSinkBlur);

  function destroy() {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("mousedown", onMouseDown, true);
    gBrowser.tabContainer.removeEventListener("TabSelect", onTabSelect);
    gBrowser.tabContainer.removeEventListener("TabClose", onTabClose);
    sinkEl.removeEventListener("blur", onSinkBlur);
    clearTimeout(showTimer);
    clearTimeout(toastTimer);
    rootEl.remove();
    styleFallback?.remove();
    try { window.windowUtils.removeSheetUsingURIString(CSS_URI, window.windowUtils.AUTHOR_SHEET); } catch {}
    document.documentElement.removeAttribute("zl-peek");
    delete window.__zenLeader;
  }

  window.__zenLeader = { destroy, CONFIG, KEYMAP, discover, uboInfo };
})();
