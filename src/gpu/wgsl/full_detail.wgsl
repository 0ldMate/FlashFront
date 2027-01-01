// Full-resolution linear image for one strip of rows. Colour, looks and noise reduction come from the
// half-size render, upsampled; the fine detail comes from every sensor pixel: the RAW is demosaiced
// (Malvar-He-Cutler 5x5, with edge-directed green) and its luminance, relative to the half-size luminance, is added back.
// Not from LoFi Logic: written for the mobile app (GPL-3.0).
struct U { width: f32, black: f32, scale: f32, y0: f32, pattern: vec4f, lum: vec4f }

@group(0) @binding(0) var<storage, read> raw: array<u32>;
@group(0) @binding(1) var base: texture_2d<f32>; // half size, exposure applied, before any effect
@group(0) @binding(2) var done: texture_2d<f32>; // half size, after the linear effects
@group(0) @binding(3) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(4) var<uniform> u: U;

const WB = vec3f(1.0 / 0.541, 1.0, 1.0 / 0.597); // 1 / ASN_D50

fn byte(i: u32) -> u32 { return (raw[i >> 2u] >> ((i & 3u) * 8u)) & 255u; }

fn level(i: u32) -> f32 { // see raw_bin.wgsl
    let s = (i >> 2u) * 5u;
    let k = i & 3u;
    let hi = byte(s + k) & (255u >> (2u * k));
    let lo = byte(s + k + 1u) >> (6u - 2u * k);
    return clamp((f32((hi << (2u * k + 2u)) | lo) - u.black) * u.scale, 0.0, 1.0);
}

fn colour(p: vec2i) -> u32 { return u32(u.pattern[(p.y & 1) * 2 + (p.x & 1)]); }

// Mirror at the edges without changing the CFA colour (reflect-101 keeps parity).
fn mirror(v: i32, n: i32) -> i32 { let a = abs(v); return select(a, 2 * n - 2 - a, a >= n); }

// A white-balanced sample.
fn at(p: vec2i, size: vec2i) -> f32 {
    let q = vec2i(mirror(p.x, size.x), mirror(p.y, size.y));
    return level(u32(q.y * size.x + q.x)) * WB[colour(q)];
}

fn demosaic(p: vec2i, size: vec2i) -> vec3f {
    let c = at(p, size);
    let n1 = at(p + vec2i(0, -1), size); let s1 = at(p + vec2i(0, 1), size);
    let w1 = at(p + vec2i(-1, 0), size); let e1 = at(p + vec2i(1, 0), size);
    let v2 = at(p + vec2i(0, -2), size) + at(p + vec2i(0, 2), size);
    let h2 = at(p + vec2i(-2, 0), size) + at(p + vec2i(2, 0), size);
    let diag = at(p + vec2i(-1, -1), size) + at(p + vec2i(1, -1), size) + at(p + vec2i(-1, 1), size) + at(p + vec2i(1, 1), size);
    let me = colour(p);
    var o = vec3f(0.0);
    if me == 1u {
        let along_h = (5.0 * c + 4.0 * (w1 + e1) - h2 - diag + 0.5 * v2) / 8.0;
        let along_v = (5.0 * c + 4.0 * (n1 + s1) - v2 - diag + 0.5 * h2) / 8.0;
        let hc = colour(p + vec2i(1, 0)); // the colour to the left and right; the other is above and below
        o.g = c;
        o[hc] = along_h;
        o[2u - hc] = along_v;
    } else {
        o[me] = c;
        // Green along whichever direction changes least, so strong edges don't come out as a zipper.
        let dh = abs(w1 - e1) + abs(2.0 * c - h2) + 1e-4;
        let dv = abs(n1 - s1) + abs(2.0 * c - v2) + 1e-4;
        let gh = (w1 + e1) * 0.5 + (2.0 * c - h2) * 0.25;
        let gv = (n1 + s1) * 0.5 + (2.0 * c - v2) * 0.25;
        o.g = (gh * dv * dv + gv * dh * dh) / (dh * dh + dv * dv);
        o[2u - me] = (6.0 * c + 2.0 * diag - 1.5 * (v2 + h2)) / 8.0;
    }
    return max(o, vec3f(0.0));
}

// Luminance of a 2x2 quad as the half-size develop sees it.
fn quad(q: vec2i, size: vec2i) -> f32 {
    var l = 0.0;
    for (var k = 0; k < 4; k++) {
        let p = q * 2 + vec2i(k & 1, k >> 1u);
        let c = colour(p);
        l += at(p, size) * u.lum[c] * select(1.0, 0.5, c == 1u);
    }
    return l;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let dims = textureDimensions(dst);
    if gid.x >= dims.x || gid.y >= dims.y { return; }
    let half = vec2i(textureDimensions(base));
    let size = half * 2;
    let p = vec2i(i32(gid.x), i32(gid.y) + i32(u.y0));
    // Bilinear position in the half-size image (pixel centres line up with quad centres).
    let h = clamp(vec2f(p) * 0.5 - 0.25, vec2f(0.0), vec2f(half - 1));
    let a = vec2i(floor(h));
    let b = min(a + 1, half - 1);
    let f = h - floor(h);
    let w = vec4f((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
    let q = array<vec2i, 4>(a, vec2i(b.x, a.y), vec2i(a.x, b.y), b);
    var low = 0.0;
    var plain = vec3f(0.0);
    var fin = vec3f(0.0);
    for (var k = 0; k < 4; k++) {
        low += quad(q[k], size) * w[k];
        plain += textureLoad(base, q[k], 0).rgb * w[k];
        fin += textureLoad(done, q[k], 0).rgb * w[k];
    }
    let fine = dot(demosaic(p, size), u.lum.rgb);
    let ratio = clamp((fine + 0.002) / (low + 0.002), 0.25, 4.0);
    // Glow from halation and bloom has no fine detail, so scale only the picture underneath it.
    textureStore(dst, vec2i(gid.xy), vec4f(fin + (ratio - 1.0) * min(plain, fin), 1.0));
}
