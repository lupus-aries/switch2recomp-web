#!/bin/bash
# builds the runtime objects for the web (wasm64 + pthreads) into $OUT (default build/web-rt)
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"; RT="$HERE/runtime"
OUT="${OUT:-$HERE/build/web-rt}"; mkdir -p "$OUT"
source "${EMSDK_ENV:-/mnt/jogos/emsdk/emsdk_env.sh}" >/dev/null 2>&1
FLAGS=(-std=gnu17 -O2 -w -fno-strict-aliasing -sMEMORY64=1 -pthread -I "$RT" -DSWR_NO_H264 -DSWR_NO_OPUS $WEB_CFLAGS)
SRCS="plat mem kernel ipc svc_core audio svc_hid svc_fs svc_vi nvdrv svc_ns2 sm86 gpu gpu_engines gpu_3d loader main nvn_hook nvn_glue gpu_nogl shader_proc backend_headless host1x edenvk_stub"
pids=()
for s in $SRCS; do
  emcc "${FLAGS[@]}" -c "$RT/$s.c" -o "$OUT/$s.o" 2> "$OUT/$s.err" && rm -f "$OUT/$s.err" &
  pids+=($!)
done
fail=0; for p in "${pids[@]}"; do wait $p || fail=1; done
for e in "$OUT"/*.err; do [ -s "$e" ] && { echo "== $e"; head -20 "$e"; }; done 2>/dev/null
exit $fail
