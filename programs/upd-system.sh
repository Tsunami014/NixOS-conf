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

upgrade=false
offline=false
plain=false
fromAll=false
for arg in "$@"; do
  case "$arg" in
    --help | -help | -h) echo "$HELP"; exit 0 ;;
    --from-all) fromAll=true ;; # Internal: called by upd-all (quieter output)
    -ol|--offline) offline=true ;;
    -up|--upgrade) upgrade=true ;;
    -pl|--plain) plain=true ;;
    *) echo "Unknown option '$arg'!"; echo "$HELP"; exit 1 ;;
  esac
done
sudo -v

$fromAll || banner "Update system"

must "Fixing permissions" sudo sh "$mainFold/perms.sh"
must "Staging config in git" sudo git -C "$mainFold" add .

if $upgrade; then
  if $offline; then
    die "Cannot upgrade packages offline!"
  fi
  must "Upgrading flake inputs" nix flake update --flake "$mainFold"
fi

nh_args=(--print-build-logs)
if $offline; then nh_args+=(--offline); fi
if $plain; then nh_args+=(--no-rom); fi
must "Building and switching" nh os switch "$mainFold" "${nh_args[@]}"

if ! $fromAll; then summary; fi
printf '\n'; good "Updated system!"
