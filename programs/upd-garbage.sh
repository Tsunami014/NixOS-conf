#!/usr/bin/env bash
set -euo pipefail
mainFold=/etc/nixos

FLAGS=$(cat << EOF
  -t or --trash - ONLY clean local cache files, not nixos cache
  -s - clean system garbage only
  -a - clean both system and user garbage
  -k N|Nd|all or --keep N|Nd|all - keep the newest N generations, or those from the last N days (default 7d); 'all' deletes every old one
EOF
);if [ "${1-}" = "--flags" ]; then
    upd-all --flags; echo "$FLAGS"; exit 0
fi

HELP="Clean the garbage!
If cleaning system, will have to recache everything again, and will probably require wifi.
This by default only cleans the user garbage, but can clean system garbage too (requiring root).
Old generations are expired first, then the store is collected once at the end.

Optional flags for cleaning:
$FLAGS

This script runs the appropriate upd command afterwards
Optional flags for update scripts:
$(upd-all --flags)"

declare -A flag_map
outmap=""
while IFS='=' read -r key value; do
  flag_map["$key"]="$value"
  outmap+="$key=$value
"
done < <(upd-all --map)
if [ "${1-}" = "--map" ]; then
  printf "%s" "${outmap%?}"; echo
  echo "-t=--trash"; echo "--trash=--trash"; echo "-s=-s"; echo "-a=-a"
  exit 0
fi

updargs=()
upd="u"
onlytrash=false
keep_num=""
keep_since=""
add_keep() {
    if [[ $1 =~ ^[1-9][0-9]*$ ]]; then keep_num=$1
    elif [[ $1 =~ ^[1-9][0-9]*d$ ]]; then keep_since=$1
    elif [ "$1" = all ]; then keep_num=1; keep_since=0h
    else echo "Invalid --keep value '$1' (use e.g. 3, 7d, or 'all')!"; exit 1
    fi
}
while [ $# -gt 0 ]; do
  arg=$1; shift
  case "$arg" in
    --help | -help | -h) echo "$HELP"; exit 0 ;;
    -t | --trash) onlytrash=true ;;
    -a | -s)
        if [ "$upd" != "u" ]; then
            echo "Cannot have -s and -a at the same time!"
            exit 1
        fi
        upd="${arg:1}"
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

if [ -z "$keep_num$keep_since" ]; then keep_since=7d; fi
keep_num=${keep_num:-1}
keep_since=${keep_since:-0h}

keeptxt="the newest $keep_num generation(s)"
if [ "$keep_since" != 0h ]; then
    keeptxt+=" and any from the last ${keep_since%d} days"
fi

nixkeep=$keep
if [ "$keep" = "all" ]; then
    nixkeep="old"
    keeptxt="no old generations"
else
    keeptxt="generations from the last ${keep%d} days"
fi

case "$upd" in
    a) updscript="all"; scope="THE SYSTEM AND ALL USERS" ;;
    s) updscript="system"; scope="ONLY THE SYSTEM" ;;
    u) updscript="user"; scope="THIS USER" ;;
esac
if $onlytrash; then
    trashtxt="ONLY THE TRASH"
    suff=""
else
    trashtxt="ALL THE GARBAGE (keeping $keeptxt)"
    suff=" You may need to redownload stuff."
fi
banner "Collect garbage"
if ! confirm "Are you sure you want to collect $trashtxt for $scope?$suff"; then
    warn "Not cleaning."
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

usernames=()
for folder in "$mainFold"/users/*; do
    usernames+=("$(basename "$folder")")
done

free_before=$(df --output=avail -B1 /nix/store | tail -n 1 | tr -d ' ')

if ! $onlytrash; then
    since=$keep
    if [ "$keep" = all ]; then since=0h; fi
    clean_args=(--keep "$keep_num" --keep-since "$keep_since" --no-gcroots)

    case "$upd" in
        u) must "Cleaning user" nh clean user "${clean_args[@]}" ;;
        s) must "Cleaning system" sudo nh clean profile /nix/var/nix/profiles/system "${clean_args[@]}" ;;
        a) must "Cleaning everything" nh clean all "${clean_args[@]}" ;;
    esac
fi

# Trash and caches
if [ "$upd" = "a" ]; then
    for name in "${usernames[@]}"; do
        step "Cleaning trash for $name"
        clean_trash "/home/$name"
        step_done
    done
elif [ "$upd" = "u" ]; then
    step "Cleaning trash"
    clean_trash "/home/$USER"
    step_done
fi

free_after=$(df --output=avail -B1 /nix/store | tail -n 1 | tr -d ' ')
freed=$(( free_after - free_before ))
summary
printf '\n'; good 'Collected garbage!'
if (( freed > 0 )); then
    info "Freed about $(numfmt --to=iec "$freed")"
fi

"upd-$updscript" "${updargs[@]}"
