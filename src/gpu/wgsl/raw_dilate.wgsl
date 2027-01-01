// Grow the clipped mask (alpha) by 7 px along one axis; run once per axis for a 15x15 square.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { dir: vec2f, pad: vec2f }

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(2) var<uniform> u: U;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = vec2i(textureDimensions(src));
    let p = vec2i(gid.xy);
    if p.x >= dims.x || p.y >= dims.y { return; }
    let d = vec2i(u.dir);
    var m = 0.0;
    for (var k = -7; k <= 7; k++) {
        let q = p + d * k;
        if q.x >= 0 && q.y >= 0 && q.x < dims.x && q.y < dims.y { m = max(m, textureLoad(src, q, 0).a); }
    }
    textureStore(dst, p, vec4f(textureLoad(src, p, 0).rgb, m));
}
