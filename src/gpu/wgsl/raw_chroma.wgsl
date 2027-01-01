// Highlight recovery, step 1: the mean of (channel - opposed estimate) next to clipped areas.
// "rows" sums each image row into parts[row]; "total" adds the rows into parts[height].
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct Part { sum: vec4f, count: vec4f }
struct U { clip: f32, pad0: f32, pad1: f32, pad2: f32 }

@group(0) @binding(0) var near: texture_2d<f32>; // rgb = binned raw, a = near a clipped pixel
@group(0) @binding(1) var<storage, read_write> parts: array<Part>;
@group(0) @binding(2) var<uniform> u: U;

fn wbal(c: vec3f) -> vec3f { return c / vec3f(0.541, 1.0, 0.597); } // ASN_D50

// Cube of the mean cube root of the other two channels.
fn opposed(wb: vec3f) -> vec3f {
    let q = pow(max(wb, vec3f(0.0)), vec3f(1.0 / 3.0));
    let m = vec3f(q.g + q.b, q.r + q.b, q.r + q.g) * 0.5;
    return m * m * m;
}

@compute @workgroup_size(64)
fn rows(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(near);
    if gid.x >= dims.y { return; }
    var sum = vec3f(0.0);
    var count = vec3f(0.0);
    for (var x = 0u; x < dims.x; x++) {
        let t = textureLoad(near, vec2u(x, gid.x), 0);
        if t.a == 0.0 { continue; }
        let wb = wbal(t.rgb);
        let use_it = select(vec3f(1.0), vec3f(0.0), t.rgb >= vec3f(u.clip));
        sum += (wb - opposed(wb)) * use_it;
        count += use_it;
    }
    parts[gid.x] = Part(vec4f(sum, 0.0), vec4f(count, 0.0));
}

@compute @workgroup_size(1)
fn total() {
    let h = textureDimensions(near).y;
    var sum = vec4f(0.0);
    var count = vec4f(0.0);
    for (var y = 0u; y < h; y++) { sum += parts[y].sum; count += parts[y].count; }
    parts[h] = Part(sum, count);
}
