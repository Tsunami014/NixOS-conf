{ config, pkgs, inputs, lib, ... }:
let
  addons = inputs.firefox-addons.packages.${pkgs.stdenv.hostPlatform.system};

  sineDir = ".config/zen/default/chrome/sine-mods";
  modId = "nix-user-scripts";
  modDir = "${sineDir}/${modId}";

  # Everything here ends up in one Sine mod
  # Ctrl+Shift+J to see the logs for mods
  userScripts = [
    ./independent-windows.uc.js
    ./zen-little-launch.uc.js
    ./leader.uc.js
  ];

  scripts = builtins.listToAttrs (map (src: {
    name = baseNameOf src;
    value.include = [ "chrome://browser/content/browser.xhtml" ];
  }) userScripts);

  themeJson = {
    id = modId;
    name = "Nix User Scripts";
    description = "Local JS scripts declared in my Nix config.";
    author = config.home.username;
    version = "1.0.0";
    style = { chrome = ""; content = ""; };
    inherit scripts;
  };

  modsEntry = themeJson // {
    enabled = true;
    "no-updates" = true;
    origin = "local";
  };
in {
  imports = [
    inputs.zen-browser.homeModules.twilight
  ];

  # https://github.com/0xc000022070/zen-browser-flake/
  programs.zen-browser = {
    enable = true;
    policies = {
      AutofillAddressEnabled = true;
      AutofillCreditCardEnabled = false;
      DisableAppUpdate = true;
      DisableFeedbackCommands = true;
      DisableFirefoxStudies = true;
      DisablePocket = true;
      DisableTelemetry = true;
      DontCheckDefaultBrowser = true;
      NoDefaultBookmarks = true;
      EnableTrackingProtection = {
        Value = true;
        Locked = true;
        Cryptomining = true;
        Fingerprinting = true;
      };
    };
    profiles.default = {
      id = 0;
      name = "default";
      isDefault = true;

      # https://nur.nix-community.org/repos/rycee/
      extensions.packages = with addons; [
        duckduckgo-privacy-essentials
        multi-account-containers
        temporary-containers
        ublock-origin
        web-archives
        # Yes, this is the ONLY way.
        (video-downloadhelper.overrideAttrs (_: {
          meta = video-downloadhelper.meta // {
            license = pkgs.lib.licenses.free;
          };
        }))
      ];

      sine.enable = true;
      sine.mods = [
        # Zen store mods
        "906c6915-5677-48ff-9bfc-096a02a72379" # Floating status bar
        "c01d3e22-1cee-45c1-a25e-53c0f180eea8" # Ghost tabs
        "a6335949-4465-4b71-926c-4a52d34bc9c0" # Better find bar
        "cb5efa80-f1e1-43ce-8c0b-fece8462d225" # Container halo
        "cb15abdb-0514-4e09-8ce5-722cf1f4a20f" # Hide Extension Name

        # Sine store mods
        "advanced-tab-groups"
        "context-menu-icons"
      ];

      settings = {
          "sine.allow-unsafe-js" = true;

          # Settings for my mods
          "independent-windows.space" = "Misc";
          "independent-windows.compact" = true;
          "independent-windows.collapseFolders" = true;

          # Various good things
          "zen.welcome-screen.seen" = true;
          "zen.updates.show-update-notification" = false;
          # Dark theme
          "layout.css.prefers-color-scheme.content-override" = 0;
          "zen.view.window.scheme" = 0;
          # Download to /tmp/Download-$USER
          "browser.download.folderList" = 2;
          "browser.download.dir" = "/tmp/Download-${config.home.username}";
          "browser.download.useDownloadDir" = true;
          # Devtools
          "devtools.accessibility.enabled" = false;
          "devtools.dom.enabled" = true;
          "devtools.inspector.showUserAgentStyles" = true;
          "devtools.toolbox.host" = "right"; # Put devtools on right
          # Unload tabs
          "browser.tabs.unloadOnLowMemory" = true;
          "browser.tabs.fadeOutUnloadedTabs" = true;
          # The window layout
          "zen.urlbar.behavior" = "floating-on-type";
          "zen.view.use-single-toolbar" = true;
          "zen.view.compact.enable-at-startup" = true;
          "zen.view.experimental-no-window-controls" = true;

          "zen.view.grey-out-inactive-windows" = false;
          "zen.workspaces.continue-where-left-off" = false; # New windows shouldn't reuse old tabs
          "zen.window-sync.enabled" = false; # Each window has its own set of tabs, not shared

          "sidebar.position_start" = false; # Put the sidebar on the right
          "browser.uiCustomization.state" = builtins.replaceStrings ["\n"] [""] ''

{"placements":{"widget-overflow-fixed-list":[],"unified-extensions-area":["_c607c8df-14a7-4f28-894f-29e8722976af_-browser-action","_testpilot-containers-browser-action","ublock0_raymondhill_net-browser-action","_c2c003ee-bd69-42a2-b0e9-6f34222cb046_-browser-action","clearcache_michel_de_almeida-browser-action","jid1-zadieub7xozojw_jetpack-browser-action","griffpatch_griffpatch_co_uk-browser-action","_d07ccf11-c0cd-4938-a265-2a4d6ad01189_-browser-action","_45f2dc53-96cd-4c41-91f6-f4a73a8fb2b0_-browser-action","simple-translate_sienori-browser-action","jid1-ggfz35hbowtefa_jetpack-browser-action","_c45c406e-ab73-11d8-be73-000a95be3b12_-browser-action","jid0-dsq67mf5kjjhiiju2dfb6kk8dfw_jetpack-browser-action","_9efa0613-820d-4f74-8876-11ac0c17244e_-browser-action","_b457d19f-fbad-4782-9cc0-6b62bd27beb4_-browser-action","side-view_mozilla_org-browser-action","_2b38cb05-9cff-44a7-b9f1-7cc575afab8a_-browser-action","_c57c5b60-bb54-4e19-9d45-1240bba3c95f_-browser-action"],"nav-bar":["customizableui-special-spring16","back-button","vertical-spacer","forward-button","stop-reload-button","numatrix_arek_codes-browser-action","urlbar-container","unified-extensions-button","customizableui-special-spring2","umatrix_raymondhill_net-browser-action","sidebar-button","reset-pbm-toolbar-button"],"toolbar-menubar":["menubar-items"],"TabsToolbar":["tabbrowser-tabs","customizableui-special-spring29","zen-media-controls-toolbar","smartwindow-group-tabs-button","ai-window-toggle"],"vertical-tabs":[],"PersonalToolbar":["personal-bookmarks"],"zen-sidebar-top-buttons":["tab-array_menhera_org-browser-action","downloads-button"],"zen-sidebar-foot-buttons":["zen-workspaces-button"]},"seen":["developer-button","screenshot-button","_c2c003ee-bd69-42a2-b0e9-6f34222cb046_-browser-action","clearcache_michel_de_almeida-browser-action","ublock0_raymondhill_net-browser-action","jid1-zadieub7xozojw_jetpack-browser-action","griffpatch_griffpatch_co_uk-browser-action","_d07ccf11-c0cd-4938-a265-2a4d6ad01189_-browser-action","_45f2dc53-96cd-4c41-91f6-f4a73a8fb2b0_-browser-action","simple-translate_sienori-browser-action","_testpilot-containers-browser-action","jid1-ggfz35hbowtefa_jetpack-browser-action","_c45c406e-ab73-11d8-be73-000a95be3b12_-browser-action","jid0-dsq67mf5kjjhiiju2dfb6kk8dfw_jetpack-browser-action","umatrix_raymondhill_net-browser-action","numatrix_arek_codes-browser-action","_9efa0613-820d-4f74-8876-11ac0c17244e_-browser-action","_b457d19f-fbad-4782-9cc0-6b62bd27beb4_-browser-action","side-view_mozilla_org-browser-action","_2b38cb05-9cff-44a7-b9f1-7cc575afab8a_-browser-action","_c57c5b60-bb54-4e19-9d45-1240bba3c95f_-browser-action","tab-array_menhera_org-browser-action","_c607c8df-14a7-4f28-894f-29e8722976af_-browser-action","smartwindow-group-tabs-button","ai-window-toggle"],"dirtyAreaCache":["nav-bar","vertical-tabs","zen-sidebar-foot-buttons","unified-extensions-area","toolbar-menubar","TabsToolbar","PersonalToolbar","zen-sidebar-top-buttons","widget-overflow-fixed-list"],"currentVersion":28,"newElementCount":35}

'';
      };

      search = {
        force = true;
        default = "google";
      };

      # ~/.config/zen/default/customKeys.json
      keyboardShortcuts = [
        # Since we have the leader key stuff, disable things that would get in the way of other stuff
        { id = "key_quitApplication"; disabled = true; }
        { id = "zen-toggle-pin-tab"; disabled = true; }
        { id = "zen-close-all-unpinned-tabs"; disabled = true; }
        { id = "zen-glance-expand"; disabled = true; }
        { id = "zen-copy-url"; disabled = true; }
        { id = "zen-copy-url-markdown"; disabled = true; }
        { id = "zen-split-view-grid"; disabled = true; }
        { id = "zen-split-view-vertical"; disabled = true; }
        { id = "zen-split-view-horizontal"; disabled = true; }
        { id = "zen-split-view-unsplit"; disabled = true; }
        { id = "zen-new-empty-split-view"; disabled = true; }
        { id = "zen-compact-mode-toggle"; disabled = true; }
        { id = "zen-compact-mode-show-sidebar"; disabled = true; }
        { id = "zen-library-toggle"; disabled = true; }
        {
          id = "key_savePage";
          key = "s";
          modifiers = {
            control = true;
          };
        }
        {
          id = "key_viewSource";
          key = "u";
          modifiers = {
            control = true;
            shift = true;
          };
        }
        {
          id = "new_temporary_container_tab";
          key = "t";
          modifiers = {
            alt = true;
          };
        }
        {
          id = "zen-new-little-window";
          key = "t";
          modifiers = {
            control = true;
            alt = true;
          };
        }
      ];
    };
  };

  home.packages = [
    (pkgs.writeShellScriptBin "zen" ''
      exec ${lib.getExe config.programs.zen-browser.package} "$@"
    '')
  ];

  xdg.mimeApps =
    let
      associations = builtins.listToAttrs (map
        (name: {
          inherit name;
          value = "zen-twilight.desktop";
        }) [
        "application/x-extension-shtml"
        "application/x-extension-xhtml"
        "application/x-extension-html"
        "application/x-extension-xht"
        "application/x-extension-htm"
        "x-scheme-handler/unknown"
        "x-scheme-handler/mailto"
        "x-scheme-handler/chrome"
        "x-scheme-handler/about"
        "x-scheme-handler/https"
        "x-scheme-handler/http"
        "application/xhtml+xml"
        "application/json"
        "text/html"
      ]);
    in {
      enable = true;
      associations.added = associations;
      defaultApplications = associations;
    };

  home.file = lib.mkMerge [
    { "${modDir}/theme.json".text = builtins.toJSON themeJson; }
    (builtins.listToAttrs (map (src: {
      name = "${modDir}/${baseNameOf src}";
      value.source = src;
    }) userScripts))
  ];

  home.activation.registerSineUserMod = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    f="$HOME/${sineDir}/mods.json"
    mkdir -p "$(dirname "$f")"
    [ -f "$f" ] || echo '{}' > "$f"
    tmp="$(mktemp)"
    ${pkgs.jq}/bin/jq --arg id ${lib.escapeShellArg modId} \
      --argjson entry ${lib.escapeShellArg (builtins.toJSON modsEntry)} \
      '.[$id] = $entry' "$f" > "$tmp" && mv "$tmp" "$f"
  '';
}
