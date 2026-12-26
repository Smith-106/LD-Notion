"use strict";
// scripts/extension/icon-generator.js — Chrome 扩展 PNG 图标纯 Node.js 生成器。

function generateIcon(size) {
    const zlib = require("zlib");
    const pixels = Buffer.alloc(size * size * 4);
    const r = size * 0.2;
    const thick = Math.max(2, Math.floor(size * 0.06));

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            const cx = x / size;
            const cy = y / size;
            let inRect = true;
            const corners = [[r, r], [size - r - 1, r], [r, size - r - 1], [size - r - 1, size - r - 1]];
            if (x < r && y < r) inRect = Math.hypot(x - corners[0][0], y - corners[0][1]) <= r;
            else if (x >= size - r && y < r) inRect = Math.hypot(x - corners[1][0], y - corners[1][1]) <= r;
            else if (x < r && y >= size - r) inRect = Math.hypot(x - corners[2][0], y - corners[2][1]) <= r;
            else if (x >= size - r && y >= size - r) inRect = Math.hypot(x - corners[3][0], y - corners[3][1]) <= r;

            if (inRect) {
                const t = (cx + cy) / 2;
                pixels[i] = Math.round(99 * (1 - t) + 139 * t);
                pixels[i + 1] = Math.round(102 * (1 - t) + 92 * t);
                pixels[i + 2] = Math.round(241 * (1 - t) + 246 * t);
                pixels[i + 3] = 255;
            }
        }
    }

    const ls = Math.floor(size * 0.4);
    const sx = Math.floor(size * 0.15);
    const sy = Math.floor(size * 0.3);

    function setW(px, py) {
        for (let dx = 0; dx < thick; dx++) {
            for (let dy = 0; dy < thick; dy++) {
                const fx = px + dx;
                const fy = py + dy;
                if (fx < size && fy < size) {
                    const j = (fy * size + fx) * 4;
                    if (pixels[j + 3] > 0) {
                        pixels[j] = 255;
                        pixels[j + 1] = 255;
                        pixels[j + 2] = 255;
                    }
                }
            }
        }
    }

    for (let dy = 0; dy < ls; dy++) setW(sx, sy + dy);
    for (let dx = 0; dx < ls * 0.6; dx++) setW(sx + dx, sy + ls - thick);
    const ns = sx + Math.floor(ls * 0.7);
    for (let dy = 0; dy < ls; dy++) {
        setW(ns, sy + dy);
        setW(ns + Math.floor(ls * 0.6), sy + dy);
        setW(ns + Math.floor(dy * ls * 0.6 / ls), sy + dy);
    }

    const raw = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
        raw[y * (size * 4 + 1)] = 0;
        pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
    }
    const compressed = zlib.deflateSync(raw);

    function crc32(buffer) {
        let crc = 0xFFFFFFFF;
        const table = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let value = n;
            for (let k = 0; k < 8; k++) {
                value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
            }
            table[n] = value;
        }
        for (let i = 0; i < buffer.length; i++) {
            crc = table[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function chunk(type, data) {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    }

    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", compressed), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = {
    generateIcon,
};
