#!/bin/bash
# builds the wgl unit test into $1 (default /mnt/jogos/switch-web/wgltest)
set -e; T="$(cd "$(dirname "$0")" && pwd)"; W="$T/.."; OUT="${1:-/mnt/jogos/switch-web/wgltest}"; mkdir -p "$OUT"
source /mnt/jogos/emsdk/emsdk_env.sh >/dev/null 2>&1
emcc -O1 -sMEMORY64=1 -pthread -w -I "$W/include" "$T/wgltest.c" "$W/wgl_web.c" -o "$OUT/wgltest.html" --js-library "$W/wgl_lib.js" --js-library "$W/wgl_gen.js" \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sPTHREAD_POOL_SIZE=2 -sENVIRONMENT=web,worker -sERROR_ON_UNDEFINED_SYMBOLS=0
cp /mnt/jogos/switch-web/glsl2wgsl/target/wasm32-unknown-unknown/release/glsl2wgsl.wasm "$OUT/"
