#!/usr/bin/env node
'use strict';

/**
 * Generates deterministic, anti-aliased PNG app icons for ORBITAL SALVAGE
 * without requiring native image libraries.
 *
 * Outputs:
 *   - pwa-192x192.png         (192x192, purpose: any)
 *   - pwa-512x512.png         (512x512, purpose: any)
 *   - pwa-maskable-512x512.png (512x512, purpose: maskable; emblem inside 72% safe zone)
 *   - apple-touch-icon.png    (180x180, opaque iOS home screen icon)
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const rootDir = path.resolve(__dirname, '..');

// Precompute CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo = 0, hi = 1) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function blendOver(dst, r, g, b, a) {
  const alpha = clamp(a);
  dst[0] = mix(dst[0], r, alpha);
  dst[1] = mix(dst[1], g, alpha);
  dst[2] = mix(dst[2], b, alpha);
}

// Star positions in normalized [-1, 1] coordinates
const STARS = [
  [-0.72, -0.62, 0.012, 0.7],
  [0.68, -0.58, 0.014, 0.85],
  [-0.58, 0.66, 0.011, 0.65],
  [0.74, 0.56, 0.012, 0.75],
  [-0.82, 0.14, 0.010, 0.5],
  [0.80, -0.10, 0.009, 0.55],
  [-0.20, -0.78, 0.011, 0.6],
  [0.26, 0.78, 0.010, 0.55],
  [-0.42, -0.44, 0.008, 0.45],
  [0.44, 0.46, 0.009, 0.5],
];

/**
 * Evaluates RGBA color at normalized coordinate (nx, ny) in [-1, 1].
 * `scale` shrinks the emblem to guarantee safe-zone margins for maskable icons.
 */
