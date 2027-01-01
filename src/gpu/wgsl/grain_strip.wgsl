// grain_layer.wgsl for a strip of rows of an enlarged image: tiles are magnified bilinearly in place.
// cells[i] = tile index | flipX << 8 | flipY << 9.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { tw: f32, th: f32, columns: f32, y0: f32, zoom: f32, pad0: f32, pad1: f32, pad2: f32 }

@group(0) @binding(0) var<storage, read> tiles: array<f32>;
@group(0) @binding(1) var<storage, read> cells: array<u32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<uniform> u: U;

fn texel(tile: u32, p: vec2u) -> vec3f {
    let t = vec2u(u32(u.tw), u32(u.th));
    let i = (tile * t.x * t.y + p.y * t.x + p.x) * 3u;
    return vec3f(tiles[i], tiles[i + 1u], tiles[i + 2u]);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(dst);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let t = vec2f(u.tw, u.th);
    let big = vec2u(round(t * u.zoom));
    let g = vec2u(gid.x, gid.y + u32(u.y0));
    let cell = cells[(g.y / big.y) * u32(u.columns) + g.x / big.x];
    var q = g % big;
    if (cell & 256u) != 0u { q.x = big.x - 1u - q.x; }
    if (cell & 512u) != 0u { q.y = big.y - 1u - q.y; }
    let s = clamp((vec2f(q) + 0.5) * t / vec2f(big) - 0.5, vec2f(0.0), t - 1.0);
    let a = vec2u(floor(s));
    let b = min(a + 1u, vec2u(t) - 1u);
    let f = s - floor(s);
    let id = cell & 255u;
    let c = mix(mix(texel(id, a), texel(id, vec2u(b.x, a.y)), f.x), mix(texel(id, vec2u(a.x, b.y)), texel(id, b), f.x), f.y);
    textureStore(dst, vec2i(gid.xy), vec4f(c, 1.0));
}
