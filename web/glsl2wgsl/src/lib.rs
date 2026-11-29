//! GLSL (SwitchRecomp's shader.c dialect) -> WGSL with naga, for the web renderer.
//! C ABI for wasm: g2w_alloc / g2w_convert / g2w_free; the result is "W" + wgsl or "E" + error text.
pub mod prep;
use naga::{back::wgsl, front::glsl, valid, ShaderStage};

pub fn convert(stage: u32, src: &str) -> Result<String, String> {
    let st = stage;
    let stage = match stage { 0 => ShaderStage::Vertex, 1 => ShaderStage::Fragment, _ => ShaderStage::Compute };
    let p = prep::prep(src, st);
    let src = p.src.as_str();
    let mut fe = glsl::Frontend::default();
    let module = fe.parse(&glsl::Options::from(stage), src).map_err(|e| e.emit_to_string(src))?;
    let info = valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::all())
        .validate(&module).map_err(|e| e.emit_to_string(src))?;
    let w = wgsl::write_string(&module, &info, wgsl::WriterFlags::empty()).map_err(|e| e.to_string())?;
    // loose uniforms the host has to fill: "//U name type binding" lines in front
    let mut h = String::new(); for (n, t, b) in &p.uniforms { h.push_str(&format!("//U {} {} {}\n", n, t, b)); }
    Ok(h + &w)
}

static mut OUT: Vec<u8> = Vec::new();

#[no_mangle] pub extern "C" fn g2w_alloc(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n); let p = v.as_mut_ptr(); std::mem::forget(v); p }
#[no_mangle] pub unsafe extern "C" fn g2w_free(p: *mut u8, n: usize) { drop(Vec::from_raw_parts(p, 0, n)); }
/// returns a pointer to the result, its length in *len (valid until the next call)
#[no_mangle] pub unsafe extern "C" fn g2w_convert(stage: u32, p: *const u8, n: usize, len: *mut usize) -> *const u8 {
    let src = std::str::from_utf8(std::slice::from_raw_parts(p, n)).unwrap_or("");
    let r = match convert(stage, src) { Ok(w) => format!("W{}", w), Err(e) => format!("E{}", e) };
    OUT = r.into_bytes(); *len = OUT.len(); OUT.as_ptr()
}
