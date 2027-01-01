// Area-weighted downscale, as resizeArea in render/image.ts.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dd = textureDimensions(dst);
    if gid.x >= dd.x || gid.y >= dd.y { return; }
    let sd = vec2f(textureDimensions(src));
    let scale = sd / vec2f(dd);
    let f0 = vec2f(gid.xy) * scale;
    let f1 = min(f0 + scale, sd);
    var sum = vec3f(0.0);
    var weight = 0.0;
    for (var y = floor(f0.y); y < f1.y; y += 1.0) {
        let wy = min(f1.y, y + 1.0) - max(f0.y, y);
        for (var x = floor(f0.x); x < f1.x; x += 1.0) {
            let w = wy * (min(f1.x, x + 1.0) - max(f0.x, x));
            sum += textureLoad(src, vec2i(i32(x), i32(y)), 0).rgb * w;
            weight += w;
        }
    }
    textureStore(dst, vec2i(gid.xy), vec4f(sum / weight, 1.0));
}
