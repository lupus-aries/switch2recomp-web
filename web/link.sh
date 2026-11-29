#!/bin/bash
# links runtime + a game's code objects: web/link.sh <game obj dir> <out.js> [node|web]
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"; RTO="${RTO:-$HERE/build/web-rt}"
OBJ="$1"; OUT="$2"; ENV="${3:-web}"
command -v emcc >/dev/null || source "${EMSDK_ENV:-/mnt/jogos/emsdk/emsdk_env.sh}" >/dev/null 2>&1 || true
emcc -O2 -sMEMORY64=1 -pthread -w -I "$HERE/runtime" -c "$HERE/web/web_glue.c" -o "$RTO/web_glue.o"
ls "$OBJ"/*.o > "$OBJ/objects.rsp"
L=(-O2 -sMEMORY64=1 -pthread -sPROXY_TO_PTHREAD -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=16GB -sINITIAL_MEMORY=256MB
   -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB -sPTHREAD_POOL_SIZE=8 -sEXIT_RUNTIME=1 -sASSERTIONS=0
   -sERROR_ON_UNDEFINED_SYMBOLS=0 -sALLOW_TABLE_GROWTH)
if [ "$ENV" = node ]; then L+=(-sENVIRONMENT=node,worker -sNODERAWFS=1 --pre-js "$HERE/web/node-env.js"); else L+=(-sENVIRONMENT=web,worker --js-library "$HERE/web/wgl_lib.js" --js-library "$HERE/web/wgl_gen.js" -sEXPORTED_RUNTIME_METHODS=FS,ENV,addOnPreMain,HEAPU8 -sFORCE_FILESYSTEM=1 -sWASMFS=1); fi
emcc "${L[@]}" "$RTO"/*.o $(ls "$RTO"/*.a 2>/dev/null) @"$OBJ/objects.rsp" -o "$OUT" $LINK_EXTRA
