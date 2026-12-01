// wgl: the OpenGL 4.3 subset SwitchRecomp's GL renderer uses, on WebGPU. Runs on the glq thread (a worker):
// every wglj_* is called from web/wgl_web.c with pointers as plain numbers. Rendering keeps GL's row order
// (row 0 = GL's bottom row): vertex shaders flip y, so viewports, scissors, gl_FragCoord and texture rows
// line up with GL without other changes; only the final present flips the image.
addToLibrary({
  $WGL__deps: ['glq_web_ready', 'glq_web_pump', 'glq_web_unpark', 'glq_web_head_addr', 'malloc'],
  $WGL: {
    dev: null, q: null, ok: false, parkedN: 0, missed: {},
    names: 1, buf: {}, tex: {}, smp: {}, fbo: {}, vao: {}, sh: {}, prog: {}, pipe: {}, query: {},
    // state
    st: null, enc: null, pass: null, passKey: null, epoch: 1, pendingClears: null,
    miss(n) { if (!WGL.missed[n]) { WGL.missed[n] = 1; console.warn('wgl: not implemented: ' + n); } },
    str(p) { return p ? UTF8ToString(p) : ''; },
    u32(p) { return HEAPU32[p / 4]; }, i32(p) { return HEAP32[p / 4]; }, f32(p) { return HEAPF32[p / 4]; },
    setU32(p, v) { HEAPU32[p / 4] = v; }, setI32(p, v) { HEAP32[p / 4] = v; },
    bytes(p, n) { return HEAPU8.slice(p, p + n); },

    async start() {
      var ok = 0;
      try {
        WGL.g2w = await WGL.loadG2W();
        var ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        var feats = ['texture-compression-bc', 'depth32float-stencil8', 'float32-filterable', 'rg11b10ufloat-renderable', 'unorm16-texture-formats', 'snorm16-texture-formats', 'clip-distances', 'dual-source-blending', 'texture-component-swizzle', 'float32-blendable', 'texture-formats-tier1', 'texture-formats-tier2']
          .filter(f => ad.features.has(f));
        var lim = {}; for (var k of ['maxUniformBuffersPerShaderStage', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage',
          'maxStorageTexturesPerShaderStage', 'maxBindingsPerBindGroup', 'maxTextureDimension2D', 'maxTextureArrayLayers', 'maxBufferSize', 'maxStorageBufferBindingSize',
          'maxVertexBuffers', 'maxVertexAttributes', 'maxColorAttachmentBytesPerSample', 'maxInterStageShaderVariables', 'maxDynamicUniformBuffersPerPipelineLayout']) lim[k] = ad.limits[k];
        WGL.dev = await ad.requestDevice({ requiredFeatures: feats, requiredLimits: lim });
        WGL.feats = new Set(feats); WGL.q = WGL.dev.queue;
        WGL.dev.lost.then(i => console.error('wgl: device lost', i.message));
        WGL.dev.onuncapturederror = e => { if ((WGL.nerr = (WGL.nerr || 0) + 1) <= 30) console.error('wgl: ' + e.error.message); };
        WGL.init(); ok = 1;
        console.log('wgl: WebGPU ready (' + (ad.info ? ad.info.vendor + ' ' + ad.info.architecture : '') + '), features ' + feats.join(','));
      } catch (e) { console.error('wgl: no WebGPU', e); }
      _glq_web_ready(ok);
      if (ok) { WGL.loop(); setInterval(() => { var f = WGL.frames || 0;
        if (WGL.parkedN && Date.now() - WGL.parkT > 5000) console.warn('wgl: GL queue waiting for the GPU for ' + ((Date.now() - WGL.parkT) / 1000 | 0) + ' s (' + WGL.parkWhat + ')');
        else if (f == WGL.lastF) console.warn('wgl: no new frame in 5 s (pumps ' + (WGL.pumps || 0) + ', draws ' + JSON.stringify(WGL.stats || {}) + ')');
        WGL.lastF = f; }, 5000); }
    },
    // glsl2wgsl.wasm (web/glsl2wgsl): naga with the rewrite of the runtime's GLSL
    async loadG2W() {
      var url = (typeof Module.swrG2W == 'string') ? Module.swrG2W : (scriptDirectory + 'glsl2wgsl.wasm');
      var r = await WebAssembly.instantiate(await (await fetch(url)).arrayBuffer(), {});
      var x = r.instance.exports, te = new TextEncoder(), td = new TextDecoder();
      return (stage, src) => {
        var b = te.encode(src), p = x.g2w_alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b);
        var lp = x.g2w_alloc(8), rp = x.g2w_convert(stage, p, b.length, lp); var n = new Uint32Array(x.memory.buffer, lp, 1)[0];
        var s = td.decode(new Uint8Array(x.memory.buffer, rp, n)); x.g2w_free(p, b.length); x.g2w_free(lp, 8); return s;
      };
    },
    // the queue runner: run queued GL calls, then come back when there's more or a parked call is done
    loop() {
      if (WGL.parkedN) return;
      var more = _glq_web_pump(); WGL.pumps = (WGL.pumps || 0) + 1;
      if (WGL.parkedN) return;
      if (more) { WGL.soon(); return; }
      var a = Number(_glq_web_head_addr()), v = HEAP32[a / 4];
      if (typeof Atomics.waitAsync == 'function') {
        var w = Atomics.waitAsync(HEAP32, a / 4, v, 4);
        if (w.async) w.value.then(() => WGL.loop()); else WGL.soon();
      } else setTimeout(() => WGL.loop(), 1);
    },
    soon() { if (!WGL.mc) { WGL.mc = new MessageChannel(); WGL.mc.port1.onmessage = () => WGL.loop(); } WGL.mc.port2.postMessage(0); },
    park(promise, what) { WGL.parkedN++; WGL.parkWhat = what || '?'; WGL.parkT = Date.now(); promise.catch(e => console.error('wgl: readback', e)).finally(() => { WGL.parkedN--; _glq_web_unpark(); if (!WGL.parkedN) WGL.loop(); }); },

    init() {
      var st = WGL.st = {
        arrayBuf: 0, elemBuf: 0, uniformBuf: 0, ssboBuf: 0, copyRead: 0, copyWrite: 0, unpackBuf: 0, packBuf: 0,
        ubo: [], ssbo: [], unit: 0, units: [], samplers: [], img: [],
        drawFbo: 0, readFbo: 0, vao: 0, prog: 0, pipe: 0,
        vp: [0, 0, 1280, 720], sc: [0, 0, 1 << 14, 1 << 14], scissor: false, depthRange: [0, 1],
        cull: false, cullFace: 0x0405, front: 0x0901, depthTest: false, depthMask: true, depthFunc: 0x0201,
        stencilTest: false, stencil: [{ func: 0x0207, ref: 0, mask: 0xFF, fail: 0x1E00, zfail: 0x1E00, zpass: 0x1E00, wmask: 0xFF }, { func: 0x0207, ref: 0, mask: 0xFF, fail: 0x1E00, zfail: 0x1E00, zpass: 0x1E00, wmask: 0xFF }],
        blend: [], cmask: [], blendColor: [0, 0, 0, 0], clearColor: [0, 0, 0, 0], clearDepth: 1, clearStencil: 0,
        primRestart: false, restartIndex: 0, polyOffset: false, poff: [0, 0], clipZero: false, unpackRow: 0, unpackAlign: 4, packRow: 0, packAlign: 4,
        attr0: [], drawBufs: [0x8CE0],
      };
      for (var i = 0; i < 8; i++) { st.blend.push({ on: false, sc: 1, dc: 0, sa: 1, da: 0, ec: 0x8006, ea: 0x8006 }); st.cmask.push(15); }
      for (var i = 0; i < 16; i++) st.attr0.push([0, 0, 0, 1]);
      WGL.vao[0] = WGL.newVao();
      WGL.fbo[0] = { def: true, color: [null], depth: null, bufs: [0x8CE0] };
      WGL.win = { w: 1280, h: 720 };
      WGL.fb0Tex = null;
      WGL.arena = WGL.dev.createBuffer({ size: 4 << 20, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      WGL.arenaOff = 0; WGL.arenaCpu = new Uint8Array(4 << 20); WGL.arenaLo = 0;
      WGL.pipeCache = new Map(); WGL.bglCache = new Map(); WGL.layoutCache = new Map(); WGL.smpCache = new Map();
      WGL.dummy = {};
      try { WGL.cfg = new URLSearchParams(self.location.search); } catch (e) { WGL.cfg = new URLSearchParams(''); }
      WGL.dumpAt = +(WGL.cfg.get('wgldump') || 0); WGL.rtSeen = new Map();
    },
    newVao() { var a = []; for (var i = 0; i < 16; i++) a.push({ on: false, buf: 0, size: 4, type: 0x1406, norm: false, int: false, stride: 0, off: 0, div: 0 }); return { attr: a, elem: 0 }; },
    gen(n, p, mk) { for (var i = 0; i < n; i++) { var id = WGL.names++; if (mk) mk(id); WGL.setU32(p + 4 * i, id); } },

    // ---------- command encoding: one encoder at a time, submitted when a CPU write would race it
    encoder() { if (!WGL.enc) { WGL.enc = WGL.dev.createCommandEncoder(); WGL.epoch++; } return WGL.enc; },
    flushArena() {
      if (WGL.arenaOff > WGL.arenaLo) { WGL.q.writeBuffer(WGL.arena, WGL.arenaLo, WGL.arenaCpu, WGL.arenaLo, WGL.arenaOff - WGL.arenaLo); WGL.arenaLo = WGL.arenaOff; }
    },
    submit() {
      WGL.endPass();
      WGL.flushArena();
      if (WGL.enc) { WGL.q.submit([WGL.enc.finish()]); WGL.enc = null; }
      for (var k in WGL.buf) { var b = WGL.buf[k]; if (b.used) b.used = null; }
      for (var k in WGL.tex) WGL.tex[k].usedE = 0;
    },
    // a small block of per-draw data (loose uniforms, constant attributes); 256 aligned
    arenaAlloc(n) {
      n = (n + 255) & ~255;
      if (WGL.arenaOff + n > WGL.arena.size) { WGL.submit(); WGL.arena = WGL.dev.createBuffer({ size: WGL.arena.size, usage: WGL.arena.usage }); WGL.arenaOff = 0; WGL.arenaLo = 0; }
      var o = WGL.arenaOff; WGL.arenaOff += n; return o;
    },

    // ---------- buffers
    bufObj(id) { var b = WGL.buf[id]; if (!b) b = WGL.buf[id] = { id: id, gpu: null, size: 0, used: null }; return b; },
    bufAlloc(b, size) {
      // + 64 KB slack: uniform blocks are declared as 64 KB arrays and WebGPU checks the bound size against that
      var cap = (size + 65536 + 255) & ~255;
      b.gpu = WGL.dev.createBuffer({ size: cap, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.INDIRECT });
      b.size = size; b.used = null;
    },
    bufUse(b, lo, hi) { if (!b.used) b.used = []; b.used.push(lo, hi); },
    bufHazard(b, lo, hi) { var u = b.used; if (!u || !WGL.enc) return false; for (var i = 0; i < u.length; i += 2) if (lo < u[i + 1] && u[i] < hi) return true; return false; },
    bufWrite(b, off, src) {
      if (!b.gpu) return;
      var n = src.length & ~3; if (!n) return;
      if (WGL.bufHazard(b, off, off + n)) WGL.submit();
      WGL.q.writeBuffer(b.gpu, off, src, 0, n);
    },
    target(t) {
      var st = WGL.st;
      switch (t) {
        case 0x8892: return 'arrayBuf'; case 0x8893: return 'elemBuf'; case 0x8A11: return 'uniformBuf'; case 0x90D2: return 'ssboBuf';
        case 0x8F36: return 'copyRead'; case 0x8F37: return 'copyWrite'; case 0x88EC: return 'unpackBuf'; case 0x88EB: return 'packBuf';
      } return 'other';
    },
    bound(t) { var k = WGL.target(t); if (k == 'elemBuf') return WGL.vao[WGL.st.vao].elem; return WGL.st[k] || 0; },

    // ---------- textures
    fmt(ifmt) {
      var F = WGL.FMT[ifmt]; if (!F) { WGL.miss('format 0x' + ifmt.toString(16)); F = WGL.FMT[0x8058]; } return F;
    },
    texObj(id) { var t = WGL.tex[id]; if (!t) t = WGL.tex[id] = { id: id, gpu: null, target: 0, views: {}, params: { minf: 0x2702, magf: 0x2601, ws: 0x2901, wt: 0x2901, wr: 0x2901, base: 0, max: 1000, cmp: 0, cmpf: 0x0203 }, usedE: 0 }; return t; },
    texStorage(target, levels, ifmt, w, h, d) {
      var st = WGL.st, id = WGL.unitTex(target); if (!id) return;
      var t = WGL.texObj(id), F = WGL.fmt(ifmt);
      var cube = target == 0x8513 || target == 0x9009;
      var layers = target == 0x806F ? 1 : (target == 0x8C1A || target == 0x9009) ? d : cube ? 6 : 1;
      var depth3 = target == 0x806F ? d : 1;
      if (F.bc) { w = Math.max(4, (w + 3) & ~3); h = Math.max(4, (h + 3) & ~3); }
      var usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
      if (F.rt) usage |= GPUTextureUsage.RENDER_ATTACHMENT;
      if (F.storage) usage |= GPUTextureUsage.STORAGE_BINDING;
      if (t.gpu) t.gpu.destroy();
      t.gpu = WGL.dev.createTexture({ size: [w, h, target == 0x806F ? depth3 : layers], mipLevelCount: Math.max(1, levels), format: F.wf, dimension: target == 0x806F ? '3d' : '2d', usage: usage, viewFormats: F.srgbPair ? [F.srgbPair] : [] });
      if (WGL.cfg && WGL.cfg.get('wgltex')) console.log('wgl tex ' + id + ' target 0x' + target.toString(16) + ' ' + F.wf + ' ' + w + 'x' + h + 'x' + d + ' levels ' + levels + ' ifmt 0x' + ifmt.toString(16));
      t.target = target; t.F = F; t.ifmt = ifmt; t.w = w; t.h = h; t.layers = layers; t.levels = Math.max(1, levels); t.views = {}; t.cube = cube;
    },
    viewFmt(t, layer, level, fmt) {
      var key = 'f:' + fmt + ':' + layer + ':' + level, v = t.views[key];
      if (!v) v = t.views[key] = t.gpu.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: level, mipLevelCount: 1, format: fmt });
      return v;
    },
    unitTex(target) { var u = WGL.st.units[WGL.st.unit]; return u ? (u[target] || 0) : 0; },
    view(t, dim, base, count, aspect, level, nlevels, swz) {
      if (swz && (swz == 'rgba' || !WGL.feats.has('texture-component-swizzle'))) swz = null;
      var key = dim + ':' + base + ':' + count + ':' + aspect + ':' + level + ':' + nlevels + ':' + (swz || '');
      var v = t.views[key];
      if (!v) { var d = { dimension: dim, baseArrayLayer: base, arrayLayerCount: count, aspect: aspect, baseMipLevel: level, mipLevelCount: nlevels }; if (swz) d.swizzle = swz; v = t.views[key] = t.gpu.createView(d); }
      return v;
    },
    // pixel data from wasm memory in the texture's layout (rows of w texels, tightly packed)
    texBytes(t, fmt, type, w, h, d, p) {
      var st = WGL.st, F = t.F;
      if (st.unpackBuf) { var b = WGL.buf[st.unpackBuf]; WGL.miss('unpack buffer'); return null; }
      if (!p) return null;
      var src = WGL.srcFmt(fmt, type), bpp = src.bpp;
      if (!src.conv && bpp != F.bpp) WGL.miss('upload size mismatch: ' + F.wf + ' from fmt 0x' + fmt.toString(16) + ' type 0x' + type.toString(16));
      var row = (st.unpackRow || w) * bpp; row = (row + st.unpackAlign - 1) & ~(st.unpackAlign - 1);
      var out = new Uint8Array(w * h * d * F.bpp), tight = w * bpp;
      for (var z = 0; z < d; z++) for (var y = 0; y < h; y++) {
        var s = p + (z * h + y) * row, o = (z * h + y) * w * F.bpp;
        var line = HEAPU8.subarray(s, s + tight);
        if (src.conv) src.conv(line, out, o, w); else out.set(line, o);
      }
      return out;
    },
    srcFmt(fmt, type) {
      var comps = { 0x1903: 1, 0x8D94: 1, 0x8227: 2, 0x8228: 2, 0x1907: 3, 0x8D98: 3, 0x1908: 4, 0x8D99: 4, 0x80E1: 4, 0x1902: 1, 0x84F9: 1, 0x1901: 1 }[fmt] || 4;
      var size = { 0x1401: 1, 0x1400: 1, 0x1403: 2, 0x1402: 2, 0x1405: 4, 0x1404: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2, 0x84FA: 4, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4, 0x8DAD: 8, 0x8363: 2, 0x8033: 2, 0x8034: 2, 0x8366: 2, 0x8365: 2 }[type] || 1;
      var packed = { 0x84FA: 1, 0x8368: 1, 0x8C3B: 1, 0x8C3E: 1, 0x8DAD: 1, 0x8363: 1, 0x8033: 1, 0x8034: 1, 0x8366: 1, 0x8365: 1 }[type];
      var bpp = packed ? size : comps * size, conv = null;
      if (type == 0x8363) conv = (l, o, oo, w) => { for (var i = 0; i < w; i++) { var v = l[2 * i] | (l[2 * i + 1] << 8); o[oo + 4 * i] = ((v >> 11) & 31) * 255 / 31; o[oo + 4 * i + 1] = ((v >> 5) & 63) * 255 / 63; o[oo + 4 * i + 2] = (v & 31) * 255 / 31; o[oo + 4 * i + 3] = 255; } };
      else if (type == 0x8034 || type == 0x8366) conv = (l, o, oo, w) => { for (var i = 0; i < w; i++) { var v = l[2 * i] | (l[2 * i + 1] << 8); if (type == 0x8034) { o[oo + 4 * i] = ((v >> 11) & 31) * 255 / 31; o[oo + 4 * i + 1] = ((v >> 6) & 31) * 255 / 31; o[oo + 4 * i + 2] = ((v >> 1) & 31) * 255 / 31; o[oo + 4 * i + 3] = (v & 1) * 255; } else { o[oo + 4 * i] = (v & 31) * 255 / 31; o[oo + 4 * i + 1] = ((v >> 5) & 31) * 255 / 31; o[oo + 4 * i + 2] = ((v >> 10) & 31) * 255 / 31; o[oo + 4 * i + 3] = (v >> 15) * 255; } } };
      else if (type == 0x8033) conv = (l, o, oo, w) => { for (var i = 0; i < w; i++) { var v = l[2 * i] | (l[2 * i + 1] << 8); o[oo + 4 * i] = ((v >> 12) & 15) * 17; o[oo + 4 * i + 1] = ((v >> 8) & 15) * 17; o[oo + 4 * i + 2] = ((v >> 4) & 15) * 17; o[oo + 4 * i + 3] = (v & 15) * 17; } };
      else if (comps == 3 && size == 1) conv = (l, o, oo, w) => { for (var i = 0; i < w; i++) { o[oo + 4 * i] = l[3 * i]; o[oo + 4 * i + 1] = l[3 * i + 1]; o[oo + 4 * i + 2] = l[3 * i + 2]; o[oo + 4 * i + 3] = 255; } };
      else if (fmt == 0x80E1 && size == 1) conv = (l, o, oo, w) => { for (var i = 0; i < w; i++) { o[oo + 4 * i] = l[4 * i + 2]; o[oo + 4 * i + 1] = l[4 * i + 1]; o[oo + 4 * i + 2] = l[4 * i]; o[oo + 4 * i + 3] = l[4 * i + 3]; } };
      return { bpp: bpp, conv: conv };
    },
    // ---------- shaders
    compile(s) {
      var stage = s.type == 0x8B31 ? 0 : s.type == 0x8B30 ? 1 : 2;
      var out = WGL.g2w(stage, s.src);
      if (out[0] == 'E') { s.ok = false; s.log = out.slice(1); console.warn('wgl: shader did not translate:\n' + s.log.slice(0, 2000) + '\n--- source:\n' + s.src.slice(0, 3000)); return; }
      var w = out.slice(1); s.wgsl = w; s.ok = true;
      s.uniforms = []; var m, re = /^\/\/U (\S+) (\S+) (\d+)$/gm;
      while ((m = re.exec(w))) s.uniforms.push({ name: m[1], type: m[2], binding: +m[3] });
      s.binds = WGL.reflect(w);
      s.inputs = []; if (stage == 0) { var em = /@vertex\s*fn\s+main\s*\(([\s\S]*?)\)\s*(?:->|\{)/.exec(w); if (em) { var am, ar = /@location\((\d+)\)\s*\w+\s*:\s*([\w<>]+)/g; while ((am = ar.exec(em[1]))) s.inputs.push({ loc: +am[1], ty: am[2] }); } }
      s.outputs = []; if (stage == 1) { var om, orx = /@location\((\d+)\)\s*\w+\s*:/g; var fo = /struct FragmentOutput\s*\{([^}]*)\}/.exec(w); if (fo) while ((om = orx.exec(fo[1]))) s.outputs.push(+om[1]); }
      // the GL renderer samples inside branches (alpha test, bounds checks): GLSL allows it, WGSL wants this
      s.mod = WGL.dev.createShaderModule({ code: 'diagnostic(off, derivative_uniformity);\n' + w });
    },
    reflect(w) {
      var r = [], m, re = /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<([^>]*)>)?\s+(\w+)\s*:\s*([^;]+);/g;
      while ((m = re.exec(w))) {
        var g = +m[1], b = +m[2], space = m[3] || '', ty = m[5].trim(), e = { g: g, b: b, name: m[4], ty: ty };
        if (space.startsWith('uniform')) e.kind = 'ubo';
        else if (space.startsWith('storage')) { e.kind = 'ssbo'; e.ro = !space.includes('read_write'); }
        else if (ty.startsWith('sampler_comparison')) e.kind = 'scmp';
        else if (ty.startsWith('sampler')) e.kind = 'smp';
        else if (ty.startsWith('texture_storage')) { e.kind = 'img'; var sm = /texture_storage_(\w+)<(\w+),\s*(\w+)>/.exec(ty); e.dim = sm[1]; e.sfmt = sm[2]; e.access = sm[3]; }
        else if (ty.startsWith('texture')) {
          e.kind = 'tex'; var tm = /texture_(depth_)?(multisampled_)?(\w+?)(<(\w+)>)?$/.exec(ty);
          e.depth = !!tm[1]; e.ms = !!tm[2]; e.dim = { '1d': '1d', '2d': '2d', '2d_array': '2d-array', 'cube': 'cube', 'cube_array': 'cube-array', '3d': '3d' }[tm[3]] || '2d';
          e.st = e.depth ? 'depth' : tm[5] == 'i32' ? 'sint' : tm[5] == 'u32' ? 'uint' : 'float';
        }
        r.push(e);
      }
      return r;
    },
    progStages() {
      // the vertex/fragment/compute shaders active now: glUseProgram wins over the bound pipeline
      var st = WGL.st;
      if (st.prog) { var p = WGL.prog[st.prog]; return p ? p.st : {}; }
      var pp = WGL.pipe[st.pipe]; if (!pp) return {};
      var o = {}; for (var k of ['v', 'f', 'c']) { var p = WGL.prog[pp[k]]; if (p && p.st[k]) o[k] = p.st[k], o[k + 'p'] = p; } return o;
    },

    // ---------- framebuffers / passes
    fbObj(id) { var f = WGL.fbo[id]; if (!f) f = WGL.fbo[id] = { color: [], depth: null, bufs: [0x8CE0] }; return f; },
    fb0() {
      var w = WGL.win.w, h = WGL.win.h;
      if (!WGL.fb0Tex || WGL.fb0Tex.width != w || WGL.fb0Tex.height != h) {
        WGL.fb0Tex = WGL.dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
        WGL.fb0View = WGL.fb0Tex.createView();
        WGL.fb0Depth = WGL.dev.createTexture({ size: [w, h], format: 'depth24plus-stencil8', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      }
    },
    // the attachments of a framebuffer as {view, fmt, w, h, tex}
    fbTargets(id) {
      var f = WGL.fbObj(id), cols = [], dep = null;
      if (f.def) { WGL.fb0(); cols.push({ view: WGL.fb0View, fmt: 'rgba8unorm', w: WGL.win.w, h: WGL.win.h, key: 'fb0' }); dep = { view: WGL.fb0Depth.createView(), fmt: 'depth24plus-stencil8', w: WGL.win.w, h: WGL.win.h, key: 'fb0d', stencil: true }; return { cols: cols, dep: dep }; }
      var att = (a) => {
        if (!a) return null; var t = WGL.tex[a.tex]; if (!t || !t.gpu) return null;
        var layer = a.layer >= 0 ? a.layer : 0;
        var lin = !WGL.st.fbSrgb && t.F.wf.endsWith('-srgb') && t.F.srgbPair;
        return { att: { level: a.level, layer: layer }, view: lin ? WGL.viewFmt(t, layer, a.level, t.F.srgbPair) : WGL.view(t, '2d', layer, 1, 'all', a.level, 1), fmt: lin ? t.F.srgbPair : t.F.wf, w: Math.max(1, t.w >> a.level), h: Math.max(1, t.h >> a.level), key: a.tex + '/' + a.level + '/' + layer + (lin ? 'L' : ''), tex: t, stencil: !!t.F.stencil };
      };
      for (var i = 0; i < 8; i++) {
        var b = f.bufs[i]; if (b === undefined) { cols.push(null); continue; }
        cols.push(b >= 0x8CE0 && b <= 0x8CE7 ? att(f.color[b - 0x8CE0]) : null);
      }
      while (cols.length && !cols[cols.length - 1]) cols.pop();
      dep = att(f.depth);
      return { cols: cols, dep: dep };
    },
    // GL draws into the overlap of attachments of different sizes; WebGPU wants them all the same size. a color
    // attachment bigger than the overlap is swapped for a temporary texture of the overlap's size, copied in
    // before the pass and back after it (depth can't be copied in parts, so a bigger depth gets a fresh one)
    endPass() {
      if (!WGL.pass) return;
      WGL.pass.end(); WGL.pass = null; WGL.passKey = null;
      if (WGL.passBack) { var e = WGL.encoder(); for (var b of WGL.passBack) e.copyTextureToTexture({ texture: b.tmp }, { texture: b.dst, mipLevel: b.level, origin: [0, 0, b.layer] }, [b.w, b.h, 1]); WGL.passBack = null; }
    },
    tmpTex(fmt, w, h, depth) {
      var k = fmt + ':' + w + 'x' + h + (depth ? 'd' : ''), c = WGL.tmpCache || (WGL.tmpCache = {});
      if (!c[k]) c[k] = WGL.dev.createTexture({ size: [w, h], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
      return c[k];
    },
    beginPass(fbId, clears) {
      var T = WGL.fbTargets(fbId);
      var key = fbId + '|' + T.cols.map(c => c ? c.key : '-').join(',') + '|' + (T.dep ? T.dep.key : '-');
      if (WGL.pass && WGL.passKey == key && !clears) return T;
      WGL.endPass();
      if (!T.cols.length && !T.dep) return null;
      clears = clears || {};
      var W = 1 << 30, H = 1 << 30;
      for (var c of T.cols) if (c) { W = Math.min(W, c.w); H = Math.min(H, c.h); }
      if (T.dep) { W = Math.min(W, T.dep.w); H = Math.min(H, T.dep.h); }
      var enc = WGL.encoder(), back = [];
      var colorView = (c, i) => {
        if (c.w == W && c.h == H) return c.view;
        var tmp = WGL.tmpTex(c.fmt, W, H), src = c.tex ? c.tex.gpu : WGL.fb0Tex, a = c.att || { level: 0, layer: 0 };
        if (!(clears.c && clears.c[i])) enc.copyTextureToTexture({ texture: src, mipLevel: a.level, origin: [0, 0, Math.max(0, a.layer)] }, { texture: tmp }, [W, H, 1]);
        back.push({ tmp: tmp, dst: src, level: a.level, layer: Math.max(0, a.layer), w: W, h: H });
        return tmp.createView();
      };
      var desc = { colorAttachments: T.cols.map((c, i) => c ? { view: colorView(c, i), loadOp: clears.c && clears.c[i] ? 'clear' : 'load', clearValue: clears.c && clears.c[i], storeOp: 'store' } : null) };
      if (T.dep) {
        var dfmt = T.dep.fmt, hasS = dfmt.includes('stencil'), hasD = dfmt.startsWith('depth'), fresh = T.dep.w != W || T.dep.h != H;
        desc.depthStencilAttachment = { view: fresh ? WGL.tmpTex(dfmt, W, H, true).createView() : T.dep.view };
        if (hasD) { desc.depthStencilAttachment.depthLoadOp = clears.d !== undefined || fresh ? 'clear' : 'load'; desc.depthStencilAttachment.depthClearValue = clears.d !== undefined ? clears.d : 1; desc.depthStencilAttachment.depthStoreOp = 'store'; }
        if (hasS) { desc.depthStencilAttachment.stencilLoadOp = clears.s !== undefined || fresh ? 'clear' : 'load'; desc.depthStencilAttachment.stencilClearValue = clears.s || 0; desc.depthStencilAttachment.stencilStoreOp = 'store'; }
      }
      for (var c of T.cols) if (c && c.tex) { c.tex.usedE = WGL.epoch; if (WGL.dumpAt) WGL.rtSeen.set(c.tex.id, c.tex); }
      WGL.pass = enc.beginRenderPass(desc); WGL.passKey = key; WGL.passT = T; WGL.passFb = fbId; WGL.passBack = back.length ? back : null;
      WGL.passW = W; WGL.passH = H;
      WGL.passState = {};
      return T;
    },
    clear(mask, colors, depth, stencil) {
      // GL clears the attachments of the draw framebuffer (scissor and masks ignored for now)
      var fb = WGL.st.drawFbo, T = WGL.fbTargets(fb), c = {};
      if (colors) { c.c = []; for (var i = 0; i < T.cols.length; i++) c.c.push(colors[i] === undefined ? (colors.all ? colors.all : undefined) : colors[i]); }
      if (depth !== undefined) c.d = depth; if (stencil !== undefined) c.s = stencil;
      WGL.endPass();
      WGL.beginPass(fb, c);
    },

    // ---------- draws
    blendF(f) { return { 0: 'zero', 1: 'one', 0x0300: 'src', 0x0301: 'one-minus-src', 0x0302: 'src-alpha', 0x0303: 'one-minus-src-alpha', 0x0304: 'dst-alpha', 0x0305: 'one-minus-dst-alpha', 0x0306: 'dst', 0x0307: 'one-minus-dst', 0x0308: 'src-alpha-saturated', 0x8001: 'constant', 0x8002: 'one-minus-constant', 0x8003: 'constant', 0x8004: 'one-minus-constant', 0x88F9: 'src1', 0x88FA: 'one-minus-src1', 0x8589: 'src1-alpha', 0x88FB: 'one-minus-src1-alpha' }[f] || 'one'; },
    blendE(e) { return { 0x8006: 'add', 0x800A: 'subtract', 0x800B: 'reverse-subtract', 0x8007: 'min', 0x8008: 'max' }[e] || 'add'; },
    cmpF(f) { return ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'][f - 0x0200] || 'always'; },
    stOp(o) { return { 0: 'zero', 0x1E00: 'keep', 0x1E01: 'replace', 0x1E02: 'increment-clamp', 0x1E03: 'decrement-clamp', 0x150A: 'invert', 0x8507: 'increment-wrap', 0x8508: 'decrement-wrap' }[o] || 'keep'; },
    vfmt(a) {
      var n = a.size, t = a.type, nm = a.norm, I = a.int;
      var base = { 0x1400: 'int8', 0x1401: 'uint8', 0x1402: 'int16', 0x1403: 'uint16', 0x1404: 'int32', 0x1405: 'uint32', 0x1406: 'float32', 0x140B: 'float16', 0x8368: 'packed', 0x8D9F: 'packed' }[t] || 'float32';
      if (base == 'packed') return 'unorm10-10-10-2';
      var bytes = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float16: 2 }[base];
      var pre;
      if (base == 'float32') pre = 'float32'; else if (base == 'float16') pre = 'float16';
      else if (I) pre = base.replace('int', 'int').replace('uint', 'uint'); else pre = (base.startsWith('u') ? 'u' : 's') + (nm ? 'norm' : 'scaled') + base.replace(/^u?int/, '');
      if (!I && !nm && base != 'float32' && base != 'float16') { pre = base.replace(/^(u?)int(\d+)/, (m, u, b) => (u ? 'uint' : 'sint') + b); a.scaled = true; }
      if (I) pre = base.replace(/^(u?)int(\d+)/, (m, u, b) => (u ? 'uint' : 'sint') + b);
      if (bytes < 4 && n == 3) n = 4; if (bytes == 1 && n == 1) n = 2; if (bytes == 1 && n == 2 && false) n = 2;
      if (bytes == 2 && n == 1 && base != 'float16') n = 2;
      return pre + (n > 1 ? 'x' + n : '');
    },
    stat(k) { var S = WGL.stats || (WGL.stats = {}); S[k] = (S[k] || 0) + 1; },
    draw(mode, count, inst, first, baseVertex, baseInst, indexType, indexOff) {
      var st = WGL.st, S = WGL.progStages(); if (!S.v || !S.v.mod) { WGL.stat('draw:noprog'); return; }
      if (count <= 0 || inst <= 0) { WGL.stat('draw:empty'); return; }
      var topo = { 0: 'point-list', 1: 'line-list', 3: 'line-strip', 4: 'triangle-list', 5: 'triangle-strip' }[mode];
      if (!topo) { WGL.miss('draw mode ' + mode); return; }
      var T = WGL.fbTargets(st.drawFbo); if (!T.cols.length && !T.dep) { WGL.stat('draw:nofb'); return; }
      var vao = WGL.vao[st.vao] || WGL.vao[0];
      // vertex inputs: one buffer slot per attribute (simple; offsets go to setVertexBuffer)
      var vbufs = [], vsets = [], cons = [];
      for (var inp of S.v.inputs) {
        var a = vao.attr[inp.loc], fmtS, stride, step;
        var wantInt = inp.ty.includes('i32') || inp.ty.includes('u32');
        if (a && a.on && a.buf && WGL.buf[a.buf] && WGL.buf[a.buf].gpu) {
          var aa = Object.assign({}, a); if (wantInt && !aa.int) aa.int = true;
          fmtS = WGL.vfmt(aa);
          if (wantInt && !/^(u|s)int/.test(fmtS)) fmtS = 'uint32x4';
          if (!wantInt && /^(u|s)int/.test(fmtS)) fmtS = fmtS.replace(/^uint/, 'unorm').replace(/^sint/, 'snorm');
          var stride0 = a.stride || (WGL.vbytes(fmtS));
          vbufs.push({ arrayStride: stride0, stepMode: a.div ? 'instance' : 'vertex', attributes: [{ shaderLocation: inp.loc, offset: 0, format: fmtS }] });
          var bb = WGL.buf[a.buf]; vsets.push([bb.gpu, a.off]); WGL.bufUse(bb, a.off, bb.size + 65536);
        } else {
          var v = st.attr0[inp.loc] || [0, 0, 0, 1], o = WGL.arenaAlloc(16);
          if (wantInt) new Int32Array(WGL.arenaCpu.buffer, o, 4).set(v.map(x => x | 0)); else new Float32Array(WGL.arenaCpu.buffer, o, 4).set(v);
          vbufs.push({ arrayStride: 0, stepMode: 'instance', attributes: [{ shaderLocation: inp.loc, offset: 0, format: wantInt ? (inp.ty.includes('i32') ? 'sint32x4' : 'uint32x4') : 'float32x4' }] });
          vsets.push([WGL.arena, o]);
        }
      }
      if (vbufs.length > 8) { WGL.miss('more than 8 vertex inputs'); return; }
      // render state
      var cfmts = T.cols.map(c => c ? c.fmt : null), dfmt = T.dep ? T.dep.fmt : null;
      var targets = cfmts.map((f, i) => {
        if (!f) return null; var b = st.blend[i] || st.blend[0], m = st.cmask[i] === undefined ? 15 : st.cmask[i];
        var t = { format: f, writeMask: m };
        var blendable = !/int$|32float$/.test(f) || (f.includes('32float') && WGL.feats.has('float32-blendable'));
        if (b.on && blendable) t.blend = { color: { srcFactor: WGL.blendF(b.sc), dstFactor: WGL.blendF(b.dc), operation: WGL.blendE(b.ec) }, alpha: { srcFactor: WGL.blendF(b.sa), dstFactor: WGL.blendF(b.da), operation: WGL.blendE(b.ea) } };
        if (t.blend) for (var k of ['color', 'alpha']) if (t.blend[k].operation == 'min' || t.blend[k].operation == 'max') { t.blend[k].srcFactor = 'one'; t.blend[k].dstFactor = 'one'; }
        return t;
      });
      if (S.f) for (var i = 0; i < targets.length; i++) if (targets[i] && !S.f.outputs.includes(i)) targets[i].writeMask = 0;
      var ds = null;
      if (dfmt) {
        var hasS = dfmt.includes('stencil');
        ds = { format: dfmt, depthWriteEnabled: st.depthTest && st.depthMask, depthCompare: st.depthTest ? WGL.cmpF(st.depthFunc) : 'always' };
        if (st.polyOffset) { ds.depthBias = st.poff[1] | 0; ds.depthBiasSlopeScale = st.poff[0]; }
        if (hasS && st.stencilTest) {
          var sf = (s) => ({ compare: WGL.cmpF(s.func), failOp: WGL.stOp(s.fail), depthFailOp: WGL.stOp(s.zfail), passOp: WGL.stOp(s.zpass) });
          ds.stencilFront = sf(st.stencil[0]); ds.stencilBack = sf(st.stencil[1]); ds.stencilReadMask = st.stencil[0].mask & 0xFF; ds.stencilWriteMask = st.stencil[0].wmask & 0xFF;
        }
      }
      // GL front face with the flipped y: CCW in GL is CW here
      var prim = { topology: topo, frontFace: st.front == 0x0901 ? 'cw' : 'ccw', cullMode: st.cull ? (st.cullFace == 0x0404 ? 'front' : st.cullFace == 0x0405 ? 'back' : 'none') : 'none' };
      if (st.cull && st.cullFace == 0x0408) { WGL.stat('draw:cullall'); return; }
      if ((topo == 'triangle-strip' || topo == 'line-strip') && indexType) prim.stripIndexFormat = indexType == 0x1403 ? 'uint16' : 'uint32';
      // resources -> bind groups (explicit layouts so depth textures can be read as float)
      var res = WGL.resources(S, T);
      if (!res) { WGL.stat('draw:nores'); return; }
      var key = [S.v.id, S.f ? S.f.id : 0, JSON.stringify(vbufs), JSON.stringify(targets), JSON.stringify(ds), JSON.stringify(prim), res.layoutKey].join('#');
      var pl = WGL.pipeCache.get(key);
      if (!pl) {
        try {
          pl = WGL.dev.createRenderPipeline({
            layout: res.layout,
            vertex: { module: S.v.mod, entryPoint: 'main', buffers: vbufs },
            fragment: S.f && S.f.mod ? { module: S.f.mod, entryPoint: 'main', targets: targets.length ? targets : [] } : undefined,
            primitive: prim, depthStencil: ds || undefined, multisample: { count: 1 },
          });
        } catch (e) { WGL.miss('pipeline: ' + e.message); pl = null; }
        WGL.pipeCache.set(key, pl);
      }
      if (!pl) { WGL.stat('draw:nopipe'); return; }
      WGL.flushArena();
      if (!WGL.beginPass(st.drawFbo)) return; var pass = WGL.pass;
      pass.setPipeline(pl);
      for (var i = 0; i < res.groups.length; i++) if (res.groups[i]) pass.setBindGroup(i, res.groups[i]);
      for (var i = 0; i < vsets.length; i++) pass.setVertexBuffer(i, vsets[i][0], vsets[i][1]);
      // viewport / scissor (GL rows from the bottom = rows from the top here, see the note at the top)
      var vp = st.vp, W = WGL.passW, H = WGL.passH;
      var vx = Math.max(0, vp[0]), vy = Math.max(0, vp[1]), vw = Math.min(vp[2], W - vx), vh = Math.min(vp[3], H - vy);
      if (vw <= 0 || vh <= 0) { WGL.stat('draw:novp'); return; }
      pass.setViewport(vx, vy, vw, vh, Math.min(st.depthRange[0], st.depthRange[1]), Math.max(st.depthRange[0], st.depthRange[1]));
      if (st.scissor) { var sx = Math.max(0, st.sc[0]), sy = Math.max(0, st.sc[1]), sw = Math.max(0, Math.min(st.sc[0] + st.sc[2], W) - sx), sh = Math.max(0, Math.min(st.sc[1] + st.sc[3], H) - sy); if (!sw || !sh) { WGL.stat('draw:noscissor'); return; } pass.setScissorRect(sx, sy, sw, sh); }
      else pass.setScissorRect(0, 0, W, H);
      pass.setBlendConstant(st.blendColor);
      if (ds && ds.stencilFront) pass.setStencilReference(st.stencil[0].ref & 0xFF);
      if (indexType) {
        var eb = WGL.buf[vao.elem]; if (!eb || !eb.gpu) { WGL.stat('draw:noindex'); return; }
        var isz = indexType == 0x1403 ? 2 : indexType == 0x1405 ? 4 : 1;
        if (isz == 1) { WGL.miss('8-bit indices'); return; }
        pass.setIndexBuffer(eb.gpu, isz == 2 ? 'uint16' : 'uint32', 0);
        WGL.bufUse(eb, 0, eb.size);
        pass.drawIndexed(count, inst, indexOff / isz, baseVertex, baseInst);
      } else pass.draw(count, inst, first, baseInst);
      WGL.stat(st.drawFbo ? 'draw:ok' : 'draw:ok:fb0');
      if (WGL.dumpAt && WGL.frames + 1 == WGL.dumpAt && WGL.cfg.get('wglsrc') && !WGL['srcdone' + (S.f ? S.f.id : 0)]) { WGL['srcdone' + (S.f ? S.f.id : 0)] = 1; console.log('wgl src fs ' + (S.f ? S.f.id : 0) + ' inst ' + inst + ' base ' + baseInst + ':\n' + (S.f ? S.f.src : '') + '\n--- vs ' + S.v.id + ':\n' + S.v.src); }
      if (WGL.dumpAt && WGL.frames + 1 == WGL.dumpAt) console.log('wgl draw fb ' + st.drawFbo + ' vs ' + S.v.id + ' fs ' + (S.f ? S.f.id : 0) + ' count ' + count + ' tex ' + (res.texlog || []).join(' '));
    },
    vbytes(f) { var m = /(\d+)(?:x(\d))?$/.exec(f.replace('unorm10-10-10-2', '32')); return m ? (m[1] / 8) * (m[2] || 1) : 4; },
    samplerFor(unit, t, cmp) {
      var s = WGL.st.samplers[unit] ? WGL.smp[WGL.st.samplers[unit]] : null, P = s ? s.p : t.params;
      var filt = (f) => (f == 0x2600 || f == 0x2700 || f == 0x2702) ? 'nearest' : 'linear';
      var mip = (f) => (f == 0x2700 || f == 0x2701) ? 'nearest' : (f == 0x2702 || f == 0x2703) ? 'linear' : null;
      var wrap = (w) => ({ 0x2901: 'repeat', 0x8370: 'mirror-repeat', 0x812F: 'clamp-to-edge', 0x812D: 'clamp-to-edge', 0x8743: 'clamp-to-edge' }[w] || 'repeat');
      var filterable = t.F.filter !== false;
      var d = { magFilter: filterable ? filt(P.magf) : 'nearest', minFilter: filterable ? filt(P.minf) : 'nearest', mipmapFilter: filterable && mip(P.minf) ? mip(P.minf) : 'nearest',
        addressModeU: wrap(P.ws), addressModeV: wrap(P.wt), addressModeW: wrap(P.wr), lodMinClamp: P.minlod || 0, lodMaxClamp: mip(P.minf) ? Math.max(P.minlod || 0, P.maxlod === undefined ? 32 : P.maxlod) : 0 };
      if (cmp) d.compare = WGL.cmpF(P.cmpf || 0x0203);
      if (P.aniso > 1 && d.magFilter == 'linear' && d.minFilter == 'linear' && d.mipmapFilter == 'linear') d.maxAnisotropy = Math.min(16, P.aniso | 0);
      var k = JSON.stringify(d), o = WGL.smpCache.get(k); if (!o) { o = WGL.dev.createSampler(d); WGL.smpCache.set(k, o); } return o;
    },
    texForBinding(e, isCmp) {
      // texture binding n in the shader = texture unit n - (stage base)... the renderer binds unit = binding
      var unit = e.b, u = WGL.st.units[unit] || {};
      var tgt = { '2d': [0x0DE1, 0x8C1A], '2d-array': [0x8C1A, 0x0DE1], 'cube': [0x8513], 'cube-array': [0x9009], '3d': [0x806F], '1d': [0x0DE0] }[e.dim] || [0x0DE1];
      for (var t of tgt) { var id = u[t]; if (id && WGL.tex[id] && WGL.tex[id].gpu) return WGL.tex[id]; }
      for (var k in u) { var id = u[k]; if (id && WGL.tex[id] && WGL.tex[id].gpu) return WGL.tex[id]; }
      return null;
    },
    dummyTex(e) {
      var k = e.dim + e.st + (e.depth ? 'd' : '');
      if (!WGL.dummy[k]) {
        var fmt = e.depth ? 'depth32float' : e.st == 'sint' ? 'rgba8sint' : e.st == 'uint' ? 'rgba8uint' : 'rgba8unorm';
        var layers = e.dim == 'cube' || e.dim == 'cube-array' ? 6 : 1;
        var t = WGL.dev.createTexture({ size: [1, 1, layers], format: fmt, dimension: e.dim == '3d' ? '3d' : '2d', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (e.depth ? GPUTextureUsage.RENDER_ATTACHMENT : 0) });
        WGL.dummy[k] = t.createView({ dimension: e.dim });
      }
      return WGL.dummy[k];
    },
    resources(S, T) {
      var texlog = null, st = WGL.st, ents = [[], [], [], []], lay = [[], [], [], []], vis = { v: GPUShaderStage.VERTEX, f: GPUShaderStage.FRAGMENT, c: GPUShaderStage.COMPUTE };
      var seen = {};
      var rtTex = new Set(); if (T) { for (var c of T.cols) if (c && c.tex) rtTex.add(c.tex); if (T.dep && T.dep.tex) rtTex.add(T.dep.tex); }
      for (var sk of ['v', 'f', 'c']) {
        var s = S[sk]; if (!s) continue; var P = S[sk + 'p'] || WGL.prog[st.prog];
        for (var e of s.binds) {
          var id = e.g + ':' + e.b; if (seen[id]) { seen[id].l.visibility |= vis[sk]; continue; }
          var L = { binding: e.b, visibility: vis[sk] }, E = { binding: e.b };
          if (e.kind == 'ubo') {
            L.buffer = { type: 'uniform' };
            var u = (s.uniforms || []).find(x => x.binding == e.b);
            if (u) {   // loose uniform: from the program's values
              var o = WGL.arenaAlloc(256), vals = (P && P.uv && P.uv[u.name]) || null;
              var f = new Float32Array(WGL.arenaCpu.buffer, o, 64); f.fill(0); if (vals) new Uint8Array(WGL.arenaCpu.buffer, o, vals.byteLength).set(new Uint8Array(vals.buffer, vals.byteOffset, vals.byteLength));
              E.resource = { buffer: WGL.arena, offset: o, size: 256 };
            } else if (e.b == 99) {   // clip/flip control for the vertex epilogue
              var o = WGL.arenaAlloc(256); new Float32Array(WGL.arenaCpu.buffer, o, 4).set([st.clipZero ? 0 : 1, 0, 0, 0]); E.resource = { buffer: WGL.arena, offset: o, size: 256 };
            } else {
              var bb = st.ubo[e.b], gb = bb && WGL.buf[bb.buf];
              if (!gb || !gb.gpu) { gb = WGL.zeroBuf(); E.resource = { buffer: gb.gpu, offset: 0, size: 65536 }; }
              else { E.resource = { buffer: gb.gpu, offset: bb.off, size: 65536 }; WGL.bufUse(gb, bb.off, bb.off + 65536); }
            }
          } else if (e.kind == 'ssbo') {
            L.buffer = { type: e.ro ? 'read-only-storage' : 'storage' };
            var bb = st.ssbo[e.b], gb = bb && WGL.buf[bb.buf];
            if (!gb || !gb.gpu) { gb = WGL.zeroBuf(); E.resource = { buffer: gb.gpu, offset: 0, size: 65536 }; }
            else { var sz = bb.size > 0 ? Math.min(bb.size, gb.size + 65536 - bb.off) : gb.size + 65536 - bb.off; sz = Math.max(4, sz & ~3); E.resource = { buffer: gb.gpu, offset: bb.off, size: sz }; WGL.bufUse(gb, bb.off, bb.off + sz); }
            if (!e.ro && sk == 'v') { L.buffer.type = 'read-only-storage'; }
          } else if (e.kind == 'tex') {
            var t = WGL.texForBinding(e), why = t ? '' : 'unbound';
            if (t && rtTex.has(t)) { t = null; why = 'feedback'; }   // feedback loop: WebGPU refuses it
            var stype = e.st;
            if (t) {
              var F = t.F, depthTex = F.wf.startsWith('depth');
              if (depthTex && !e.depth) stype = 'unfilterable-float';
              else if (!depthTex && e.depth) { t = null; why = 'not depth'; }
              else if (stype == 'float' && F.filter === false) stype = 'unfilterable-float';
              if (t && F.int && stype == 'float') { t = null; why = 'int as float'; }
            }
            if (t) {
              var base = 0, cnt = e.dim == 'cube' ? 6 : e.dim == '2d' || e.dim == '3d' ? 1 : t.layers;
              if (e.dim == 'cube' && t.layers < 6) { t = null; why = 'cube layers'; }
            }
            if (!t) { var u = WGL.st.units[e.b] || {}; WGL.stat('tex:' + why + ':' + e.dim + ':unit' + e.b + ':' + JSON.stringify(u)); }
            if (t && t.orig && t.gpu !== t.orig.gpu) { t.gpu = t.orig.gpu; t.views = {}; }
            if (t && t.orig) base += t.minLayer || 0;
            if (t) {
              var pr = t.params, lv0 = Math.min(pr.base || 0, t.levels - 1) + (t.orig ? t.minLevel || 0 : 0), nl = Math.max(1, Math.min(t.levels - lv0, (pr.max === undefined ? 1000 : pr.max) - lv0 + 1));
              E.resource = WGL.view(t, e.dim, base, cnt, F.wf.includes('stencil') ? 'depth-only' : 'all', lv0, nl, pr.swz);
              t.usedE = WGL.epoch; t.lastBindUnit = e.b; if (WGL.dumpAt) { WGL.rtSeen.set(t.id, t); (texlog || (texlog = [])).push(e.b + '=' + t.id + ':' + t.F.wf + ':' + (pr.swz || '')); }
            } else { E.resource = WGL.dummyTex(e); if (e.depth) stype = 'depth'; }
            L.texture = { sampleType: stype, viewDimension: e.dim, multisampled: false };
            e.lastType = stype;
          } else if (e.kind == 'smp' || e.kind == 'scmp') {
            var te = s.binds.find(x => x.kind == 'tex' && x.b == e.b - 256);
            var t = te ? WGL.texForBinding(te) : null;
            var nonfilt = !t || (te.lastType == 'unfilterable-float' || te.lastType == 'sint' || te.lastType == 'uint');
            if (e.kind == 'scmp') { L.sampler = { type: 'comparison' }; E.resource = t ? WGL.samplerFor(e.b - 256, t, true) : WGL.dev.createSampler({ compare: 'less' }); }
            else if (nonfilt) { L.sampler = { type: 'non-filtering' }; E.resource = WGL.samplerFor(e.b - 256, t || { F: { filter: false }, params: {} }, false); }
            else { L.sampler = { type: 'filtering' }; E.resource = WGL.samplerFor(e.b - 256, t, false); }
          } else if (e.kind == 'img') { WGL.miss('image binding'); return null; }
          seen[id] = { l: L };
          lay[e.g].push(L); ents[e.g].push(E);
        }
      }
      var layoutKey = JSON.stringify(lay);
      var bgls = [], key = layoutKey, cached = WGL.layoutCache.get(key);
      if (!cached) {
        for (var g = 0; g < 4; g++) bgls.push(WGL.dev.createBindGroupLayout({ entries: lay[g] }));
        cached = { bgls: bgls, layout: WGL.dev.createPipelineLayout({ bindGroupLayouts: bgls }) };
        WGL.layoutCache.set(key, cached);
      }
      var groups = [];
      for (var g = 0; g < 4; g++) {
        try { groups.push(WGL.dev.createBindGroup({ layout: cached.bgls[g], entries: ents[g] })); } catch (err) { WGL.miss('bind group: ' + err.message); return null; }
      }
      return { layout: cached.layout, groups: groups, layoutKey: layoutKey, texlog: texlog };
    },
    zeroBuf() { if (!WGL.zb) { WGL.zb = { gpu: WGL.dev.createBuffer({ size: 65536 * 2, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE }), size: 65536 }; } return WGL.zb; },

    // ---------- present: the window framebuffer, flipped, onto an OffscreenCanvas; the bitmap goes to the page
    present() {
      WGL.fb0();
      var w = WGL.win.w, h = WGL.win.h;
      if (!WGL.oc || WGL.oc.width != w || WGL.oc.height != h) {
        WGL.oc = new OffscreenCanvas(w, h); WGL.octx = WGL.oc.getContext('webgpu');
        WGL.cfmt = navigator.gpu.getPreferredCanvasFormat();
        WGL.octx.configure({ device: WGL.dev, format: WGL.cfmt, alphaMode: 'opaque' });
        var m = WGL.dev.createShaderModule({ code: 'const DBG=' + (Module.swrDebugPresent ? 1 : 0) + ';struct O{@builtin(position) p:vec4f,@location(0) uv:vec2f};@vertex fn vs(@builtin(vertex_index) i:u32)->O{var o:O;let x=f32(i&1u)*4.0-1.0;let y=f32(i>>1u)*4.0-1.0;o.p=vec4f(x,y,0,1);o.uv=vec2f((x+1.0)*0.5,(y+1.0)*0.5);return o;}@group(0)@binding(0) var t:texture_2d<f32>;@group(0)@binding(1) var s:sampler;@fragment fn fs(i:O)->@location(0) vec4f{let c=textureSample(t,s,i.uv);return vec4f(c.rgb+(1.0-c.a)*vec3f(1.0,0.0,1.0)*f32(DBG),1.0);}' });
        WGL.presentPipe = WGL.dev.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: WGL.cfmt }] }, primitive: { topology: 'triangle-list' } });
        WGL.presentSmp = WGL.dev.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      }
      WGL.endPass();
      var enc = WGL.encoder();
      var p = enc.beginRenderPass({ colorAttachments: [{ view: WGL.octx.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] });
      p.setPipeline(WGL.presentPipe);
      p.setBindGroup(0, WGL.dev.createBindGroup({ layout: WGL.presentPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: WGL.fb0View }, { binding: 1, resource: WGL.presentSmp }] }));
      p.draw(3); p.end();
      WGL.submit();
      if (WGL.dumpAt && WGL.frames + 1 == WGL.dumpAt) WGL.dump();
      WGL.rtSeen = new Map();
      var bmp = WGL.oc.transferToImageBitmap();
      WGL.frames = (WGL.frames || 0) + 1;
      if (WGL.frames % 300 == 1) { console.log('wgl stats ' + JSON.stringify(WGL.stats || {})); WGL.stats = {}; }
      // frames in flight: drop this one if the page hasn't drawn the last two
      if ((WGL.inflight || 0) > 2) { bmp.close(); return; }
      postMessage({ cmd: 9, handler: 'swrFrame', args: [bmp] }, [bmp]);
    },
    cap(c, on, i) {
      var st = WGL.st;
      switch (c) {
        case 0x0BE2: if (i < 0) for (var b of st.blend) b.on = on; else if (st.blend[i]) st.blend[i].on = on; break;
        case 0x0B71: st.depthTest = on; break; case 0x0B90: st.stencilTest = on; break; case 0x0B44: st.cull = on; break;
        case 0x0C11: if (i <= 0) st.scissor = on; break; case 0x8F9D: case 0x8D69: st.primRestart = on; break; case 0x8037: st.polyOffset = on; break;
        case 0x8DB9: if (st.fbSrgb != on && WGL.pass) WGL.endPass(); st.fbSrgb = on; break;
      }
    },
    texParam(P, p, v) {
      switch (p) {
        case 0x2801: P.minf = v; break; case 0x2800: P.magf = v; break; case 0x2802: P.ws = v; break; case 0x2803: P.wt = v; break; case 0x8072: P.wr = v; break;
        case 0x813C: P.base = v; break; case 0x813D: P.max = v; break; case 0x813A: P.minlod = v; break; case 0x813B: P.maxlod = v; break;
        case 0x884C: P.cmp = v; break; case 0x884D: P.cmpf = v; break; case 0x84FE: P.aniso = v; break;
      }
    },
    texUploadT(t, target, level, x, y, z, w, h, d, data) {
      if (!t.gpu || !data) return;
      if (t.usedE == WGL.epoch && WGL.enc) WGL.submit();
      var F = t.F, layer = z;
      if (target >= 0x8515 && target <= 0x851A) layer = target - 0x8515;
      if (level >= t.levels) return;
      var mw = Math.max(1, t.w >> level), mh = Math.max(1, t.h >> level);
      var bytesPerRow, rows, cw, ch;
      if (F.bc) {
        var cols = Math.ceil(w / 4); rows = Math.ceil(h / 4); bytesPerRow = cols * F.bpp;
        cw = Math.min(cols * 4, ((mw + 3) & ~3) - x); ch = Math.min(rows * 4, ((mh + 3) & ~3) - y);
      } else { bytesPerRow = w * F.bpp; rows = h; cw = Math.min(w, mw - x); ch = Math.min(h, mh - y); }
      if (cw <= 0 || ch <= 0) return;
      var need = bytesPerRow * rows * d; if (data.length < need) { var dd = new Uint8Array(need); dd.set(data); data = dd; }
      try { WGL.q.writeTexture({ texture: t.gpu, mipLevel: level, origin: [x, y, layer] }, data, { bytesPerRow: bytesPerRow, rowsPerImage: rows }, [cw, ch, d]); }
      catch (e) { WGL.miss('writeTexture: ' + e.message); }
    },
    fbAttach(target, att, tex, level, layer) {
      var id = (target == 0x8CA8) ? WGL.st.readFbo : WGL.st.drawFbo, f = WGL.fbObj(id);
      var a = tex ? { tex: tex, level: level, layer: layer } : null;
      if (att >= 0x8CE0 && att <= 0x8CE7) f.color[att - 0x8CE0] = a;
      else if (att == 0x8D00 || att == 0x821A || att == 0x8D20) f.depth = a;
      if (WGL.passFb == id) WGL.endPass();
    },
    setU(prog, loc, vals) {
      var o = WGL.prog[prog]; if (!o || loc < 0 || !o.locs || loc >= o.locs.length) return;
      o.uv[o.locs[loc]] = vals;
    },
    // blit: same size copies; scaled color blits are drawn with a small pipeline
    blit(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filt) {
      WGL.stat('blit:' + WGL.st.readFbo + '>' + (WGL.st.drawFbo ? 'fb' : 'fb0') + ':' + mask);
      var S = WGL.fbTargets(WGL.st.readFbo), D = WGL.fbTargets(WGL.st.drawFbo);
      var rf = WGL.fbObj(WGL.st.readFbo), ri = rf.read >= 0x8CE0 && rf.read <= 0x8CE7 ? rf.read - 0x8CE0 : 0;
      var srcFb = WGL.fbObj(WGL.st.readFbo), sc = srcFb.def ? S.cols[0] : null;
      if (!srcFb.def) { var a = srcFb.color[ri]; if (a && WGL.tex[a.tex]) { var t = WGL.tex[a.tex]; sc = { view: WGL.view(t, '2d', Math.max(0, a.layer), 1, 'all', a.level, 1), tex: t, layer: Math.max(0, a.layer), level: a.level, w: Math.max(1, t.w >> a.level), h: Math.max(1, t.h >> a.level), fmt: t.F.wf }; } }
      WGL.endPass();
      var enc = WGL.encoder();
      var gpuOf = (c, fb) => c.tex ? c.tex.gpu : (fb.def ? WGL.fb0Tex : null);
      if (mask & 0x4000) {
        var dc = D.cols[0]; if (!sc || !dc) return;
        var flipX = (sx1 - sx0) * (dx1 - dx0) < 0, flipY = (sy1 - sy0) * (dy1 - dy0) < 0;
        var sw = Math.abs(sx1 - sx0), sh = Math.abs(sy1 - sy0), dw = Math.abs(dx1 - dx0), dh = Math.abs(dy1 - dy0);
        var sxm = Math.min(sx0, sx1), sym = Math.min(sy0, sy1), dxm = Math.min(dx0, dx1), dym = Math.min(dy0, dy1);
        if (sw == dw && sh == dh && !flipX && !flipY && sc.fmt == dc.fmt && sxm >= 0 && sym >= 0 && sxm + sw <= sc.w && sym + sh <= sc.h && dxm + dw <= dc.w && dym + dh <= dc.h) {
          var dfb = WGL.fbObj(WGL.st.drawFbo), da = dfb.def ? null : dfb.color[(dfb.bufs[0] || 0x8CE0) - 0x8CE0];
          enc.copyTextureToTexture({ texture: gpuOf(sc, srcFb), mipLevel: sc.level || 0, origin: [sxm, sym, sc.layer || 0] },
            { texture: dc.tex ? dc.tex.gpu : WGL.fb0Tex, mipLevel: da ? da.level : 0, origin: [dxm, dym, da ? Math.max(0, da.layer) : 0] }, [sw, sh, 1]);
        } else WGL.blitDraw(sc, dc, [sx0, sy0, sx1, sy1], [dx0, dy0, dx1, dy1], filt == 0x2601);
        if (sc.tex) sc.tex.usedE = WGL.epoch; if (dc.tex) dc.tex.usedE = WGL.epoch;
      }
      if (mask & 0x100) {
        var sd = S.dep, dd = D.dep;
        if (sd && dd && sd.fmt == dd.fmt && sd.w == dd.w && sd.h == dd.h && Math.abs(sx1 - sx0) == sd.w && Math.abs(dx1 - dx0) == dd.w && sd.tex && dd.tex)
          enc.copyTextureToTexture({ texture: sd.tex.gpu }, { texture: dd.tex.gpu }, [sd.w, sd.h, 1]);
      }
    },
    blitDraw(sc, dc, s, d, linear) {
      var fmt = dc.fmt, k = 'blit:' + fmt;
      if (!WGL[k]) {
        var m = WGL.dev.createShaderModule({ code: '@group(0)@binding(0) var t:texture_2d<f32>;@group(0)@binding(1) var sm:sampler;@group(0)@binding(2) var<uniform> r:vec4f;struct O{@builtin(position) p:vec4f,@location(0) uv:vec2f};@vertex fn vs(@builtin(vertex_index) i:u32)->O{var o:O;let x=f32(i&1u);let y=f32(i>>1u);o.p=vec4f(x*2.0-1.0,1.0-y*2.0,0,1);o.uv=r.xy+vec2f(x,y)*r.zw;return o;}@fragment fn fs(i:O)->@location(0) vec4f{return textureSampleLevel(t,sm,i.uv,0.0);}' });
        WGL[k] = WGL.dev.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: fmt }] }, primitive: { topology: 'triangle-strip' } });
      }
      var o = WGL.arenaAlloc(256); new Float32Array(WGL.arenaCpu.buffer, o, 4).set([s[0] / sc.w, s[1] / sc.h, (s[2] - s[0]) / sc.w, (s[3] - s[1]) / sc.h]);
      WGL.flushArena();
      var smp = WGL.dev.createSampler({ magFilter: linear ? 'linear' : 'nearest', minFilter: linear ? 'linear' : 'nearest' });
      var p = WGL.encoder().beginRenderPass({ colorAttachments: [{ view: dc.view, loadOp: 'load', storeOp: 'store' }] });
      p.setPipeline(WGL[k]);
      try { p.setBindGroup(0, WGL.dev.createBindGroup({ layout: WGL[k].getBindGroupLayout(0), entries: [{ binding: 0, resource: sc.view }, { binding: 1, resource: smp }, { binding: 2, resource: { buffer: WGL.arena, offset: o, size: 16 } }] })); } catch (e) { p.end(); WGL.miss('blit: ' + e.message); return; }
      // destination rows in GL order: row 0 of the rect is its bottom
      var x0 = Math.min(d[0], d[2]), y0 = Math.min(d[1], d[3]), w = Math.abs(d[2] - d[0]), h = Math.abs(d[3] - d[1]);
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); w = Math.min(w, dc.w - x0); h = Math.min(h, dc.h - y0);
      if (w > 0 && h > 0) { p.setViewport(x0, y0, w, h, 0, 1); p.draw(4); }
      p.end();
    },
    // texel decoders for readbacks: format -> (bytes, offset) -> [r,g,b,a] floats
    half(h) { var s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 31, m = h & 1023; return e == 0 ? s * m * Math.pow(2, -24) : e == 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * Math.pow(2, e - 15); },
    toHalf(v) { var f = new Float32Array([v]), x = new Uint32Array(f.buffer)[0]; var s = (x >> 16) & 0x8000, e = ((x >> 23) & 255) - 127 + 15, m = x & 0x7FFFFF; if (e <= 0) return s; if (e >= 31) return s | 0x7C00 | (((x >> 23) & 255) == 255 && m ? 0x200 : 0); return s | (e << 10) | (m >> 13); },
    uf11(v, mb) { var e = v >> mb, m = v & ((1 << mb) - 1); return e == 0 ? m / (1 << mb) * Math.pow(2, -14) : e == 31 ? Infinity : (1 + m / (1 << mb)) * Math.pow(2, e - 15); },
    decoder(fmt) {
      var dv;
      switch (fmt) {
        case 'rgba8unorm': case 'rgba8unorm-srgb': return { bpp: 4, f: (b, o) => [b[o] / 255, b[o + 1] / 255, b[o + 2] / 255, b[o + 3] / 255] };
        case 'bgra8unorm': return { bpp: 4, f: (b, o) => [b[o + 2] / 255, b[o + 1] / 255, b[o] / 255, b[o + 3] / 255] };
        case 'rgba8snorm': return { bpp: 4, f: (b, o) => [0, 1, 2, 3].map(i => Math.max(-1, ((b[o + i] << 24) >> 24) / 127)) };
        case 'rgba16float': return { bpp: 8, f: (b, o) => [0, 1, 2, 3].map(i => WGL.half(b[o + 2 * i] | (b[o + 2 * i + 1] << 8))) };
        case 'r16float': return { bpp: 2, f: (b, o) => [WGL.half(b[o] | (b[o + 1] << 8)), 0, 0, 1] };
        case 'rg16float': return { bpp: 4, f: (b, o) => [WGL.half(b[o] | (b[o + 1] << 8)), WGL.half(b[o + 2] | (b[o + 3] << 8)), 0, 1] };
        case 'rgba32float': return { bpp: 16, f: (b, o) => { dv = new DataView(b.buffer, b.byteOffset); return [0, 1, 2, 3].map(i => dv.getFloat32(o + 4 * i, true)); } };
        case 'r32float': return { bpp: 4, f: (b, o) => { dv = new DataView(b.buffer, b.byteOffset); return [dv.getFloat32(o, true), 0, 0, 1]; } };
        case 'rg11b10ufloat': return { bpp: 4, f: (b, o) => { var v = (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; return [WGL.uf11(v & 0x7FF, 6), WGL.uf11((v >>> 11) & 0x7FF, 6), WGL.uf11((v >>> 22) & 0x3FF, 5), 1]; } };
        case 'rgb10a2unorm': return { bpp: 4, f: (b, o) => { var v = (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; return [(v & 1023) / 1023, ((v >>> 10) & 1023) / 1023, ((v >>> 20) & 1023) / 1023, (v >>> 30) / 3]; } };
        case 'r8unorm': return { bpp: 1, f: (b, o) => [b[o] / 255, 0, 0, 1] };
        case 'rg8unorm': return { bpp: 2, f: (b, o) => [b[o] / 255, b[o + 1] / 255, 0, 1] };
      }
      return null;
    },
    readPixels(x, y, w, h, fmt, type, p) {
      var T = WGL.fbTargets(WGL.st.readFbo), rf = WGL.fbObj(WGL.st.readFbo), ri = rf.read >= 0x8CE0 && rf.read <= 0x8CE7 ? rf.read - 0x8CE0 : 0, c = rf.def ? T.cols[0] : null;
      if (!rf.def) { var a = rf.color[ri]; var t = a && WGL.tex[a.tex]; if (t && t.gpu) c = { tex: t, fmt: t.F.wf, level: a.level, layer: Math.max(0, a.layer) }; }
      if (WGL.st.packBuf) { WGL.miss('readPixels into a buffer'); return; }
      if (!c || !p || w <= 0 || h <= 0) return;
      var D = WGL.decoder(c.fmt); if (!D) { WGL.miss('readPixels from ' + c.fmt); return; }
      var gpu = c.tex ? c.tex.gpu : WGL.fb0Tex, row = (w * D.bpp + 255) & ~255;
      var rb = WGL.dev.createBuffer({ size: row * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      WGL.endPass();
      try { WGL.encoder().copyTextureToBuffer({ texture: gpu, mipLevel: c.level || 0, origin: [x, y, c.layer || 0] }, { buffer: rb, bytesPerRow: row }, [w, h, 1]); } catch (e) { WGL.miss('readPixels: ' + e.message); return; }
      WGL.submit();
      var comps = { 0x1903: 1, 0x8227: 2, 0x1907: 3, 0x1908: 4, 0x80E1: 4, 0x8D94: 1, 0x8D99: 4 }[fmt] || 4, bgr = fmt == 0x80E1;
      var osz = type == 0x1406 ? 4 : type == 0x140B ? 2 : 1, prow = w * comps * osz; prow = (prow + WGL.st.packAlign - 1) & ~(WGL.st.packAlign - 1);
      WGL.park(rb.mapAsync(GPUMapMode.READ).then(() => {
        var src = new Uint8Array(rb.getMappedRange()), dv = new DataView(HEAPU8.buffer);
        for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
          var v = D.f(src, j * row + i * D.bpp); if (bgr) { var t0 = v[0]; v[0] = v[2]; v[2] = t0; }
          var o = p + j * prow + i * comps * osz;
          for (var k = 0; k < comps; k++) {
            if (osz == 4) dv.setFloat32(o + 4 * k, v[k], true); else if (osz == 2) dv.setUint16(o + 2 * k, WGL.toHalf(v[k]), true);
            else HEAPU8[o + k] = Math.max(0, Math.min(255, Math.round(v[k] * 255)));
          }
        }
        rb.unmap(); rb.destroy();
      }), 'readPixels');
    },
    // debug (?wgldump=N on game.js): every render target of frame N goes to the page as swrDump(name, bitmap)
    dump() {
      var list = Array.from(WGL.rtSeen.values()); list.push({ id: 'fb0', gpu: WGL.fb0Tex, F: { wf: 'rgba8unorm' }, w: WGL.win.w, h: WGL.win.h });
      for (var t of list) {
        console.log('wgl dump: tex ' + t.id + ' ' + t.F.wf + ' ' + t.w + 'x' + t.h + ' layers ' + t.layers + ' levels ' + t.levels + ' swz ' + (t.params && t.params.swz) + ' ifmt 0x' + (t.ifmt || 0).toString(16));
        if ((t.F.wf == 'bc4-r-unorm' || t.F.wf == 'bc1-rgba-unorm' || t.F.wf == 'bc3-rgba-unorm') && t.gpu) { WGL.dumpBC4(t); continue; }
        var D = WGL.decoder(t.F.wf); if (!D || !t.gpu) continue;
        (function (t, D) {
          var w = t.w, h = t.h, row = (w * D.bpp + 255) & ~255, rb = WGL.dev.createBuffer({ size: row * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          var e = WGL.dev.createCommandEncoder(); e.copyTextureToBuffer({ texture: t.gpu }, { buffer: rb, bytesPerRow: row }, [w, h, 1]); WGL.q.submit([e.finish()]);
          rb.mapAsync(GPUMapMode.READ).then(async () => {
            var src = new Uint8Array(rb.getMappedRange()), img = new ImageData(w, h);
            for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) { var v = D.f(src, y * row + x * D.bpp), o = ((h - 1 - y) * w + x) * 4; for (var k = 0; k < 3; k++) img.data[o + k] = Math.max(0, Math.min(255, v[k] * 255)); img.data[o + 3] = 255; }
            rb.unmap(); var bmp = await createImageBitmap(img);
            postMessage({ cmd: 9, handler: 'swrDump', args: ['f' + WGL.dumpAt + '_tex' + t.id + '_' + t.F.wf + '_' + w + 'x' + h + '_' + (t.params && t.params.swz || ''), bmp] }, [bmp]);
          });
        })(t, D);
      }
    },
    dumpBC4(t) {
      var bs = t.F.bpp, kind = t.F.wf.slice(0, 3);
      var bw = Math.ceil(t.w / 4), bh = Math.ceil(t.h / 4), row = (bw * bs + 255) & ~255, rb = WGL.dev.createBuffer({ size: row * bh, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      var e = WGL.dev.createCommandEncoder(); e.copyTextureToBuffer({ texture: t.gpu }, { buffer: rb, bytesPerRow: row, rowsPerImage: bh }, [bw * 4, bh * 4, 1]); WGL.q.submit([e.finish()]);
      var a4 = (b, o) => { var r0 = b[o], r1 = b[o + 1], pal = [r0, r1]; if (r0 > r1) for (var i = 1; i < 7; i++) pal.push(((7 - i) * r0 + i * r1) / 7); else { for (var i = 1; i < 5; i++) pal.push(((5 - i) * r0 + i * r1) / 5); pal.push(0, 255); }
        var bits = 0n; for (var i = 0; i < 6; i++) bits |= BigInt(b[o + 2 + i]) << BigInt(8 * i); var out = []; for (var k = 0; k < 16; k++) out.push(pal[Number((bits >> BigInt(3 * k)) & 7n)]); return out; };
      var c1 = (b, o) => { var c0 = b[o] | (b[o + 1] << 8), c1v = b[o + 2] | (b[o + 3] << 8), u = (c) => [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31];
        var p0 = u(c0), p1 = u(c1v), pal = [p0, p1, p0.map((x, i) => (2 * x + p1[i]) / 3), p0.map((x, i) => (x + 2 * p1[i]) / 3)]; if (c0 <= c1v && kind == 'bc1') { pal[2] = p0.map((x, i) => (x + p1[i]) / 2); pal[3] = [0, 0, 0]; }
        var out = [], idx = b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24); for (var k = 0; k < 16; k++) out.push(pal[(idx >>> (2 * k)) & 3]); return out; };
      rb.mapAsync(GPUMapMode.READ).then(async () => {
        var b = new Uint8Array(rb.getMappedRange()), w = bw * 4, h = bh * 4, img = new ImageData(w, h);
        for (var by = 0; by < bh; by++) for (var bx = 0; bx < bw; bx++) {
          var o = by * row + bx * bs, cols = kind == 'bc4' ? a4(b, o).map(v => [v, v, v]) : kind == 'bc3' ? c1(b, o + 8) : c1(b, o);
          for (var k = 0; k < 16; k++) { var x = bx * 4 + (k & 3), y = by * 4 + (k >> 2), q = ((h - 1 - y) * w + x) * 4; img.data[q] = cols[k][0]; img.data[q + 1] = cols[k][1]; img.data[q + 2] = cols[k][2]; img.data[q + 3] = 255; }
        }
        rb.unmap(); var bmp = await createImageBitmap(img);
        postMessage({ cmd: 9, handler: 'swrDump', args: ['f' + WGL.dumpAt + '_tex' + t.id + '_' + kind + '_' + t.w + 'x' + t.h + '_' + (t.params.swz || ''), bmp] }, [bmp]);
      });
    },
    FMT: null,
  },

  wglj_start__deps: ['$WGL'],
  wglj_start: () => {
    var F = WGL.FMT = {};
    var add = (gl, wf, bpp, o) => { F[gl] = Object.assign({ wf: wf, bpp: bpp, rt: true }, o || {}); };
    add(0x8058, 'rgba8unorm', 4, { srgbPair: 'rgba8unorm-srgb' }); add(0x8C43, 'rgba8unorm-srgb', 4, { srgbPair: 'rgba8unorm' }); add(0x8F97, 'rgba8snorm', 4, { rt: false });
    add(0x8D7C, 'rgba8uint', 4, { int: true, filter: false }); add(0x8D8E, 'rgba8sint', 4, { int: true, filter: false });
    add(0x8051, 'rgba8unorm', 4); add(0x881A, 'rgba16float', 8); add(0x8814, 'rgba32float', 16, { filter: false }); add(0x8C3A, 'rg11b10ufloat', 4); add(0x8059, 'rgb10a2unorm', 4);
    add(0x906F, 'rgb10a2uint', 4, { int: true, filter: false });
    add(0x8229, 'r8unorm', 1); add(0x822B, 'rg8unorm', 2); add(0x8F94, 'r8snorm', 1, { rt: false }); add(0x8F95, 'rg8snorm', 2, { rt: false });
    add(0x822D, 'r16float', 2); add(0x822F, 'rg16float', 4); add(0x822E, 'r32float', 4, { filter: false }); add(0x8230, 'rg32float', 8, { filter: false });
    add(0x8232, 'r8uint', 1, { int: true, filter: false }); add(0x8231, 'r8sint', 1, { int: true, filter: false }); add(0x8234, 'r16uint', 2, { int: true, filter: false }); add(0x8233, 'r16sint', 2, { int: true, filter: false });
    add(0x8236, 'r32uint', 4, { int: true, filter: false }); add(0x8235, 'r32sint', 4, { int: true, filter: false }); add(0x8238, 'rg8uint', 2, { int: true, filter: false }); add(0x8237, 'rg8sint', 2, { int: true, filter: false });
    add(0x823A, 'rg16uint', 4, { int: true, filter: false }); add(0x8239, 'rg16sint', 4, { int: true, filter: false }); add(0x823C, 'rg32uint', 8, { int: true, filter: false }); add(0x823B, 'rg32sint', 8, { int: true, filter: false });
    add(0x8D76, 'rgba16uint', 8, { int: true, filter: false }); add(0x8D88, 'rgba16sint', 8, { int: true, filter: false }); add(0x8D70, 'rgba32uint', 16, { int: true, filter: false }); add(0x8D82, 'rgba32sint', 16, { int: true, filter: false });
    add(0x822A, 'r16unorm', 2); add(0x822C, 'rg16unorm', 4); add(0x805B, 'rgba16unorm', 8);
    add(0x8D62, 'rgba8unorm', 4); add(0x8056, 'rgba8unorm', 4); add(0x8057, 'rgba8unorm', 4); add(0x8C3D, 'rgb9e5ufloat', 4, { rt: false });
    add(0x81A5, 'depth16unorm', 2, { depth: true }); add(0x81A6, 'depth24plus', 4, { depth: true }); add(0x8CAC, 'depth32float', 4, { depth: true });
    add(0x88F0, 'depth24plus-stencil8', 4, { depth: true, stencil: true }); add(0x8CAD, 'depth32float-stencil8', 8, { depth: true, stencil: true }); add(0x8D48, 'stencil8', 1, { stencil: true });
    var bc = (gl, wf, bpp) => add(gl, wf, bpp, { bc: true, rt: false });
    bc(0x83F0, 'bc1-rgba-unorm', 8); bc(0x83F1, 'bc1-rgba-unorm', 8); bc(0x83F2, 'bc2-rgba-unorm', 16); bc(0x83F3, 'bc3-rgba-unorm', 16);
    bc(0x8C4C, 'bc1-rgba-unorm-srgb', 8); bc(0x8C4D, 'bc1-rgba-unorm-srgb', 8); bc(0x8C4E, 'bc2-rgba-unorm-srgb', 16); bc(0x8C4F, 'bc3-rgba-unorm-srgb', 16);
    bc(0x8DBB, 'bc4-r-unorm', 8); bc(0x8DBC, 'bc4-r-snorm', 8); bc(0x8DBD, 'bc5-rg-unorm', 16); bc(0x8DBE, 'bc5-rg-snorm', 16);
    bc(0x8E8C, 'bc7-rgba-unorm', 16); bc(0x8E8D, 'bc7-rgba-unorm-srgb', 16); bc(0x8E8E, 'bc6h-rgb-float', 16); bc(0x8E8F, 'bc6h-rgb-ufloat', 16);
    // rgb565 / rgba4 / rgb5a1 have no WebGPU format: stored as rgba8, converted on upload
    add(0x8D62, 'rgba8unorm', 4);
    WGL.start();
  },
  wglj_parked: () => WGL.parkedN ? 1 : 0,
  wglj_present: () => { WGL.present(); },
  wglj_window: (w, h) => { WGL.win = { w: w, h: h }; },

  // ---------- simple queries
  wglj_glGetError: () => 0,
  wglj_glGetString: (n) => {
    if (!WGL.strs) WGL.strs = {};
    var s = { 0x1F00: 'SwitchRecomp web', 0x1F01: 'WebGPU (wgl)', 0x1F02: '4.6.0 wgl', 0x8B8C: '4.60' }[n] || '';
    if (!WGL.strs[n]) WGL.strs[n] = Number(_malloc(s.length + 1)), stringToUTF8(s, WGL.strs[n], s.length + 1);
    return WGL.strs[n];
  },
  wglj_glGetStringi: (n, i) => { if (!WGL.strs) WGL.strs = {}; if (!WGL.strs.e) { WGL.strs.e = Number(_malloc(1)); HEAPU8[WGL.strs.e] = 0; } return WGL.strs.e; },
  wglj_glGetIntegerv: (p, d) => {
    var L = WGL.dev ? WGL.dev.limits : {};
    var v = {
      0x0D33: L.maxTextureDimension2D || 8192, 0x8A30: 65536, 0x8B4D: 32, 0x8872: L.maxSampledTexturesPerShaderStage || 16, 0x8B4C: 16, 0x91BC: 0x7FFFFFFF,
      0x90DD: 32, 0x8A2F: 84, 0x821B: 4, 0x821C: 6, 0x821D: 0, 0x8A2B: L.maxUniformBuffersPerShaderStage || 12, 0x8A2D: L.maxUniformBuffersPerShaderStage || 12,
      0x8A2E: 72, 0x8A34: 256, 0x90DF: 256, 0x8D57: 0, 0x88FF: L.maxTextureArrayLayers || 256, 0x8824: 8, 0x8CDF: 8, 0x0D3A: 16384,
      0x0BA2: WGL.st ? WGL.st.vp : [0, 0, 1280, 720],
      0x0C23: WGL.st ? [0, 1, 2, 3].map(i => (WGL.st.cmask[0] >> i) & 1) : [1, 1, 1, 1],
    }[p];
    if (v === undefined) v = 0;
    if (Array.isArray(v)) for (var i = 0; i < v.length; i++) WGL.setI32(d + 4 * i, v[i]); else WGL.setI32(d, v);
  },
  wglj_glIsEnabled: (c) => {
    var st = WGL.st; switch (c) { case 0x0BE2: return st.blend[0].on ? 1 : 0; case 0x0B71: return st.depthTest ? 1 : 0; case 0x0B90: return st.stencilTest ? 1 : 0; case 0x0B44: return st.cull ? 1 : 0;
      case 0x0C11: return st.scissor ? 1 : 0; case 0x8DB9: return st.fbSrgb ? 1 : 0; case 0x8037: return st.polyOffset ? 1 : 0; case 0x8F9D: case 0x8D69: return st.primRestart ? 1 : 0; } return 0;
  },
  wglj_glFinish: () => { WGL.submit(); },
  wglj_glFlush: () => { WGL.submit(); },

  // ---------- capabilities
  wglj_glEnable: (c) => WGL.cap(c, true, -1),
  wglj_glDisable: (c) => WGL.cap(c, false, -1),
  wglj_glEnablei: (c, i) => WGL.cap(c, true, i),
  wglj_glDisablei: (c, i) => WGL.cap(c, false, i),

  // ---------- state
  wglj_glViewport: (x, y, w, h) => { WGL.st.vp = [x, y, w, h]; },
  wglj_glViewportIndexedf: (i, x, y, w, h) => { if (i == 0) WGL.st.vp = [x, y, w, h]; },
  wglj_glScissor: (x, y, w, h) => { WGL.st.sc = [x, y, w, h]; },
  wglj_glScissorIndexed: (i, x, y, w, h) => { if (i == 0) WGL.st.sc = [x, y, w, h]; },
  wglj_glDepthRangeIndexed: (i, n, f) => { if (i == 0) WGL.st.depthRange = [n, f]; },
  wglj_glClipControl: (o, d) => { WGL.st.clipZero = d == 0x935F; },
  wglj_glClearColor: (r, g, b, a) => { WGL.st.clearColor = [r, g, b, a]; },
  wglj_glClearDepth: (d) => { WGL.st.clearDepth = d; },
  wglj_glClearStencil: (s) => { WGL.st.clearStencil = s; },
  wglj_glColorMask: (r, g, b, a) => { var m = (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0); for (var i = 0; i < 8; i++) WGL.st.cmask[i] = m; },
  wglj_glColorMaski: (i, r, g, b, a) => { WGL.st.cmask[i] = (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0); },
  wglj_glDepthMask: (m) => { WGL.st.depthMask = !!m; },
  wglj_glDepthFunc: (f) => { WGL.st.depthFunc = f; },
  wglj_glStencilMaskSeparate: (face, m) => { if (face != 0x0405) WGL.st.stencil[0].wmask = m; if (face != 0x0404) WGL.st.stencil[1].wmask = m; },
  wglj_glStencilFuncSeparate: (face, f, r, m) => { for (var k of (face == 0x0404 ? [0] : face == 0x0405 ? [1] : [0, 1])) Object.assign(WGL.st.stencil[k], { func: f, ref: r, mask: m }); },
  wglj_glStencilOpSeparate: (face, a, b, c) => { for (var k of (face == 0x0404 ? [0] : face == 0x0405 ? [1] : [0, 1])) Object.assign(WGL.st.stencil[k], { fail: a, zfail: b, zpass: c }); },
  wglj_glBlendFuncSeparatei: (i, sc, dc, sa, da) => { var b = WGL.st.blend[i]; if (b) Object.assign(b, { sc: sc, dc: dc, sa: sa, da: da }); },
  wglj_glBlendEquationSeparatei: (i, ec, ea) => { var b = WGL.st.blend[i]; if (b) Object.assign(b, { ec: ec, ea: ea }); },
  wglj_glBlendColor: (r, g, b, a) => { WGL.st.blendColor = [r, g, b, a]; },
  wglj_glCullFace: (m) => { WGL.st.cullFace = m; },
  wglj_glFrontFace: (m) => { WGL.st.front = m; },
  wglj_glPolygonMode: (f, m) => { if (m != 0x1B02) WGL.miss('polygon mode ' + m); },
  wglj_glPolygonOffset: (f, u) => { WGL.st.poff = [f, u]; },
  wglj_glLineWidth: (w) => {}, wglj_glPointSize: (s) => {}, wglj_glLogicOp: (o) => {}, wglj_glProvokingVertex: (m) => {}, wglj_glSampleCoverage: (v, i) => {},
  wglj_glPrimitiveRestartIndex: (i) => { WGL.st.restartIndex = i; },
  wglj_glPixelStorei: (p, v) => { var st = WGL.st; if (p == 0x0CF2) st.unpackRow = v; else if (p == 0x0CF5) st.unpackAlign = v || 1; else if (p == 0x0D02) st.packRow = v; else if (p == 0x0D05) st.packAlign = v || 1; },
  wglj_glMemoryBarrier: (b) => {},

  // ---------- buffers
  wglj_glGenBuffers: (n, p) => WGL.gen(n, p, id => WGL.bufObj(id)),
  wglj_glDeleteBuffers: (n, p) => { for (var i = 0; i < n; i++) { var id = WGL.u32(p + 4 * i), b = WGL.buf[id]; if (b) { if (b.gpu && !(b.used && WGL.enc)) b.gpu.destroy(); delete WGL.buf[id]; } } },
  wglj_glBindBuffer: (t, id) => { var k = WGL.target(t); if (k == 'elemBuf') { (WGL.vao[WGL.st.vao] || WGL.vao[0]).elem = id; } else WGL.st[k] = id; if (id) WGL.bufObj(id); },
  wglj_glBindBufferBase: (t, i, id) => { var a = t == 0x8A11 ? WGL.st.ubo : WGL.st.ssbo; a[i] = id ? { buf: id, off: 0, size: -1 } : null; WGL.st[t == 0x8A11 ? 'uniformBuf' : 'ssboBuf'] = id; },
  wglj_glBindBufferRange: (t, i, id, off, size) => { var a = t == 0x8A11 ? WGL.st.ubo : WGL.st.ssbo; a[i] = id ? { buf: id, off: off, size: size } : null; WGL.st[t == 0x8A11 ? 'uniformBuf' : 'ssboBuf'] = id; },
  wglj_glBufferData: (t, size, data, usage) => {
    var id = WGL.bound(t); if (!id) return; var b = WGL.bufObj(id);
    // new storage, like GL: the old buffer stays with the commands that already use it
    if (!b.gpu || b.size != size || (b.used && WGL.enc)) WGL.bufAlloc(b, size);
    if (data) WGL.bufWrite(b, 0, HEAPU8.subarray(data, data + size));
  },
  wglj_glBufferSubData: (t, off, size, data) => { var id = WGL.bound(t); var b = id && WGL.buf[id]; if (!b || !b.gpu || !data) return; WGL.bufWrite(b, off, HEAPU8.slice(data, data + size)); },
  wglj_glCopyBufferSubData: (rt, wt, ro, wo, size) => {
    var r = WGL.buf[WGL.bound(rt)], w = WGL.buf[WGL.bound(wt)]; if (!r || !w || !r.gpu || !w.gpu || size <= 0) return;
    WGL.endPass(); if (w.used && WGL.bufHazard(w, wo, wo + size)) { WGL.submit(); }
    WGL.encoder().copyBufferToBuffer(r.gpu, ro, w.gpu, wo, size & ~3); WGL.bufUse(r, ro, ro + size); WGL.bufUse(w, wo, wo + size);
  },
  wglj_glGetBufferSubData: (t, off, size, data) => {
    var b = WGL.buf[WGL.bound(t)]; if (!b || !b.gpu || size <= 0) return;
    var n = (size + 3) & ~3, rb = WGL.dev.createBuffer({ size: n, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    WGL.endPass(); WGL.encoder().copyBufferToBuffer(b.gpu, off, rb, 0, n); WGL.submit();
    WGL.park(rb.mapAsync(GPUMapMode.READ).then(() => { HEAPU8.set(new Uint8Array(rb.getMappedRange()).subarray(0, size), data); rb.destroy(); }), 'getBufferSubData');
  },

  // ---------- vertex arrays
  wglj_glGenVertexArrays: (n, p) => WGL.gen(n, p, id => { WGL.vao[id] = WGL.newVao(); }),
  wglj_glBindVertexArray: (id) => { WGL.st.vao = id; if (!WGL.vao[id]) WGL.vao[id] = WGL.newVao(); },
  wglj_glEnableVertexAttribArray: (i) => { var a = WGL.vao[WGL.st.vao].attr[i]; if (a) a.on = true; },
  wglj_glDisableVertexAttribArray: (i) => { var a = WGL.vao[WGL.st.vao].attr[i]; if (a) a.on = false; },
  wglj_glVertexAttribPointer: (i, size, type, norm, stride, off) => { var a = WGL.vao[WGL.st.vao].attr[i]; if (a) Object.assign(a, { buf: WGL.st.arrayBuf, size: size, type: type, norm: !!norm, int: false, stride: stride, off: off }); },
  wglj_glVertexAttribIPointer: (i, size, type, stride, off) => { var a = WGL.vao[WGL.st.vao].attr[i]; if (a) Object.assign(a, { buf: WGL.st.arrayBuf, size: size, type: type, norm: false, int: true, stride: stride, off: off }); },
  wglj_glVertexAttribDivisor: (i, d) => { var a = WGL.vao[WGL.st.vao].attr[i]; if (a) a.div = d; },
  wglj_glVertexAttrib4f: (i, x, y, z, w) => { WGL.st.attr0[i] = [x, y, z, w]; },

  // ---------- textures and samplers
  wglj_glGenTextures: (n, p) => WGL.gen(n, p, id => WGL.texObj(id)),
  wglj_glDeleteTextures: (n, p) => { for (var i = 0; i < n; i++) { var id = WGL.u32(p + 4 * i), t = WGL.tex[id]; if (t) { if (t.gpu && !t.orig) { if (t.usedE == WGL.epoch && WGL.enc) WGL.submit(); t.gpu.destroy(); } delete WGL.tex[id]; } } },
  // a texture that shares another's storage (2D seen as an array, cube as an array...)
  wglj_glTextureView: (v, target, orig, ifmt, minLevel, nLevels, minLayer, nLayers) => {
    var o = WGL.tex[orig]; if (!o || !o.gpu) return; var t = WGL.texObj(v);
    Object.assign(t, { orig: o, gpu: o.gpu, F: o.F, ifmt: o.ifmt, w: o.w, h: o.h, target: target, levels: nLevels, layers: nLayers, minLevel: minLevel, minLayer: minLayer, views: {}, cube: target == 0x8513 || target == 0x9009 });
  },
  wglj_glActiveTexture: (u) => { WGL.st.unit = u - 0x84C0; },
  wglj_glBindTexture: (t, id) => { var st = WGL.st; (st.units[st.unit] || (st.units[st.unit] = {}))[t] = id; if (id) { var o = WGL.texObj(id); if (!o.target) o.target = t; } },
  wglj_glBindTextures: (first, n, p) => { var st = WGL.st; for (var i = 0; i < n; i++) { var id = p ? WGL.u32(p + 4 * i) : 0, u = st.units[first + i] || (st.units[first + i] = {}); var t = id && WGL.tex[id]; for (var k in u) u[k] = 0; if (t) u[t.target || 0x0DE1] = id; } },
  wglj_glTexStorage2D: (t, l, f, w, h) => WGL.texStorage(t, l, f, w, h, 1),
  wglj_glTexStorage3D: (t, l, f, w, h, d) => WGL.texStorage(t, l, f, w, h, d),
  wglj_glTexImage2D: (t, l, ifmt, w, h, b, fmt, type, p) => {
    var base = (t >= 0x8515 && t <= 0x851A) ? 0x8513 : t;
    if (l == 0) { var F = { 0x1908: 0x8058, 0x1907: 0x8058, 0x1903: 0x8229, 0x8227: 0x822B }[ifmt] || ifmt; WGL.texStorage(base, 1, F, w, h, 1); }
    if (p) { var tt = WGL.tex[WGL.unitTex(base)]; if (tt) WGL.texUploadT(tt, t, l, 0, 0, 0, w, h, 1, WGL.texBytes(tt, fmt, type, w, h, 1, p)); }
  },
  wglj_glTexSubImage2D: (t, l, x, y, w, h, fmt, type, p) => { var base = (t >= 0x8515 && t <= 0x851A) ? 0x8513 : t; var tt = WGL.tex[WGL.unitTex(base)]; if (!tt || !tt.gpu) return; WGL.texUploadT(tt, t, l, x, y, 0, w, h, 1, WGL.texBytes(tt, fmt, type, w, h, 1, p)); },
  wglj_glTexSubImage3D: (t, l, x, y, z, w, h, d, fmt, type, p) => { var tt = WGL.tex[WGL.unitTex(t)]; if (!tt || !tt.gpu) return; WGL.texUploadT(tt, t, l, x, y, z, w, h, d, WGL.texBytes(tt, fmt, type, w, h, d, p)); },
  wglj_glCompressedTexSubImage2D: (t, l, x, y, w, h, fmt, size, p) => { var base = (t >= 0x8515 && t <= 0x851A) ? 0x8513 : t; var tt = WGL.tex[WGL.unitTex(base)]; if (!tt || !tt.gpu || !p) return; WGL.texUploadT(tt, t, l, x, y, 0, w, h, 1, HEAPU8.slice(p, p + size)); },
  wglj_glCompressedTexSubImage3D: (t, l, x, y, z, w, h, d, fmt, size, p) => { var tt = WGL.tex[WGL.unitTex(t)]; if (!tt || !tt.gpu || !p) return; WGL.texUploadT(tt, t, l, x, y, z, w, h, d, HEAPU8.slice(p, p + size)); },
  wglj_glTexParameteri: (t, p, v) => { var tt = WGL.tex[WGL.unitTex(t)]; if (tt) WGL.texParam(tt.params, p, v); },
  wglj_glTexParameterf: (t, p, v) => { var tt = WGL.tex[WGL.unitTex(t)]; if (tt) WGL.texParam(tt.params, p, v); },
  wglj_glTexParameteriv: (t, p, v) => {
    var tt = WGL.tex[WGL.unitTex(t)]; if (!tt) return;
    if (p == 0x8E46) { var m = { 0x1903: 'r', 0x1904: 'g', 0x1905: 'b', 0x1906: 'a', 0: '0', 1: '1' }; var sw = ''; for (var i = 0; i < 4; i++) sw += m[WGL.i32(v + 4 * i)] || 'rgba'[i]; tt.params.swz = sw; }
    else if (p != 0x1004) WGL.texParam(tt.params, p, WGL.i32(v));
  },
  wglj_glGenerateMipmap: (t) => {},
  wglj_glGetTexLevelParameteriv: (t, l, p, out) => { var tt = WGL.tex[WGL.unitTex(t)]; var v = 0; if (tt && tt.gpu) v = p == 0x1000 ? Math.max(1, tt.w >> l) : p == 0x1001 ? Math.max(1, tt.h >> l) : p == 0x1003 ? tt.ifmt : 1; WGL.setI32(out, v); },
  wglj_glGetTexParameteriv: (t, p, out) => { var tt = WGL.tex[WGL.unitTex(t)], P = tt ? tt.params : {}; WGL.setI32(out, p == 0x813D ? (P.max === undefined ? 1000 : P.max) : p == 0x813C ? (P.base || 0) : p == 0x2801 ? P.minf : p == 0x2800 ? P.magf : 0); },
  wglj_glGenSamplers: (n, p) => WGL.gen(n, p, id => { WGL.smp[id] = { p: { minf: 0x2702, magf: 0x2601, ws: 0x2901, wt: 0x2901, wr: 0x2901, cmp: 0, cmpf: 0x0203 } }; }),
  wglj_glBindSampler: (u, id) => { WGL.st.samplers[u] = id; },
  wglj_glBindSamplers: (first, n, p) => { for (var i = 0; i < n; i++) WGL.st.samplers[first + i] = p ? WGL.u32(p + 4 * i) : 0; },
  wglj_glSamplerParameteri: (s, p, v) => { var o = WGL.smp[s]; if (o) WGL.texParam(o.p, p, v); },
  wglj_glSamplerParameterf: (s, p, v) => { var o = WGL.smp[s]; if (o) WGL.texParam(o.p, p, v); },
  wglj_glSamplerParameterfv: (s, p, v) => { var o = WGL.smp[s]; if (o && p != 0x1004) WGL.texParam(o.p, p, WGL.f32(v)); },
  wglj_glCopyImageSubData: (src, st_, sl, sx, sy, sz, dst, dt, dl, dx, dy, dz, w, h, d) => {
    var a = WGL.tex[src], b = WGL.tex[dst]; if (!a || !b || !a.gpu || !b.gpu) return;
    WGL.endPass();
    try { WGL.encoder().copyTextureToTexture({ texture: a.gpu, mipLevel: sl, origin: [sx, sy, sz] }, { texture: b.gpu, mipLevel: dl, origin: [dx, dy, dz] }, [w, h, d]); } catch (e) { WGL.miss('copy image: ' + e.message); }
    a.usedE = b.usedE = WGL.epoch;
  },

  // ---------- framebuffers
  wglj_glGenFramebuffers: (n, p) => WGL.gen(n, p, id => WGL.fbObj(id)),
  wglj_glDeleteFramebuffers: (n, p) => { for (var i = 0; i < n; i++) { var id = WGL.u32(p + 4 * i); if (id) delete WGL.fbo[id]; } },
  wglj_glBindFramebuffer: (t, id) => { if (t == 0x8D40 || t == 0x8CA9) WGL.st.drawFbo = id; if (t == 0x8D40 || t == 0x8CA8) WGL.st.readFbo = id; },
  wglj_glFramebufferTexture2D: (t, att, tt, tex, l) => WGL.fbAttach(t, att, tex, l, (tt >= 0x8515 && tt <= 0x851A) ? tt - 0x8515 : -1),
  wglj_glFramebufferTextureLayer: (t, att, tex, l, layer) => WGL.fbAttach(t, att, tex, l, layer),
  wglj_glFramebufferTexture: (t, att, tex, l) => WGL.fbAttach(t, att, tex, l, -1),
  wglj_glCheckFramebufferStatus: (t) => 0x8CD5,
  wglj_glDrawBuffers: (n, p) => { var f = WGL.fbObj(WGL.st.drawFbo), a = []; for (var i = 0; i < n; i++) a.push(WGL.u32(p + 4 * i)); f.bufs = a; },
  wglj_glDrawBuffer: (b) => { var f = WGL.fbObj(WGL.st.drawFbo); f.bufs = [b == 0x0405 || b == 0x0404 ? 0x8CE0 : b]; },
  wglj_glReadBuffer: (b) => { WGL.fbObj(WGL.st.readFbo).read = b; },
  wglj_glClear: (m) => { var st = WGL.st; WGL.clear(m, (m & 0x4000) ? { all: st.clearColor } : null, (m & 0x100) ? st.clearDepth : undefined, (m & 0x400) ? st.clearStencil : undefined); },
  wglj_glClearBufferfv: (b, i, p) => { if (b == 0x1800) { var c = []; c[i] = [WGL.f32(p), WGL.f32(p + 4), WGL.f32(p + 8), WGL.f32(p + 12)]; WGL.clear(0, c); } else if (b == 0x1801) WGL.clear(0, null, WGL.f32(p)); },
  wglj_glClearBufferiv: (b, i, p) => { if (b == 0x1800) { var c = []; c[i] = [WGL.i32(p), WGL.i32(p + 4), WGL.i32(p + 8), WGL.i32(p + 12)]; WGL.clear(0, c); } else if (b == 0x1802) WGL.clear(0, null, undefined, WGL.i32(p)); },
  wglj_glClearBufferuiv: (b, i, p) => { if (b == 0x1800) { var c = []; c[i] = [WGL.u32(p), WGL.u32(p + 4), WGL.u32(p + 8), WGL.u32(p + 12)]; WGL.clear(0, c); } },
  wglj_glClearBufferfi: (b, i, d, s) => { WGL.clear(0, null, d, s); },
  wglj_glBlitFramebuffer: (sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filt) => WGL.blit(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filt),
  wglj_glReadPixels: (x, y, w, h, fmt, type, p) => WGL.readPixels(x, y, w, h, fmt, type, p),
  wglj_glGetTexImage: (t, l, fmt, type, p) => { WGL.miss('glGetTexImage'); },

  // ---------- shaders and programs
  wglj_glCreateShader: (type) => { var id = WGL.names++; WGL.sh[id] = { id: id, type: type, src: '', ok: false, log: '' }; return id; },
  wglj_glShaderSource: (id, n, pp, lp) => { var s = WGL.sh[id]; if (!s) return; var src = ''; for (var i = 0; i < n; i++) { var p = Number(HEAPU64[(pp + 8 * i) / 8]); var l = lp ? WGL.i32(lp + 4 * i) : -1; src += l >= 0 ? UTF8ToString(p, l) : UTF8ToString(p); } s.src = src; },
  wglj_glCompileShader: (id) => { var s = WGL.sh[id]; if (s) WGL.compile(s); },
  wglj_glGetShaderiv: (id, p, out) => { var s = WGL.sh[id]; WGL.setI32(out, p == 0x8B81 ? (s && s.ok ? 1 : 0) : p == 0x8B84 ? (s && s.log ? s.log.length + 1 : 0) : p == 0x8B4F ? (s ? s.type : 0) : 0); },
  wglj_glGetShaderInfoLog: (id, max, lenp, p) => { var s = WGL.sh[id]; var l = s ? s.log.slice(0, Math.max(0, max - 1)) : ''; if (max > 0) stringToUTF8(l, p, max); if (lenp) WGL.setI32(lenp, l.length); },
  wglj_glDeleteShader: (id) => {},
  wglj_glCreateProgram: () => { var id = WGL.names++; WGL.prog[id] = { id: id, sh: [], st: {}, uv: {}, loc: {}, ok: false }; return id; },
  wglj_glAttachShader: (p, s) => { var o = WGL.prog[p]; if (o) o.sh.push(s); },
  wglj_glProgramParameteri: (p, n, v) => {},
  wglj_glLinkProgram: (p) => {
    var o = WGL.prog[p]; if (!o) return; o.st = {}; o.ok = true; o.locs = [];
    for (var sid of o.sh) { var s = WGL.sh[sid]; if (!s) continue; var k = s.type == 0x8B31 ? 'v' : s.type == 0x8B30 ? 'f' : 'c'; if (!s.ok) o.ok = false; else { s.id = s.id || sid; o.st[k] = s; } }
    o.log = o.ok ? '' : 'shader translation failed';
  },
  wglj_glGetProgramiv: (p, n, out) => { var o = WGL.prog[p]; WGL.setI32(out, n == 0x8B82 ? (o && o.ok ? 1 : 0) : n == 0x8B84 ? (o && o.log ? o.log.length + 1 : 0) : 0); },
  wglj_glGetProgramInfoLog: (p, max, lenp, out) => { var o = WGL.prog[p]; var l = o && o.log ? o.log.slice(0, Math.max(0, max - 1)) : ''; if (max > 0) stringToUTF8(l, out, max); if (lenp) WGL.setI32(lenp, l.length); },
  wglj_glDeleteProgram: (p) => { delete WGL.prog[p]; },
  wglj_glUseProgram: (p) => { WGL.st.prog = p; },
  wglj_glGenProgramPipelines: (n, p) => WGL.gen(n, p, id => { WGL.pipe[id] = { v: 0, f: 0, c: 0 }; }),
  wglj_glBindProgramPipeline: (id) => { WGL.st.pipe = id; },
  wglj_glUseProgramStages: (pp, bits, prog) => { var o = WGL.pipe[pp] || (WGL.pipe[pp] = { v: 0, f: 0, c: 0 }); if (bits & 1) o.v = prog; if (bits & 2) o.f = prog; if (bits & 0x20) o.c = prog; },
  wglj_glGetUniformLocation: (p, np) => {
    var o = WGL.prog[p]; if (!o) return -1; var n = UTF8ToString(np);
    for (var k in o.st) for (var u of o.st[k].uniforms || []) if (u.name == n) { o.locs.push(n); return o.locs.length - 1; }
    return -1;
  },
  wglj_glGetUniformBlockIndex: (p, n) => 0xFFFFFFFF, wglj_glUniformBlockBinding: (p, i, b) => {},
  wglj_glGetProgramResourceIndex: (p, i, n) => 0xFFFFFFFF, wglj_glShaderStorageBlockBinding: (p, i, b) => {},
  wglj_glUniform1i: (l, v) => WGL.setU(WGL.st.prog, l, new Int32Array([v])),
  wglj_glUniform1f: (l, v) => WGL.setU(WGL.st.prog, l, new Float32Array([v])),
  wglj_glUniform1iv: (l, n, p) => WGL.setU(WGL.st.prog, l, HEAP32.slice(p / 4, p / 4 + n)),
  wglj_glUniform4fv: (l, n, p) => WGL.setU(WGL.st.prog, l, HEAPF32.slice(p / 4, p / 4 + 4 * n)),
  wglj_glUniform4iv: (l, n, p) => WGL.setU(WGL.st.prog, l, HEAP32.slice(p / 4, p / 4 + 4 * n)),
  wglj_glProgramUniform4fv: (pr, l, n, p) => WGL.setU(pr, l, HEAPF32.slice(p / 4, p / 4 + 4 * n)),

  // ---------- draws
  wglj_glDrawArrays: (m, first, count) => WGL.draw(m, count, 1, first, 0, 0, 0, 0),
  wglj_glDrawArraysInstancedBaseInstance: (m, first, count, inst, bi) => WGL.draw(m, count, inst, first, 0, bi, 0, 0),
  wglj_glDrawElementsInstancedBaseVertexBaseInstance: (m, count, type, off, inst, bv, bi) => WGL.draw(m, count, inst, 0, bv, bi, type, off),
  wglj_glDispatchCompute: (x, y, z) => { WGL.miss('compute'); },
  wglj_glBindImageTexture: (u, t, l, la, layer, acc, f) => { WGL.st.img[u] = { tex: t, level: l, layered: la, layer: layer, fmt: f }; },

  // ---------- sync and queries (everything is done by the time the GL thread asks)
  wglj_glFenceSync: (c, f) => WGL.names++,
  wglj_glClientWaitSync: (s, f, t) => 0x911A,
  wglj_glDeleteSync: (s) => {},
  wglj_glGenQueries: (n, p) => WGL.gen(n, p),
  wglj_glBeginQuery: (t, id) => {}, wglj_glEndQuery: (t) => {},
  wglj_glGetQueryObjectui64v: (id, n, p) => { HEAPU32[p / 4] = 0; HEAPU32[p / 4 + 1] = 0; },
});
