// Draw a rendered frame (display sRGB, rgba32float) onto the screen canvas, fitted and centred.
// Also does the post-gain + clip step (pipeline.ts `finish`), so the preview never leaves the GPU.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).

struct U {
    post:   f32,   // 2^-preLutEv, applied in linear light
    scale:  f32,   // source pixels per canvas pixel
    ox:     f32,   // canvas-pixel offset of the image's top-left corner
    oy:     f32,
}

@group(0) @binding(0) var          src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u:   U;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    // One triangle that covers the whole canvas.
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn eotf(x: vec3f) -> vec3f {
    let c = clamp(x, vec3f(0.0), vec3f(1.0));
    return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn oetf(x: vec3f) -> vec3f {
    let c = clamp(x, vec3f(0.0), vec3f(1.0));
    return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let dims = vec2f(textureDimensions(src));
    let sp = (pos.xy - vec2f(u.ox, u.oy)) * u.scale;
    if sp.x < 0.0 || sp.y < 0.0 || sp.x >= dims.x || sp.y >= dims.y {
        return vec4f(0.027, 0.039, 0.063, 1.0);
    }
    // Bilinear between texel centres, clamped at the edges.
    let p  = clamp(sp - vec2f(0.5), vec2f(0.0), dims - vec2f(1.0));
    let p0 = floor(p);
    let f  = p - p0;
    let i0 = vec2i(p0);
    let i1 = vec2i(min(p0 + vec2f(1.0), dims - vec2f(1.0)));
    let c = mix(mix(textureLoad(src, i0, 0).rgb, textureLoad(src, vec2i(i1.x, i0.y), 0).rgb, f.x),
                mix(textureLoad(src, vec2i(i0.x, i1.y), 0).rgb, textureLoad(src, i1, 0).rgb, f.x), f.y);
    var o = c;
    if abs(u.post - 1.0) > 1e-8 { o = oetf(eotf(c) * u.post); }
    return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
