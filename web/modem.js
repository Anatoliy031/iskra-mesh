// ISKRA audio modem v1. One channel, Float32 PCM at 12000 Hz.
// 8 ms guard, 12 known tones, 100 data tones (14 ms each), 24 ms guard.
// Continuous-phase 16-FSK, 625 + 125*k Hz. High nibble first.
(function (root) {
  'use strict';
  const rate = 12000, T = 168, H = T / 2, TAU = 2 * Math.PI;
  const sync = [0,15,4,9,3,13,7,12,2,8,11,6];
  const size = 40, parity = 8, k = size + 2, n = k + parity;
  const symbols = sync.length + 2 * n, length = symbols * T + 384;
  const hz = tone => 625 + 125 * tone;

  // CRC-16/CCITT-FALSE on application bytes, stored big-endian.
  function crc(data) {
    let v = 65535;
    for (let i = 0; i < size; i++) {
      v ^= data[i] << 8;
      for (let b = 0; b < 8; b++) v = (v << 1) ^ ((v & 32768) ? 0x1021 : 0);
    }
    return v & 65535;
  }

  // Shortened systematic RS(50,42), polynomial 0x11d, roots alpha^0..7.
  const exp = new Uint8Array(510), log = new Uint8Array(256);
  for (let i = 0, v = 1; i < 255; i++) {
    exp[i + 255] = exp[i] = v;
    log[v] = i;
    v = (v << 1) ^ ((v & 128) ? 0x11d : 0);
  }
  const mul = (a,b) => a && b ? exp[log[a] + log[b]] : 0;
  const div = (a,b) => a ? exp[log[a] + 255 - log[b]] : 0;
  const gen = new Uint8Array(parity + 1);
  gen[0] = 1;
  for (let i = 0; i < parity; i++)
    for (let j = i + 1; j > 0; j--) gen[j] ^= mul(gen[j-1], exp[i]);

  function codeword(frame) {
    const data = new Uint8Array(k), code = new Uint8Array(n);
    const check = crc(frame);
    data.set(frame);
    data[size] = check >>> 8;
    data[size + 1] = check;
    code.set(data);
    for (let i = 0; i < k; i++) {
      const leading = code[i];
      for (let j = 1; j <= parity; j++) code[i + j] ^= mul(leading, gen[j]);
    }
    code.set(data);
    return code;
  }

  function syndromes(code) {
    const s = new Uint8Array(parity);
    for (let i = 0; i < parity; i++) {
      let v = 0;
      for (let j = 0; j < n; j++) v = mul(v, exp[i]) ^ code[j];
      s[i] = v;
    }
    return s;
  }

  function correct(code, s) {
    // Berlekamp-Massey, followed by a Chien search over transmitted positions.
    const C = new Uint8Array(parity + 1);
    C[0] = 1;
    let B = C.slice(), L = 0, distance = 1, last = 1;
    for (let i = 0; i < parity; i++) {
      let d = s[i];
      for (let j = 1; j <= L; j++) d ^= mul(C[j], s[i-j]);
      if (!d) { distance++; continue; }
      const previous = C.slice(), factor = div(d, last);
      for (let j = distance; j <= parity; j++) C[j] ^= mul(factor, B[j-distance]);
      if (2 * L <= i) {
        L = i + 1 - L;
        B = previous;
        last = d;
        distance = 1;
      } else distance++;
    }
    if (!L || L > parity / 2) return false;
    const pos = [];
    for (let i = 0; i < n; i++) {
      const x = exp[255 - (n - 1 - i)];
      let v = 0;
      for (let j = L; j >= 0; j--) v = mul(v, x) ^ C[j];
      if (!v) pos.push(i);
    }
    if (pos.length !== L) return false;
    // At most four unknown error magnitudes. Solve the Vandermonde system.
    const m = pos.map((_, i) => [...pos.map(p => exp[i * (n - 1 - p)]), s[i]]);
    for (let i = 0; i < L; i++) {
      const pivot = m[i][i];
      if (!pivot) return false;
      for (let j = i; j <= L; j++) m[i][j] = div(m[i][j], pivot);
      for (let r = 0; r < L; r++) if (r !== i) {
        const factor = m[r][i];
        for (let j = i; j <= L; j++) m[r][j] ^= mul(factor, m[i][j]);
      }
    }
    for (let i = 0; i < L; i++) code[pos[i]] ^= m[i][L];
    return !syndromes(code).some(Boolean);
  }

  // Fixed whitening sequence for clock recovery on repetitive payloads.
  function whiten(code) {
    for (let j = 0; j < n; j++) code[j] ^= exp[j];
  }

  function encode(frame) {
    if (!(frame instanceof Uint8Array) || frame.length !== size)
      throw new TypeError('Expected 40 bytes');
    const code = codeword(frame);
    whiten(code);
    const pcm = new Float32Array(length);
    let at = 96, phase = 0;
    for (let i = 0; i < symbols; i++) {
      const j = i - sync.length;
      const tone = j < 0 ? sync[i] : (code[j >> 1] >> ((j & 1) ? 0 : 4)) & 15;
      const step = TAU * hz(tone) / rate;
      for (let t = 0; t < T; t++, at++) {
        const edge = Math.min(1, (at - 96) / 36, (length - 289 - at) / 36);
        pcm[at] = 0.85 * Math.sin(phase) * (0.5 - 0.5 * Math.cos(Math.PI * edge));
        phase += step;
      }
      phase %= TAU;
    }
    return pcm;
  }

  function basis(offset) {
    const c = new Float32Array(16 * T), s = new Float32Array(16 * T);
    for (let f = 0; f < 16; f++) {
      const step = TAU * (hz(f) + offset) / rate;
      for (let i = 0; i < T; i++) {
        c[f*T+i] = Math.cos(step*i);
        s[f*T+i] = Math.sin(step*i);
      }
    }
    return {c, s};
  }
  const reference = basis(0);

  // Every 3.5 ms, correlate the middle half of each sync symbol. Normalization
  // removes gain changes. Uncorrelated white noise scores about 2/84.
  function candidate(x, at) {
    let score = 0, hits = 0;
    for (let i = 0; i < sync.length; i++) {
      const b = sync[i] * T, p = at + i*T + H/2;
      let c = 0, s = 0, e = 1e-14;
      for (let j = 0; j < H; j++) {
        const v = x[p+j];
        c += reference.c[b+j] * v;
        s += reference.s[b+j] * v;
        e += v*v;
      }
      const match = 2 * (c*c + s*s) / (H * e);
      score += match;
      if (match > 0.09) hits++;
    }
    return hits >= 7 && score > sync.length * 0.14;
  }

  // Coherent phase difference of two half-symbol correlations recovers a
  // common frequency offset without assuming phase continuity at the receiver.
  function lock(x, at) {
    let best = null, peak = 0.08;
    for (let start = Math.max(0, at - H); start <= at + H + H/2; start += 12) {
      let re = 0, im = 0;
      for (let i = 0; i < sync.length; i++) {
        const b = sync[i] * T, p = start + i*T;
        let a = 0, b1 = 0, c = 0, d = 0, e = 1e-14;
        for (let j = 0; j < H; j++) {
          const u = x[p+j], v = x[p+j+H];
          a  += u * reference.c[b+j];
          b1 += u * reference.s[b+j];
          c  += v * reference.c[b+j+H];
          d  += v * reference.s[b+j+H];
          e  += u*u + v*v;
        }
        re += (a*c + b1*d) / e;
        im += (b1*c - a*d) / e;
      }
      const score = Math.hypot(re, im) * 4 / (H * sync.length);
      if (score > peak) {
        peak = score;
        best = {start, offset: Math.atan2(im, re) * rate / (TAU * H)};
      }
    }
    return best;
  }

  // Non-coherent matched filters. The common path tries nominal timing once.
  // On failure, score candidate clock errors on 1/4 of the symbols and retry
  // with the strongest few. Anchor timing near the middle of the sync word.
  function demodulate(x, used, lockInfo) {
    const {start, offset} = lockInfo, {c, s} = basis(offset);
    const code = new Uint8Array(n);
    function read(drift, scoreOnly) {
      let quality = 0;
      for (let i = 0; i < n*2; i += scoreOnly ? 4 : 1) {
        const p = start + (sync.length+i)*T + Math.round((sync.length/2+i+0.5) * drift);
        const count = Math.max(0, Math.min(T, used-p));
        let peak = 0, tone = 0;
        for (let f = 0, b = 0; f < 16; f++, b += T) {
          let a = 0, d = 0;
          for (let j = 0; j < count; j++) {
            const v = x[p+j];
            a += v*c[b+j];
            d += v*s[b+j];
          }
          const power = a*a + d*d;
          if (power > peak) { peak = power; tone = f; }
        }
        if (scoreOnly) {
          let energy = 1e-14;
          for (let j = 0; j < count; j++) energy += x[p+j]*x[p+j];
          quality += peak/energy;
        } else if (i & 1) code[i>>1] |= tone;
        else code[i>>1] = tone << 4;
      }
      if (scoreOnly) return quality;
      whiten(code);
      const syn = syndromes(code);
      if (syn.some(Boolean) && !correct(code, syn)) return null;
      if (crc(code) !== ((code[size] << 8) | code[size+1])) return null;
      return code.slice(0, size);
    }
    const normal = read(0, false);
    if (normal) return normal;
    const scores = [];
    for (let i = -8; i <= 8; i++) if (i !== 0) {
      const drift = T*i/800;
      scores.push({drift, score: read(drift, true)});
    }
    scores.sort((a,b) => b.score - a.score);
    for (let i = 0; i < 3; i++) {
      const data = read(scores[i].drift, false);
      if (data) return data;
    }
    return null;
  }

  class Decoder {
    constructor(onFrame) {
      if (typeof onFrame !== 'function') throw new TypeError('Expected frame callback');
      this.onFrame = onFrame;
      this.samples = new Float32Array(length * 2);
      this.used = this.scan = 0;
    }

    push(chunk) {
      const x = this.samples;
      for (let off = 0; off < chunk.length;) {
        const count = Math.min(x.length - this.used, chunk.length - off);
        x.set(chunk.subarray(off, off+count), this.used);
        this.used += count;
        off += count;
        while (this.scan + symbols*T + H/2 <= this.used) {
          const at = this.scan;
          this.scan += H/2;
          if (!candidate(x, at)) continue;
          const found = lock(x, at);
          if (!found) continue;
          const frame = demodulate(x, this.used, found);
          // Skip the detected preamble even on a failed checksum. Leave
          // margin before the next frame to accommodate a faster audio clock.
          this.scan = found.start + (frame ? symbols-3 : sync.length-1)*T;
          if (frame) this.onFrame(frame);
        }
        if (this.scan >= length/2 || this.used === x.length) {
          x.copyWithin(0, this.scan, this.used);
          this.used -= this.scan;
          this.scan = 0;
        }
      }
    }
  }

  const api = { rate, encode, Decoder };
  root.Modem = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
