#!/bin/bash
# builds the runtime objects for the web (wasm64 + pthreads) into $OUT (default build/web-rt)
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"; RT="$HERE/runtime"
OUT="${OUT:-$HERE/build/web-rt}"; mkdir -p "$OUT"
command -v emcc >/dev/null || source "${EMSDK_ENV:-/mnt/jogos/emsdk/emsdk_env.sh}" >/dev/null 2>&1 || true
# libopus (hwopus audio): built for wasm64 by web/build-deps.sh; without it the runtime builds with SWR_NO_OPUS (mute games)
DEPS="${WEB_DEPS:-/mnt/jogos/switch-web/deps}"
if [ -f "$DEPS/opus/build-wasm64/libopus.a" ]; then OPUSF=(-I "$DEPS/opus/include"); cp "$DEPS/opus/build-wasm64/libopus.a" "$OUT/libopus.a"; else OPUSF=(-DSWR_NO_OPUS); rm -f "$OUT/libopus.a"; fi
# libvpx (VP9 movies through NVDEC), same rule
if [ -f "$DEPS/libvpx/build-wasm64/libvpx.a" ]; then VPXF=(-DSWR_HAVE_VP9 -I "$RT/vp9/include"); cp "$DEPS/libvpx/build-wasm64/libvpx.a" "$OUT/libvpx.a"; else VPXF=(); rm -f "$OUT/libvpx.a"; fi
FLAGS=(-std=gnu17 -O2 -w -fno-strict-aliasing -sMEMORY64=1 -pthread -I "$RT" -I "$HERE/web/include" -DSWR_NO_H264 "${OPUSF[@]}" "${VPXF[@]}" $WEB_CFLAGS)
GL="${WEB_GL:-1}"
if [ "$GL" = 1 ]; then GSRC="gpu_gl gl_load shader shader_proc astc glq glq_gen lsfg_stub"; else GSRC="gpu_nogl shader_proc backend_headless"; fi
SRCS="plat mem kernel ipc svc_core audio svc_hid svc_fs svc_vi nvdrv svc_ns2 sm86 gpu gpu_engines gpu_3d loader main nvn_hook nvn_glue host1x edenvk_stub $GSRC"
pids=()
for s in $SRCS; do
  emcc "${FLAGS[@]}" -c "$RT/$s.c" -o "$OUT/$s.o" 2> "$OUT/$s.err" && rm -f "$OUT/$s.err" &
  pids+=($!)
done
if [ "$GL" = 1 ]; then WGL="${WEB_WGL:-wgl_web}"; for w in backend_web $WGL; do emcc "${FLAGS[@]}" -c "$HERE/web/$w.c" -o "$OUT/$w.o" 2> "$OUT/$w.err" && rm -f "$OUT/$w.err" & pids+=($!); done; for c in bcn/bcn bcn/bcdec; do em++ -O2 -w -sMEMORY64=1 -pthread -I "$RT" -I "$RT/bcn" -c "$RT/$c.cpp" -o "$OUT/$(basename $c).o" & pids+=($!); done; fi
fail=0; for p in "${pids[@]}"; do wait $p || fail=1; done
for e in "$OUT"/*.err; do [ -s "$e" ] && { echo "== $e"; head -20 "$e"; }; done 2>/dev/null
exit $fail
