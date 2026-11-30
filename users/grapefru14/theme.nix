{ config, pkgs, ... }:
let
  state = "${config.home.homeDirectory}/.local/state/theme";
  python = pkgs.python3.withPackages (ps: [ ps.pillow ]);

  upd-theme-variant = pkgs.writeShellApplication {
    name = "upd-theme-variant";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      n="''${1:?palette number}"
      mkdir -p ${state}/current
      for f in ${state}/v"$n"/*; do
        cat "$f" > "${state}/current/$(basename "$f")"
      done
      echo "$n" > ${state}/variant
    '';
  };

  pth = "/etc/nixos/users/grapefru14/programs/theme";

  upd-theme = pkgs.writeShellApplication {
    name = "upd-theme";
    runtimeInputs = [ pkgs.coreutils upd-theme-variant ];
    text = ''
      ${python}/bin/python ${pth}/upd.py
      upd-theme-variant "$(cat ${state}/variant 2>/dev/null || echo 1)"
    '';
  };
  theme-test = pkgs.writeShellApplication {
    name = "theme-test";
    text = "${python}/bin/python ${pth}/test.py";
  };
in {
  home.packages = [ upd-theme upd-theme-variant theme-test ];
}
