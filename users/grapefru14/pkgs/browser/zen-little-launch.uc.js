(() => {
  const FLAG = "little-zen";
  const id = Math.random().toString(36).slice(2);
  const contractID = "@zen/little-zen-cmdline;1?id=" + id;
  const catName = "m-zen-little-" + id;
  const cid = Components.ID(Services.uuid.generateUUID().toString());

  function openLittle() {
    const key = document.getElementById("zen-new-little-window");
    if (key?.doCommand) return key.doCommand();
    console.warn("[zen-little] command not found; candidates:",
      [...document.querySelectorAll('[id*="little" i]')].map((e) => e.id));
  }

  // --- niri workaround: re-send the window size whenever the little window changes ---
  const isLittle = () => document.documentElement.hasAttribute("zen-little-window");
  if (isLittle()) {
    console.log("[zen-little] little window attrs:",
      [...document.documentElement.attributes].map((a) => a.name + "=" + a.value));

    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    let timer = null;
    let cooldown = false;

    const nudge = (why) => {
      if (cooldown) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!document.hasFocus()) return; // set-window-height acts on the focused window
        cooldown = true;
        setTimeout(() => (cooldown = false), 250); // avoid feedback loops
        try {
          console.log("[zen-little] nudging niri:", why);
          const niri = await Subprocess.pathSearch("niri");
          await Subprocess.call({
            command: niri,
            arguments: ["msg", "action", "set-window-height", "+0%"],
            environmentAppend: true, // inherit NIRI_SOCKET
          });
        } catch (e) {
          console.error("[zen-little] niri nudge failed", e);
        }
      }, 60);
    };

    window.addEventListener("resize", () => nudge("resize"));
    const ro = new ResizeObserver(() => nudge("observer"));
    ro.observe(document.documentElement);
    for (const id of ["urlbar", "urlbar-results"]) {
      const el = document.getElementById(id);
      if (el) ro.observe(el);
    }
    document.addEventListener("popupshown", () => nudge("popupshown"), true);
    document.addEventListener("popuphidden", () => nudge("popuphidden"), true);
  }

  // Zen already running: handle the flag from a second invocation.
  const handler = {
    QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
    handle(cmdLine) {
      if (cmdLine.handleFlag(FLAG, false)) {
        cmdLine.preventDefault = true; // no default window
        openLittle();
      }
    },
  };
  const factory = {
    QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
    createInstance(iid) { return handler.QueryInterface(iid); },
  };
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  registrar.registerFactory(cid, "Zen Little launcher", contractID, factory);
  Services.catMan.addCategoryEntry("command-line-handler", catName, contractID, false, true);
  window.addEventListener("unload", () => {
    try {
      Services.catMan.deleteCategoryEntry("command-line-handler", catName, false);
      registrar.unregisterFactory(cid, factory);
    } catch (_) {}
  }, { once: true });

  // Cold start: this process itself was launched with the flag.
  (async () => {
    if (Services.env.exists("ZEN_LITTLE_CHECKED")) return;
    Services.env.set("ZEN_LITTLE_CHECKED", "1"); // once per Zen process

    const bytes = await IOUtils.read("/proc/self/cmdline", { maxBytes: 65536 });
    const args = new TextDecoder().decode(bytes).split("\0");
    console.log("[zen-little] startup args:", args);
    if (!args.includes("-" + FLAG)) return;

    while (!window.gBrowserInit?.delayedStartupFinished) {
      await new Promise((r) => setTimeout(r, 100));
    }
    console.log("[zen-little] cold start, opening little window");
    openLittle();
  })().catch((e) => console.error("[zen-little] cold start", e));
})();
