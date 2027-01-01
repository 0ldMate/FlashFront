// Packed 10-bit CFA strip (MSB-first, 4 samples in 5 bytes) -> one RGB texel per 2x2 quad, greens
// averaged, normalised to [0, 1]. Same as unpackSamples + halfSize in raw/develop.ts.
// Alpha is 1 where any channel is clipped.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { width: f32, black: f32, scale: f32, clip: f32, pattern: vec4f }

@group(0) @binding(0) var<storage, read> raw: array<u32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(2) var<uniform> u: U;

fn byte(i: u32) -> u32 { return (raw[i >> 2u] >> ((i & 3u) * 8u)) & 255u; }

fn sample(i: u32) -> f32 {
    let s = (i >> 2u) * 5u;
    let k = i & 3u;
    // Sample k starts at bit 10k: the low (8-2k) bits of byte k, then the top (2k+2) bits of byte k+1.
    let hi = byte(s + k) & (255u >> (2u * k));
    let lo = byte(s + k + 1u) >> (6u - 2u * k);
    return clamp((f32((hi << (2u * k + 2u)) | lo) - u.black) * u.scale, 0.0, 1.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(dst);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let w = u32(u.width);
    let i = 2u * gid.y * w + 2u * gid.x;
    let q = vec4f(sample(i), sample(i + 1u), sample(i + w), sample(i + w + 1u));
    var c = vec3f(0.0);
    for (var k = 0u; k < 4u; k++) {
        let p = u32(u.pattern[k]);
        if p == 0u { c.r = q[k]; } else if p == 2u { c.b = q[k]; } else { c.g += q[k] * 0.5; }
    }
    let clipped = any(c >= vec3f(u.clip));
    textureStore(dst, vec2i(gid.xy), vec4f(c, select(0.0, 1.0, clipped)));
}
