#!/bin/bash
# third-party libraries for the web build, compiled for wasm64 + pthreads into $WEB_DEPS (default /mnt/jogos/switch-web/deps)
set -e
D="${WEB_DEPS:-/mnt/jogos/switch-web/deps}"; mkdir -p "$D"; command -v emcc >/dev/null || source "${EMSDK_ENV:-/mnt/jogos/emsdk/emsdk_env.sh}" >/dev/null 2>&1 || true
if [ ! -f "$D/opus/build-wasm64/libopus.a" ]; then
[ -d "$D/opus" ] || git clone -q --depth 1 --branch v1.5.2 https://github.com/xiph/opus.git "$D/opus"
mkdir -p "$D/opus/build-wasm64" && cd "$D/opus/build-wasm64"
emcmake cmake .. -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="-sMEMORY64=1 -pthread -O2" -DOPUS_BUILD_TESTING=OFF -DOPUS_BUILD_PROGRAMS=OFF \
  -DOPUS_DISABLE_INTRINSICS=ON -DOPUS_INSTALL_PKG_CONFIG_MODULE=OFF -DOPUS_INSTALL_CMAKE_CONFIG_MODULE=OFF > /dev/null
emmake make -j8 > /dev/null && echo "libopus: $D/opus/build-wasm64/libopus.a"
fi
if [ ! -f "$D/libvpx/build-wasm64/libvpx.a" ]; then
[ -d "$D/libvpx" ] || git clone -q --depth 1 --branch v1.15.2 https://github.com/webmproject/libvpx.git "$D/libvpx"
mkdir -p "$D/libvpx/build-wasm64" && cd "$D/libvpx/build-wasm64"
CFLAGS="-sMEMORY64=1 -pthread -O2" CXXFLAGS="-sMEMORY64=1 -pthread -O2" LDFLAGS="-sMEMORY64=1 -pthread" emconfigure ../configure --target=generic-gnu \
  --disable-vp8 --disable-vp9-encoder --enable-vp9-decoder --disable-examples --disable-tools --disable-docs --disable-unit-tests \
  --disable-runtime-cpu-detect --enable-multithread --disable-webm-io --disable-libyuv > /dev/null
emmake make -j8 libvpx.a > /dev/null && echo "libvpx: $D/libvpx/build-wasm64/libvpx.a"
fi
