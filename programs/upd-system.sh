#!/usr/bin/env bash
set -euo pipefail
mainFold=/etc/nixos

FLAGS=$(cat << EOF
  -ol or --offline - run the operation completely offline (even if have wifi, don't use it)
  -up or --upgrade - upgrade the packages from source
  -pl or --plain   - use regular update functions instead of the fancy ones
EOF
);if [ "${1-}" = "--flags" ]; then
  echo "$FLAGS"; exit 0
fi
if [ "${1-}" = "--map" ]; then
  map() {
    echo "$1=${2:-$1}";
    if [[ "$1" != "$2" ]]; then echo "$2=$2"; fi
  }
  map "-ol" "--offline"
  map "-up" "--upgrade"
  map "-pl" "--plain"
  exit 0
fi

HELP="Update system

Optional flags:
$FLAGS"

args=()
upgrade=false
offline=false
plain=false
fromAll=false
for arg in "$@"; do
  case "$arg" in
    --help | -help | -h) echo "$HELP"; exit 0 ;;
    --from-all) fromAll=true ;; # Internal: called by upd-all (quieter output)
    -ol|--offline) offline=true; args+=("--offline") ;;
    -up|--upgrade) upgrade=true ;;
    -pl|--plain) plain=true ;;
    *) echo "Unknown option '$arg'!"; echo "$HELP"; exit 1 ;;
  esac
done
sudo -v

build_system() {
  if $plain || ! command -v nom > /dev/null 2>&1; then
    sudo nixos-rebuild switch "${args[@]}"
    return
  fi

  local tmp out
  tmp=$(mktemp -d) || return
  nom build --out-link "$tmp/system" "${args[@]}" \
    "$mainFold#nixosConfigurations.$(hostname).config.system.build.toplevel" || return
  out=$(readlink -f "$tmp/system")

  sudo nix-env -p /nix/var/nix/profiles/system --set "$out" &&
    sudo "$out/bin/switch-to-configuration" switch || return
  rm -rf "$tmp"
}

$fromAll || banner "Update system"

must "Fixing permissions" sudo sh "$mainFold/perms.sh"
must "Staging config in git" sudo git -C "$mainFold" add .

if $upgrade; then
  if $offline; then
    die "Cannot upgrade packages offline!"
  fi
  must "Upgrading flake inputs" nix flake update --flake "$mainFold"
fi

if $offline; then
  step "Rebuilding system (offline)"
else
  step "Rebuilding system"
fi

must "Building and switching" build_system

if ! $fromAll; then summary; fi
printf '\n'; good "Updated system!"
