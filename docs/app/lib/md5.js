/* MD5, piece by piece: the checksum that public archives give for their files (browsers have none built in).
   It shows that a download is complete and unchanged; it is no protection against somebody who wants to deceive. */

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));

export class Md5 {
  constructor() {
    this.h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
    this.block = new Uint8Array(64);
    this.fill = 0;
    this.bytes = 0;
    this.w = new Int32Array(16);
  }

  compress(d, p) {
    const w = this.w;
    for (let i = 0; i < 16; i++, p += 4) w[i] = d[p] | (d[p + 1] << 8) | (d[p + 2] << 16) | (d[p + 3] << 24);
    let [a, b, c, e] = this.h;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & e); g = i; } else if (i < 32) { f = (e & b) | (~e & c); g = (5 * i + 1) & 15; } else if (i < 48) { f = b ^ c ^ e; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~e); g = (7 * i) & 15; }
      const x = (a + f + K[i] + w[g]) | 0;
      const s = S[((i >> 4) << 2) | (i & 3)];
      a = e; e = c; c = b;
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    const h = this.h;
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + e) | 0;
  }

  update(data) {
    let pos = 0;
    this.bytes += data.length;
    if (this.fill) {
      const take = Math.min(64 - this.fill, data.length);
      this.block.set(data.subarray(0, take), this.fill);
      this.fill += take;
      pos = take;
      if (this.fill < 64) return this;
      this.compress(this.block, 0);
      this.fill = 0;
    }
    for (; pos + 64 <= data.length; pos += 64) this.compress(data, pos);
    if (pos < data.length) {
      this.block.set(data.subarray(pos), 0);
      this.fill = data.length - pos;
    }
    return this;
  }

  /** The checksum. Nothing can be added after it. */
  hex() {
    const bits = this.bytes * 8;
    const tail = new Uint8Array((this.fill < 56 ? 56 : 120) - this.fill + 8);
    tail[0] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.length - 8, bits >>> 0, true);
    view.setUint32(tail.length - 4, Math.floor(bits / 4294967296), true);
    this.update(tail);
    return this.h.map((x) => [0, 8, 16, 24].map((s) => ((x >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }
}
