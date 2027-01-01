// Lay grain tiles over the image, one random tile and flip per cell, as makeGrainLayer in render/effects.ts.
// cells[i] = tile index | flipX << 8 | flipY << 9.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { tw: f32, th: f32, columns: f32, pad: f32 }

@group(0) @binding(0) var<storage, read> tiles: array<f32>;
@group(0) @binding(1) var<storage, read> cells: array<u32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<uniform> u: U;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(dst);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let t = vec2u(u32(u.tw), u32(u.th));
    let cell = cells[(gid.y / t.y) * u32(u.columns) + gid.x / t.x];
    var p = gid.xy % t;
    if (cell & 256u) != 0u { p.x = t.x - 1u - p.x; }
    if (cell & 512u) != 0u { p.y = t.y - 1u - p.y; }
    let i = ((cell & 255u) * t.x * t.y + p.y * t.x + p.x) * 3u;
    textureStore(dst, vec2i(gid.xy), vec4f(tiles[i], tiles[i + 1u], tiles[i + 2u], 1.0));
}
