//! rewrites the GLSL that SwitchRecomp's GL renderer makes into the Vulkan-style GLSL naga's frontend takes:
//! separate textures and samplers, explicit sets, loose uniforms in blocks, locations on every varying.
//! bind groups: 0 = uniform blocks, 1 = textures (binding n) + samplers (binding n+256), 2 = storage buffers,
//! 3 = images. loose uniforms go to group 0 from binding 100 up, listed in the returned map.

pub struct Prep { pub src: String, pub uniforms: Vec<(String, String, u32)> }

fn word_sub(s: &str, w: &str, by: &str) -> String {
    let b = s.as_bytes(); let mut o = String::new(); let mut i = 0;
    let id = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    while i < b.len() {
        if s[i..].starts_with(w) && (i == 0 || !id(b[i - 1])) && (i + w.len() >= b.len() || !id(b[i + w.len()])) { o.push_str(by); i += w.len(); }
        else { o.push(b[i] as char); i += 1; }
    }
    o
}

fn layout_of(d: &str) -> (Option<String>, String) {
    // "layout(a, b) rest" -> (Some("a, b"), "rest")
    let t = d.trim_start();
    if let Some(r) = t.strip_prefix("layout") { let r = r.trim_start(); if r.starts_with('(') { if let Some(e) = r.find(')') { return (Some(r[1..e].to_string()), r[e + 1..].trim_start().to_string()); } } }
    (None, t.to_string())
}

fn binding_of(l: &str) -> Option<u32> {
    for p in l.split(',') { let p = p.trim(); if let Some(v) = p.strip_prefix("binding") { return v.trim_start().strip_prefix('=').and_then(|x| x.trim().parse().ok()); } } None
}

fn sampler_parts(ty: &str) -> Option<(String, &'static str)> {
    // sampler2DArrayShadow -> (texture2DArray, samplerShadow); isampler2D -> (itexture2D, sampler)
    let (pre, rest) = if let Some(r) = ty.strip_prefix("isampler") { ("i", r) } else if let Some(r) = ty.strip_prefix("usampler") { ("u", r) } else if let Some(r) = ty.strip_prefix("sampler") { ("", r) } else { return None };
    if rest.is_empty() { return None; }
    if let Some(r) = rest.strip_suffix("Shadow") { Some((format!("{}texture{}", pre, r), "samplerShadow")) } else { Some((format!("{}texture{}", pre, rest), "sampler")) }
}

fn fix_body(b: &str) -> String {
    let mut s = b.to_string();
    for (w, by) in [("precise", ""), ("invariant", ""), ("gl_VertexID", "int(gl_VertexIndex)"), ("gl_InstanceID", "int(gl_InstanceIndex)"),
                    ("gl_PointSize", "swr_ps_"), ("gl_ClipDistance", "swr_cd_")] { s = word_sub(&s, w, by); }
    s
}

/// GLSL built-ins naga's frontend doesn't have, as plain functions (only the ones the shader uses)
fn helpers(src: &str) -> String {
    let mut h = String::new();
    if src.contains("gl_PointSize") { h.push_str("float swr_ps_;\n"); }
    if src.contains("gl_ClipDistance") { h.push_str("float swr_cd_[8];\n"); }
    if src.contains("uaddCarry") { h.push_str("uint uaddCarry(uint a, uint b, out uint c){ uint s=a+b; c= s<a? 1u : 0u; return s; }\n"); }
    if src.contains("usubBorrow") { h.push_str("uint usubBorrow(uint a, uint b, out uint c){ c= a<b? 1u : 0u; return a-b; }\n"); }
    if src.contains("umulExtended") { h.push_str("void umulExtended(uint a, uint b, out uint hi, out uint lo){ uint al=a&0xFFFFu, ah=a>>16, bl=b&0xFFFFu, bh=b>>16; uint ll=al*bl, lh=al*bh, hl=ah*bl, hh=ah*bh; uint mid=(ll>>16)+(lh&0xFFFFu)+(hl&0xFFFFu); lo=(ll&0xFFFFu)|(mid<<16); hi=hh+(lh>>16)+(hl>>16)+(mid>>16); }\n"); }
    if src.contains("imulExtended") { h.push_str("void imulExtended(int a, int b, out int hi, out int lo){ uint uh, ul; umulExtended(uint(a),uint(b),uh,ul); int h2=int(uh); if(a<0) h2-=b; if(b<0) h2-=a; hi=h2; lo=int(ul); }\n"); }
    h
}

