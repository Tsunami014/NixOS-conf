#!/usr/bin/env bash
set -euo pipefail
mainFold=/etc/nixos

FLAGS=$(cat << EOF
  -n or --no-gc - ONLY delete old generations (no garbage collection or trash cleaning)
  -t or --trash - ONLY clean local cache files, not nixos cache
  -u - clean this user only (default)
  -s - clean system only
  -a - clean system and all users
  -k N|Nd|all or --keep N|Nd|all - keep the newest N generations, or those from the last N days (default 7d); 'all' deletes every old one
EOF
);if [ "${1-}" = "--flags" ]; then
    upd-all --flags; echo "$FLAGS"; exit 0
fi

declare -A flag_map
outmap=""
while IFS='=' read -r key value; do
  flag_map["$key"]="$value"
  outmap+="$key=$value
"
done < <(upd-all --map)
if [ "${1-}" = "--map" ]; then
  printf "%s" "${outmap%?}"; echo
  echo "-n=--no-gc"; echo "--no-gc=--no-gc"
  echo "-t=--trash"; echo "--trash=--trash"; echo "-s=-s"; echo "-a=-a"
  exit 0
fi

HELP="Clean old generations and garbage!
If collecting garbage, you may have to redownload stuff, which will probably require wifi.
This by default only cleans this user, but can clean the system too (requiring root).
Old generations are expired first, then the store is collected.

Optional flags for cleaning:
$FLAGS

This script runs the appropriate upd command afterwards
Optional flags for update scripts:
$(upd-all --flags)"

keep_num=""
keep_since=""
add_keep() {
    if [[ $1 =~ ^[1-9][0-9]*$ ]]; then keep_num=$1
    elif [[ $1 =~ ^[1-9][0-9]*d$ ]]; then keep_since=$1
    elif [ "$1" = all ]; then keep_num=1; keep_since=0h
    else echo "Invalid --keep value '$1' (use e.g. 3, 7d, or 'all')!"; exit 1
    fi
}

updargs=()
upd="u"
changedupd=false
onlytrash=false
nogc=false
while [ $# -gt 0 ]; do
  arg=$1; shift
  case "$arg" in
    --help | -help | -h) echo "$HELP"; exit 0 ;;
    -n | --no-gc) nogc=true ;;
    -t | --trash) onlytrash=true ;;
    -u | -s | -a)
        if $changedupd; then
            echo "Cannot have multiple of -u or -s or -a at the same time!"
            exit 1
        fi
        upd="${arg:1}"
        changedupd=true
    ;;
    -k | --keep)
        if [ $# -eq 0 ]; then
            echo "$arg needs a value!"; exit 1
        fi
        add_keep "$1"; shift
    ;;
    -k=* | --keep=*) add_keep "${arg#*=}" ;;
    *)
        if [[ ${flag_map["$arg"]+_} ]]; then
            updargs+=("${flag_map["$arg"]}")
        else
            echo "Unknown option '$arg'!"; echo "$HELP"; exit 1
        fi
    ;;
  esac
done

if $nogc && $onlytrash; then
    echo "Cannot have --no-gc and --trash at the same time!"
    exit 1
fi

if [ -z "$keep_num$keep_since" ]; then keep_since=7d; fi
keep_num=${keep_num:-1}
keep_since=${keep_since:-0h}

keeptxt="the newest $keep_num generation(s)"
if [ "$keep_since" != 0h ]; then
    keeptxt+=" and any from the last ${keep_since%d} days"
fi

case "$upd" in
    u) updscript="user"; scope="THIS USER" ;;
    s) updscript="system"; scope="ONLY THE SYSTEM" ;;
    a) updscript="all"; scope="THE SYSTEM AND ALL USERS" ;;
esac
suff=""
if $onlytrash; then
    what="collect ONLY THE TRASH"
elif $nogc; then
    what="delete OLD GENERATIONS (keeping $keeptxt)"
else
    what="collect ALL THE GARBAGE (keeping $keeptxt)"
    suff=" You may need to redownload stuff."
fi
banner "Collect garbage"
echo "Are you sure you want to $what for $scope?$suff"
if ! confirm ""; then
    warn "Not cleaning"
    exit 1
fi

clean_trash() { # $1 = home dir
    local dir
    for dir in "$1/.local/share/Trash" "$1/.cache"; do
        if sudo test -d "$dir"; then
            # To keep nix's eval/fetch cache, add: ! -name nix
            sudo find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
        fi
    done
}

avail() { df --output=avail -B1 "$1" | tail -n 1 | tr -d ' '; }
human() { numfmt --to=iec "$1"; }

total_freed=0
report=()
measured() { # $1 = path on the disk, $2 = label, rest = command
    local path=$1 label=$2 before freed
    shift 2
    before=$(avail "$path")
    must "$label" "$@"
    freed=$(( $(avail "$path") - before ))
    if (( freed < 0 )); then freed=0; fi
    total_freed=$(( total_freed + freed ))
    report+=("$label: $(human "$freed")")
}

if ! $onlytrash; then
    clean_args=(--keep "$keep_num" --keep-since "$keep_since" --no-gcroots)
    if $nogc; then clean_args+=(--no-gc); fi

    case "$upd" in
        u) measured /nix/store "Cleaning user" nh clean user "${clean_args[@]}" ;;
        s) measured /nix/store "Cleaning system" sudo nh clean profile /nix/var/nix/profiles/system "${clean_args[@]}" ;;
        a) measured /nix/store "Cleaning everything" nh clean all "${clean_args[@]}" ;;
    esac
fi

# Trash and caches
if ! $nogc; then
    if [ "$upd" = "a" ]; then
        for folder in "$mainFold"/users/*; do
            name=$(basename "$folder")
            measured "/home/$name" "Cleaning trash for $name" clean_trash "/home/$name"
        done
    elif [ "$upd" = "u" ]; then
        measured "$HOME" "Cleaning trash" clean_trash "$HOME"
    fi
fi

summary
printf '\n'; good 'Cleaned up!'
if ! $nogc; then
    for line in "${report[@]}"; do info "$line"; done
    info "Freed about $(human "$total_freed") in total"
fi

"upd-$updscript" "${updargs[@]}"
