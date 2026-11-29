# Switch2Recomp web (wasm64 + WebGPU)

Fork of [Switch2RECOMP](https://github.com/SwitchRECOMP-Dev/Switch2RECOMP) by MZ Labs (AGPL-3.0; credit and startup
screen kept) that runs the recompiled game in the browser. Used by the Recompendium hub. No games, keys or firmware
here: you need your own dump and your own `prod.keys`.

- `scripts/setup.sh`: emsdk, hactool, libopus/libvpx for wasm64, runtime objects.
- `scripts/port.sh <name> <game.nsp|game.xci|folder with exefs/ romfs/>` → `build/web-<name>/` (page + `game.wasm`;
  the RomFS goes in `disc/romfs/` and is read with HTTP range requests).
- Memory: wasm64 with a compact guest layout under 13 GB (`runtime/rt.h`, `runtime/mem.c`).
- Graphics: `web/wgl_lib.js` implements the OpenGL 4.3 subset the GL renderer uses on top of WebGPU, on the glq
  thread; shaders go GLSL → WGSL with naga (`web/glsl2wgsl`).
- Audio: AudioWorklet ring (`runtime/audio.c`); saves: IndexedDB after each commit (`web/shell.html`).
- Needs a browser with WebGPU and WebAssembly memory64, served with COOP/COEP (`web/serve.py` for tests).

`web/font.ttf` is DejaVu Sans (Bitstream Vera license), the fallback system font.
