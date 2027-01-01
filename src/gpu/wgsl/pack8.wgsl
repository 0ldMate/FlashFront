// Rendered frame -> 8-bit RGBA, with the post-gain and clip of pipeline.ts `finish`.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { post: f32, skip: f32, rows: f32, pad: f32 } // rows [skip, skip + rows) of the frame

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> u: U;

fn eotf(c: vec3f) -> vec3f {
    return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn oetf(c: vec3f) -> vec3f {
    return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(src);
    if gid.x >= dims.x || gid.y >= u32(u.rows) { return; }
    var c = clamp(textureLoad(src, vec2u(gid.x, gid.y + u32(u.skip)), 0).rgb, vec3f(0.0), vec3f(1.0));
    if abs(u.post - 1.0) > 1e-8 { c = clamp(oetf(clamp(eotf(c) * u.post, vec3f(0.0), vec3f(1.0))), vec3f(0.0), vec3f(1.0)); }
    let b = vec3u(floor(c * 255.0 + 0.5));
    dst[gid.y * dims.x + gid.x] = b.r | (b.g << 8u) | (b.b << 16u) | (255u << 24u);
}
