// Highlight recovery, step 2 (see recoverHighlights in raw/develop.ts), then white-balanced raw -> ACEScg.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct Part { sum: vec4f, count: vec4f }
struct U { m0: vec4f, m1: vec4f, m2: vec4f, clip: vec4f }

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read> parts: array<Part>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<uniform> u: U;

fn wbal(c: vec3f) -> vec3f { return c / vec3f(0.541, 1.0, 0.597); } // ASN_D50

// Cube of the mean cube root of the other two channels.
fn opposed(wb: vec3f) -> vec3f {
    let q = pow(max(wb, vec3f(0.0)), vec3f(1.0 / 3.0));
    let m = vec3f(q.g + q.b, q.r + q.b, q.r + q.g) * 0.5;
    return m * m * m;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(src);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let raw = textureLoad(src, vec2i(gid.xy), 0).rgb;
    var wb = wbal(raw);
    let clipped = raw >= vec3f(u.clip.x);
    if any(clipped) {
        let t = parts[dims.y];
        let chroma = select(vec3f(0.0), t.sum.rgb / max(t.count.rgb, vec3f(1.0)), t.count.rgb > vec3f(30.0));
        wb = select(wb, max(wb, opposed(wb) + chroma), clipped);
    }
    textureStore(dst, vec2i(gid.xy), vec4f(dot(u.m0.rgb, wb), dot(u.m1.rgb, wb), dot(u.m2.rgb, wb), 1.0));
}
