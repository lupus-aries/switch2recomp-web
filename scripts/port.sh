#!/bin/bash
# port.sh <name> <game.nsp | game.xci | folder with exefs/ + romfs/>  ->  build/web-<name>/
# Recompiles the game's code to WebAssembly (wasm64) and packs the page. Your own dump and your own keys:
# prod.keys from $SWITCH_KEYS, or prod.keys / keys/prod.keys / bios/prod.keys next to the game or up to 3 folders above.
# Output: index.html game.js game.wasm glsl2wgsl.wasm font.ttf game.ini exefs/ exefs.txt romfs.list + disc/romfs/
set -e
NAME="$1"; SRC="$(realpath "$2")"
[ -n "$NAME" ] && [ -e "$SRC" ] || { echo "usage: port.sh <name> <game.nsp|game.xci|folder>"; exit 2; }
R="$(cd "$(dirname "$0")/.." && pwd)"; T="$R/tools"
WORK="$R/build/work-$NAME"; OUT="$R/build/web-$NAME"; JOBS="${JOBS:-$(nproc)}"
export EMSDK_ENV="${EMSDK_ENV:-$T/emsdk/emsdk_env.sh}"
step() { echo "== $*"; }
mkdir -p "$WORK"

# ---- 1. exefs + romfs
GAME="$WORK/game"
if [ -d "$SRC/exefs" ]; then GAME="$SRC"
elif [ ! -f "$WORK/extracted.stamp" ] || [ "$(cat "$WORK/extracted.stamp")" != "$SRC" ]; then
  step "extraindo o jogo"
  KEYS="$SWITCH_KEYS"; d="$(dirname "$SRC")"
  for i in 0 1 2 3; do
    for c in "$d/prod.keys" "$d/keys/prod.keys" "$d/bios/prod.keys"; do [ -z "$KEYS" ] && [ -f "$c" ] && KEYS="$c"; done
    d="$(dirname "$d")"
  done
  [ -f "$KEYS" ] || { echo "sem prod.keys (SWITCH_KEYS ou prod.keys perto do jogo)"; exit 3; }
  HT="$T/hactool/hactool"
  # newer prod.keys have entries the old hactool rejects (34 hex digits): a filtered copy, deleted at the end
  K="$WORK/.keys"; trap 'rm -f "$K"' EXIT
  awk -F'=' '{ v=$2; gsub(/[ \t\r]/,"",v); if (length(v)==32 || length(v)==64 || length(v)==128 || length(v)==512) print }' "$KEYS" > "$K"; chmod 600 "$K"
  rm -rf "$WORK/pfs" "$WORK/game"; mkdir -p "$WORK/pfs"
  case "${SRC,,}" in
    *.xci) "$HT" -k "$K" -t xci --securedir="$WORK/pfs" "$SRC" >/dev/null 2>&1 ;;
    *) "$HT" -k "$K" -t pfs0 --pfs0dir="$WORK/pfs" "$SRC" >/dev/null 2>&1 ;;
  esac
  TK=""; tik="$(ls "$WORK/pfs"/*.tik 2>/dev/null | head -1)"
  [ -n "$tik" ] && TK="--titlekey=$(dd if="$tik" bs=1 skip=384 count=16 2>/dev/null | od -An -tx1 | tr -d ' \n')"
  PROG=""
  for n in $(ls -S "$WORK/pfs"/*.nca 2>/dev/null); do
    if "$HT" -k "$K" $TK -i "$n" 2>/dev/null | grep -q "Content Type: *Program"; then PROG="$n"; break; fi
  done
  [ -n "$PROG" ] || { echo "NCA de programa não encontrado (chaves certas? jogo base, não update?)"; exit 4; }
  # exefs and romfs separately: an update's romfs is a patch (needs the base game) and would take the exefs down with it
  mkdir -p "$WORK/game"   # hactool only makes the last folder of the path
  "$HT" -k "$K" $TK --exefsdir="$WORK/game/exefs" "$PROG" >/dev/null 2>&1
  "$HT" -k "$K" $TK --romfsdir="$WORK/game/romfs" "$PROG" >/dev/null 2>&1 || true
  [ -d "$WORK/game/romfs" ] || { echo "sem RomFS (update? use o jogo base)"; exit 4; }
  [ -f "$WORK/game/exefs/main" ] || { echo "extração falhou (sem exefs/main)"; exit 4; }
  rm -rf "$WORK/pfs"; echo "$SRC" > "$WORK/extracted.stamp"
fi

# ---- 2. ARM64 -> C (switchrecomp.py), then C -> wasm64
step "traduzindo ARM64 para C"
SWR_NO_ROMFS_COPY=1 python3 "$R/switchrecomp.py" "$GAME" -o game --outdir "$WORK" --no-build -q
step "compilando para WebAssembly ($JOBS por vez)"
source "$EMSDK_ENV" >/dev/null 2>&1
OBJ="$WORK/obj"; mkdir -p "$OBJ"
export RT="$R/runtime" OBJ
ls "$WORK/game_build"/*.c | xargs -P "$JOBS" -I{} sh -c 'b=$(basename {} .c); [ "$OBJ/$b.o" -nt {} ] || emcc -O2 -fno-strict-aliasing -fwrapv -w -sMEMORY64=1 -pthread -I "$RT" -c {} -o "$OBJ/$b.o"'
[ -f "$R/build/web-rt/main.o" ] || "$R/scripts/setup.sh"
step "ligando"
rm -rf "$OUT"; mkdir -p "$OUT"
LINK_EXTRA="-Wl,--allow-multiple-definition" "$R/web/link.sh" "$OBJ" "$OUT/game.js" web

# ---- 3. the page and the data
step "empacotando"
cp "$R/web/shell.html" "$OUT/index.html"; cp "$R/web/glsl2wgsl/glsl2wgsl.wasm" "$OUT/"
[ -f "$R/web/font.ttf" ] && cp "$R/web/font.ttf" "$OUT/font.ttf"
sed -e 's/^fullscreen=.*/fullscreen=0/' -e 's/^lsfg=1/lsfg=0/' -e 's/^log=.*/log=0/' "$WORK/game.ini" > "$OUT/game.ini"
mkdir -p "$OUT/exefs"; cp "$WORK/game_data/exefs/"* "$OUT/exefs/"; (cd "$OUT/exefs" && ls -1) > "$OUT/exefs.txt"
python3 "$R/web/romfs_list.py" "$GAME/romfs" > "$OUT/romfs.list"
mkdir -p "$OUT/disc"; ln -sfn "$(realpath "$GAME/romfs")" "$OUT/disc/romfs"
du -sh "$OUT/game.wasm" | awk '{print "game.wasm: " $1}'
echo "pronto: $OUT"