pub fn prep(src: &str, stage: u32) -> Prep {
    let mut out = String::new(); let mut defs = String::new(); let mut uniforms = Vec::new();
    let mut helpers_done = false;
    let mut next_u = 100u32 + 20 * stage; let (mut nin, mut nout) = (0u32, 0u32);
    let b = src.as_bytes(); let mut i = 0; let mut cur = String::new(); let mut bol = true;
    let mut emit = |d: &str, out: &mut String, defs: &mut String| {
        let d = word_sub(&word_sub(d, "precise", ""), "invariant", "");
        let t = d.trim();
        if t.is_empty() { return; }
        if t.starts_with("out gl_PerVertex") || t.starts_with("out  gl_PerVertex") { return; }
        let (lay, rest) = layout_of(t);
        let toks: Vec<&str> = rest.split_whitespace().collect();
        // textures
        if toks.len() >= 3 && toks[0] == "uniform" && !rest.contains('{') {
            if let Some((tex, smp)) = sampler_parts(toks[1]) {
                let n = binding_of(lay.as_deref().unwrap_or("")).unwrap_or(0); let name = toks[2].trim_end_matches(';').trim();
                out.push_str(&format!("layout(set=1, binding={}) uniform {} {}_t;\nlayout(set=1, binding={}) uniform {} {}_s;\n", n, tex, name, n + 256, smp, name));
                defs.push_str(&format!("#define {} {}({}_t, {}_s)\n", name, toks[1], name, name)); return;
            }
            if toks[1].contains("image") {
                let l = lay.clone().unwrap_or_default(); out.push_str(&format!("layout(set=3, {}) {};\n", l, rest)); return;
            }
            // loose uniform -> its own block
            let ty = toks[1]; let name = toks[2].trim_end_matches(';').trim();
            out.push_str(&format!("layout(std140, set=0, binding={}) uniform SWRU_{} {{ {} {}; }};\n", next_u, name, ty, name));
            uniforms.push((name.to_string(), ty.to_string(), next_u)); next_u += 1; return;
        }
        if let Some(l) = &lay {
            if rest.starts_with("uniform") && rest.contains('{') { out.push_str(&format!("layout({}, set=0) {};\n", l, rest)); return; }
            if rest.contains("buffer") && rest.contains('{') { out.push_str(&format!("layout({}, set=2) {};\n", l, rest)); return; }
            if (rest.starts_with("in ") || rest.starts_with("out ") || rest.starts_with("flat ") || rest.starts_with("noperspective ")) && !l.contains("location") && !l.contains("local_size") {
                let isin = rest.split_whitespace().any(|w| w == "in"); let k = if isin { nin += 1; nin - 1 } else { nout += 1; nout - 1 };
                out.push_str(&format!("layout({}, location={}) {};\n", l, k, rest)); return; }
            out.push_str(&format!("layout({}) {};\n", l, rest)); return;
        }
        if (toks.first() == Some(&"in") || toks.first() == Some(&"out")) && toks.len() >= 3 && !(stage == 0 && toks[0] == "in" && false) {
            let k = if toks[0] == "in" { nin += 1; nin - 1 } else { nout += 1; nout - 1 };
            out.push_str(&format!("layout(location={}) {};\n", k, rest)); return;
        }
        out.push_str(t); out.push_str(";\n");
    };
    while i < b.len() {
        let c = b[i] as char;
        if bol && c == '#' {
            let e = src[i..].find('\n').map(|x| i + x).unwrap_or(b.len()); let line = &src[i..e];
            if line.starts_with("#version") { out.push_str("#version 450 core\n"); } else { out.push_str(line); out.push('\n'); }
            i = e + 1; bol = true; continue;
        }
        if c == '\n' { bol = true; cur.push(' '); i += 1; continue; }
        if !c.is_whitespace() { bol = false; }
        if c == '{' && cur.trim_end().ends_with(')') {
            // function: copy until the matching brace, with the defines for combined samplers in front
            let mut depth = 0; let st = i;
            while i < b.len() { match b[i] { b'{' => depth += 1, b'}' => { depth -= 1; if depth == 0 { i += 1; break; } } _ => {} } i += 1; }
            if !defs.is_empty() { out.push_str(&defs); defs.clear(); }
            if !helpers_done { helpers_done = true; out.push_str(&helpers(src)); }
            let body = fix_body(&src[st..i]);
            out.push_str(cur.trim()); out.push_str(&body); out.push('\n'); cur.clear(); continue;
        }
        if c == '{' {
            let mut depth = 0;
            while i < b.len() { let ch = b[i] as char; cur.push(ch); match ch { '{' => depth += 1, '}' => { depth -= 1; if depth == 0 { i += 1; break; } } _ => {} } i += 1; }
            continue;
        }
        if c == ';' { let d = std::mem::take(&mut cur); emit(&d, &mut out, &mut defs); i += 1; continue; }
        cur.push(c); i += 1;
    }
    if !cur.trim().is_empty() { out.push_str(&cur); }
    if stage == 0 {
        // GL clip space -> WebGPU: y flipped (rows stay in GL order, see web/wgl_lib.js), z from -1..1 when asked
        if let Some(i) = out.find("void main(") { out.replace_range(i..i + 10, "void swr_vmain_("); }
        out.push_str("layout(std140, set=0, binding=99) uniform SWRCLIP { vec4 swr_clip; };\n");
        out.push_str("void main(){ swr_vmain_(); gl_Position.y = -gl_Position.y; if(swr_clip.x > 0.5) gl_Position.z = (gl_Position.z + gl_Position.w) * 0.5; }\n");
    }
    Prep { src: out, uniforms }
}
