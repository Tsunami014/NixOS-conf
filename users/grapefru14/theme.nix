{ config, pkgs, ... }:
let
  state = "${config.home.homeDirectory}/.local/state/theme";
  python = pkgs.python3.withPackages (ps: [ ps.pillow ps.websockets ]);

  theme-test = pkgs.writeShellApplication {
    name = "theme-test";
    text = "${python}/bin/python ${pth}/test.py";
  };
  theme-daemon = pkgs.writeShellApplication {
    name = "theme-daemon";
    text = ''${python}/bin/python ${pth}/themed.py "$@"'';
  };

  upd-theme-variant = pkgs.writeShellApplication {
    name = "upd-theme-variant";
    runtimeInputs = [ pkgs.coreutils theme-daemon ];
    text = ''
      n="''${1:?palette number}"
      mkdir -p ${state}/current
      for f in ${state}/v"$n"/*; do
        cat "$f" > "${state}/current/$(basename "$f")"
      done
      echo "$n" > ${state}/variant
      theme-daemon pub theme changed
    '';
  };

  pth = "/etc/nixos/users/grapefru14/programs/theme";

  upd-theme = pkgs.writeShellApplication {
    name = "upd-theme";
    runtimeInputs = [ pkgs.coreutils upd-theme-variant ];
    text = ''
      ${python}/bin/python ${pth}/upd.py --no-daemon-pub
      upd-theme-variant "$(cat ${state}/variant 2>/dev/null || echo 1)"
    '';
  };
in {
  home.packages = [
    upd-theme upd-theme-variant
    theme-test theme-daemon
  ];
}
