// Generate icon.png (256x256) + icon.ico untuk PC Care v2.
// Desain: rounded-square gradient biru->cyan dengan petir putih.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;

// ---------- CRC32 ----------
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// ---------- pixel buffer ----------
const px = new Uint8Array(SIZE * SIZE * 4);
function setPx(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
}
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

// gradient rounded-square background
const R = 56; // corner radius
const c1 = [79, 124, 255];  // #4f7cff
const c2 = [34, 211, 238]; // #22d3ee
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    // rounded rect SDF
    const cx = Math.min(Math.max(x, R), SIZE - R);
    const cy = Math.min(Math.max(y, R), SIZE - R);
    const dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy > R * R) continue; // transparent corner
    const t = (x + y) / (2 * SIZE);
    setPx(x, y,
      Math.round(c1[0] + (c2[0] - c1[0]) * t),
      Math.round(c1[1] + (c2[1] - c1[1]) * t),
      Math.round(c1[2] + (c2[2] - c1[2]) * t));
  }
}

// petir (lightning bolt) putih, sedikit miring
const bolt = [
  [146, 44], [92, 138], [122, 138],
  [104, 212], [166, 104], [128, 104]
];
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    if (inPoly(x + 0.5, y + 0.5, bolt)) setPx(x, y, 255, 255, 255);
  }
}

// ring tipis di dalam untuk kesan "badge"
const cx0 = SIZE / 2, cy0 = SIZE / 2, ringR = 104;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const d = Math.hypot(x + 0.5 - cx0, y + 0.5 - cy0);
    if (d > ringR - 3 && d < ringR + 3) {
      const i = (y * SIZE + x) * 4;
      if (px[i + 3] > 200) { px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; }
    }
  }
}

// ---------- PNG encode ----------
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter none
  Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);

// ---------- ICO (PNG-compressed, valid untuk Win Vista+) ----------
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0; entry[1] = 0; // 256x256
entry[2] = 0; entry[3] = 0; // colors/planes
entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12); // offset = 6 + 16
fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([header, entry, png]));

console.log('icon.png + icon.ico written to', outDir);
