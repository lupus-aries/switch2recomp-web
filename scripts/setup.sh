#!/bin/bash
# setup.sh: everything port.sh needs, inside this repo (tools/): emsdk, hactool, libopus/libvpx for wasm64,
# the runtime objects and the shader translator. Safe to run again.
set -e
R="$(cd "$(dirname "$0")/.." && pwd)"; T="$R/tools"; mkdir -p "$T"
EMSDK_VERSION="${EMSDK_VERSION:-7.0.1}"
# an emsdk already on the machine can be used with EMSDK_ENV=<path>/emsdk_env.sh (and WEB_DEPS=<folder> for the libraries)
if [ -n "$EMSDK_ENV" ] && [ -f "$EMSDK_ENV" ]; then :
elif [ ! -f "$T/emsdk/emsdk_env.sh" ]; then
  git clone -q https://github.com/emscripten-core/emsdk.git "$T/emsdk"
fi
if [ -z "$EMSDK_ENV" ] && [ ! -f "$T/emsdk/.installed-$EMSDK_VERSION" ]; then
  (cd "$T/emsdk" && ./emsdk install "$EMSDK_VERSION" >/dev/null && ./emsdk activate "$EMSDK_VERSION" >/dev/null && touch ".installed-$EMSDK_VERSION")
fi
export EMSDK_ENV="${EMSDK_ENV:-$T/emsdk/emsdk_env.sh}"
export WEB_DEPS="${WEB_DEPS:-$T/deps}"
# hactool (ISC): NSP/XCI/NCA extraction with the user's own keys
if [ ! -x "$T/hactool/hactool" ]; then
  [ -d "$T/hactool" ] || git clone -q https://github.com/SciresM/hactool.git "$T/hactool"
  (cd "$T/hactool" && cp -n config.mk.template config.mk 2>/dev/null; make -j"$(nproc)" >/dev/null)
fi
"$R/web/build-deps.sh"
# shader translator: prebuilt web/glsl2wgsl/glsl2wgsl.wasm is used unless cargo with the wasm32 target is around
if command -v cargo >/dev/null && rustc --print target-list 2>/dev/null | grep -q wasm32-unknown-unknown && [ -n "$REBUILD_G2W" ]; then
  (cd "$R/web/glsl2wgsl" && CARGO_TARGET_DIR="$T/g2w-target" cargo build --release --lib --target wasm32-unknown-unknown -q && cp "$T/g2w-target/wasm32-unknown-unknown/release/glsl2wgsl.wasm" .)
fi
python3 "$R/web/gen_wgl_web.py" >/dev/null
OUT="$R/build/web-rt" "$R/web/build-runtime.sh"
echo "setup ok"
