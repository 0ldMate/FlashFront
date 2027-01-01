// No look: ACEScg -> ProPhoto -> profile tone curve -> display sRGB, as render() without a LUT.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { a0: vec4f, a1: vec4f, a2: vec4f, b0: vec4f, b1: vec4f, b2: vec4f }

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read> curve: array<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<uniform> u: U;

fn tone(x: f32) -> f32 { return curve[u32(x * f32(arrayLength(&curve) - 1u))]; }

fn oetf(c: vec3f) -> vec3f {
    return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(src);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let c = textureLoad(src, vec2i(gid.xy), 0).rgb;
    let p = clamp(vec3f(dot(c, u.a0.rgb), dot(c, u.a1.rgb), dot(c, u.a2.rgb)), vec3f(0.0), vec3f(1.0));
    let t = vec3f(tone(p.r), tone(p.g), tone(p.b));
    let s = clamp(vec3f(dot(t, u.b0.rgb), dot(t, u.b1.rgb), dot(t, u.b2.rgb)), vec3f(0.0), vec3f(1.0));
    textureStore(dst, vec2i(gid.xy), vec4f(oetf(s), 1.0));
}