function sampleIcon(nx, ny, { scale, withBorder }) {
  // Deep orbital gradient background (#050b14 -> #142c3c)
  const bgDist = Math.hypot((nx + 0.24) * 0.9, (ny + 0.26) * 0.9);
  const bgT = smoothstep(0.0, 1.35, bgDist);
  const col = [
    mix(25, 5, bgT),
    mix(54, 11, bgT),
    mix(70, 20, bgT),
  ];

  // Secondary subtle teal nebula glow bottom-right
  const glow2 = Math.exp(-((nx - 0.45) ** 2 + (ny - 0.42) ** 2) * 3.0);
  blendOver(col, 24, 62, 72, glow2 * 0.42);

  // Subtle ambient gold core glow
  const coreGlow = Math.exp(-((nx / scale) ** 2 + (ny / scale) ** 2) * 3.2);
  blendOver(col, 230, 184, 119, coreGlow * 0.22);

  // Subtle stars
  for (const [sx, sy, sr, sa] of STARS) {
    const d = Math.hypot(nx - sx, ny - sy);
    if (d < sr * 2.5) {
      const a = sa * (1 - smoothstep(sr * 0.4, sr * 2.2, d));
      blendOver(col, 226, 242, 248, a);
    }
  }

  // Scaled emblem coordinates
  const x = nx / scale;
  const y = ny / scale;
  const r = Math.hypot(x, y);
  const angle = Math.atan2(y, x);

  // Subtle radar crosshair lines inside outer ring
  if (r < 0.72) {
    const crossFade = 1 - smoothstep(0.55, 0.72, r);
    const axisX = 1 - smoothstep(0.004, 0.011, Math.abs(y));
    const axisY = 1 - smoothstep(0.004, 0.011, Math.abs(x));
    blendOver(col, 136, 229, 229, Math.max(axisX, axisY) * 0.16 * crossFade);
  }

  // Outer dashed cyan telemetry ring (r = 0.72)
  const dOuter = Math.abs(r - 0.72);
  if (dOuter < 0.04) {
    const dash = Math.sin(angle * 12) > -0.25 ? 1 : 0.2;
    const ringAlpha = (1 - smoothstep(0.008, 0.022, dOuter)) * 0.62 * dash;
    blendOver(col, 136, 229, 229, ringAlpha);
  }

  // Tilted elliptical orbit ring (gold #e6b877)
  const tilt = -0.46; // ~ -26 deg
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const ex = x * ct - y * st;
  const ey = x * st + y * ct;
  const ellR = Math.hypot(ex / 0.76, ey / 0.30);
  const dEll = Math.abs(ellR - 1.0) * 0.30;
  if (dEll < 0.06) {
    const orbitGlow = Math.exp(-((dEll / 0.028) ** 2)) * 0.35;
    blendOver(col, 238, 192, 126, orbitGlow);
    const orbitCore = 1 - smoothstep(0.012, 0.024, dEll);
    blendOver(col, 244, 206, 145, orbitCore * 0.96);
  }

  // Central orbital station ring (r = 0.42, gold/ivory metallic rim)
  const dMain = Math.abs(r - 0.42);
  if (dMain < 0.07) {
    const ringAlpha = 1 - smoothstep(0.024, 0.036, dMain);
    const highlight = clamp(0.5 - (x * 0.5 + y * 0.5) * 0.8);
    blendOver(
      col,
      mix(210, 252, highlight),
      mix(154, 224, highlight),
      mix(90, 174, highlight),
      ringAlpha
    );
  }

  // Inner dark metallic planet/habitat disc (r < 0.31)
  if (r < 0.33) {
    const discAlpha = 1 - smoothstep(0.285, 0.305, r);
    const shade = clamp(Math.hypot(x + 0.12, y + 0.12) / 0.45);
    blendOver(
      col,
      mix(48, 10, shade),
      mix(96, 24, shade),
      mix(118, 36, shade),
      discAlpha
    );
    // Crescent cyan rim highlight on top-left of inner disc
    const crescent = (1 - smoothstep(0.015, 0.04, Math.abs(r - 0.275))) * clamp((-x - y) * 1.4);
    blendOver(col, 152, 234, 240, crescent * 0.75);
  }

  // Central beacon star / compass diamond
  const dDiamond = Math.abs(x) + Math.abs(y);
  if (dDiamond < 0.16) {
    const dAlpha = 1 - smoothstep(0.085, 0.105, dDiamond);
    blendOver(col, 255, 244, 220, dAlpha * 0.95);
  }
  // Core warm dot
  if (r < 0.06) {
    const cAlpha = 1 - smoothstep(0.028, 0.044, r);
    blendOver(col, 244, 198, 125, cAlpha);
  }

  // Orbiting salvage satellite node on the tilted orbit (upper-right)
  const satEx = 0.76 * Math.cos(0.45);
  const satEy = 0.30 * Math.sin(0.45);
  const satX = satEx * ct + satEy * st;
  const satY = -satEx * st + satEy * ct;
  const dSat = Math.hypot(x - satX, y - satY);
  if (dSat < 0.14) {
    const satGlow = Math.exp(-((dSat / 0.065) ** 2)) * 0.55;
    blendOver(col, 136, 229, 229, satGlow);
    const satCore = 1 - smoothstep(0.036, 0.052, dSat);
    blendOver(col, 232, 252, 255, satCore);
  }

  // Subtle corner frame for non-maskable icons
  if (withBorder) {
    const edge = Math.max(Math.abs(nx), Math.abs(ny));
    if (edge > 0.91 && edge < 0.96) {
      const bAlpha = (1 - smoothstep(0.012, 0.025, Math.abs(edge - 0.935))) * 0.42;
      blendOver(col, 146, 200, 212, bAlpha);
    }
  }

  return [
    Math.round(clamp(col[0] / 255) * 255),
    Math.round(clamp(col[1] / 255) * 255),
    Math.round(clamp(col[2] / 255) * 255),
    255,
  ];
}

function renderIcon(size, opts) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = [
    [-0.25, -0.25],
    [0.25, -0.25],
    [-0.25, 0.25],
    [0.25, 0.25],
  ];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const [ox, oy] of samples) {
        const nx = ((px + 0.5 + ox) / size) * 2 - 1;
        const ny = ((py + 0.5 + oy) / size) * 2 - 1;
        const c = sampleIcon(nx, ny, opts);
        r += c[0];
        g += c[1];
        b += c[2];
        a += c[3];
      }
      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(r / 4);
      rgba[idx + 1] = Math.round(g / 4);
      rgba[idx + 2] = Math.round(b / 4);
      rgba[idx + 3] = Math.round(a / 4);
    }
  }
  return encodePng(size, size, rgba);
}

const targets = [
  { file: 'pwa-192x192.png', size: 192, scale: 0.90, withBorder: true },
  { file: 'pwa-512x512.png', size: 512, scale: 0.90, withBorder: true },
  // Maskable: emblem scaled down to 0.68 so every detail sits comfortably inside the 80% safe circle
  { file: 'pwa-maskable-512x512.png', size: 512, scale: 0.68, withBorder: false },
  { file: 'apple-touch-icon.png', size: 180, scale: 0.86, withBorder: false },
];

for (const t of targets) {
  const buf = renderIcon(t.size, { scale: t.scale, withBorder: t.withBorder });
  fs.writeFileSync(path.join(rootDir, t.file), buf);
  console.log(`Generated ${t.file} (${t.size}x${t.size}, ${buf.length} bytes)`);
}
