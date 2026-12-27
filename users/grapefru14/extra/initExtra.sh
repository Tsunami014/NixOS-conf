__os_icon() (
  [[ -r /etc/os-release ]] && . /etc/os-release
  case $OSTYPE in
    darwin*)       i=$'\uf179' ;;
    msys*|cygwin*) i=$'\uf17a' ;;
    freebsd*)      i=$'\uf30c' ;;
    *) case $ID in
         ubuntu)      i=$'\uf31b' ;;
         debian)      i=$'\uf306' ;;
         raspbian)    i=$'\uf315' ;;
         arch)        i=$'\uf303' ;;
         manjaro)     i=$'\uf312' ;;
         fedora)      i=$'\uf30a' ;;
         linuxmint)   i=$'\uf30e' ;;
         opensuse*)   i=$'\uf314' ;;
         alpine)      i=$'\uf300' ;;
         nixos)       i=$'\uf313' ;;
         gentoo)      i=$'\uf30d' ;;
         pop)         i=$'\uf32a' ;;
         *)           i=$'\uf17c' ;; # generic Tux
       esac ;;
  esac
  printf '%s' "$i"
)
OS_ICON=$(__os_icon)

PROMPT_DIRTRIM=3 # /a/b/c/d/e/f/g/ -> .../e/f/g/
__prompt() (
  symbols="ᚠᚢᚣᚤᚥᚦᚧᚨᚩᚫᚬᚭᚮᚯᚰᚱᚲᚳᚴᚵᚷᚸᚹᚺᚻᚼᚾᚿᛁᛂᛃᛄᛅᛆᛇᛈᛉᛊᛋᛌᛍᛎᛏᛐᛒᛓᛗᛘᛚᛛᛜᛝᛞᛟᛠᛡᛢᛣᛤᛥᛦᛨᛩᛪᛮᛯᛰᛳᛵᛶᛷ≈∿≋≀≣⌇☨♰✠⌀☾☽☼❉♧★☆✧✦✶✷✸✹⛧▵⋄⛋❤♥᛫᛬ː𖤐₸⟛þð∑ⴵ"
  n=${#symbols}
  c() { printf '\001\e[%sm\002' "$1"; } # Colour
  g() { printf ' \001\e[1D%s\002' "$1"; } # Glyph
  p() { local s=$1; printf '%s' "${s@P}"; } # Prompt escapes

  c '31';     g ''
  c '30;41';  g "$OS_ICON"

  c '31;43';  g ''
  c '30';     if [[ $SSH_CONNECTION ]]; then p ' \u '; else printf '  '; fi

  c '33;42';   g ''
  c '30;42';   printf ' %s%s ' "${symbols:$$ % n:1}" "${symbols:($$ / n + $$) % n:1}"
  c '32;46';   g ''
  c '36;100';  g ''

  branch=$(git branch --show-current 2>/dev/null)
  (( ${#branch} > 20 )) && branch="${branch:0:19}…"
  [[ $branch ]] && { c '34'; printf ' %s %s %s' "$(g '')" "$branch" "$(g '')"; }

  c '35';    p ' \w \$ '
  c '0;90';  g ''

  c '0';  printf ' '
)
PS1='$(__prompt)'

export NIX_SHELL_PRESERVE_PROMPT=1
