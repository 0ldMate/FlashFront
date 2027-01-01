// Multiply by an RGB gain (exposure, white balance, tint).
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(2) var<uniform> gain: vec4f;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(src);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    textureStore(dst, vec2i(gid.xy), vec4f(textureLoad(src, vec2i(gid.xy), 0).rgb * gain.rgb, 1.0));
}
