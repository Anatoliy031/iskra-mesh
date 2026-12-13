/*
 * Iskra systematic Reed-Solomon erasure coding. For each byte offset the
 * first k values define a polynomial of degree < k at x = 1, ..., k.
 * Shard i contains evaluations at x = i+1. The receiver needs the original
 * length separately to remove padding and must check each frame's integrity.
 */
(function (root) {
  'use strict';

  // GF(2^8) modulo x^8+x^4+x^3+x^2+1, primitive element 2.
  // Repeat the powers to avoid reducing exponent sums in the hot loop.
  const exp = new Uint8Array(510);
  const log = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; ++i) {
    exp[i] = exp[i + 255] = x;
    log[x] = i;
    x <<= 1;
    if (x & 256) x ^= 0x11d;
  }

  function range(value, min, max, label) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(label + ' must be in ' + min + '..' + max);
    }
  }

  // Precompute the Lagrange denominators once for all output shards.
  // In characteristic 2 both addition and subtraction are XOR.
  function interpolator(points, shards, size) {
    const k = points.length;
    const denom = new Uint8Array(k);
    for (let j = 0; j < k; ++j) {
      let d = 0;
      for (let i = 0; i < k; ++i) {
        if (i !== j) d += log[points[j] ^ points[i]];
      }
      denom[j] = d % 255;
    }

    // Only call for x outside the interpolation set so every factor is nonzero.
    return function evaluate(x, result) {
      let product = 0;
      for (const point of points) product += log[x ^ point];
      for (let j = 0; j < k; ++j) {
        // log of L_j(x) = log of prod_i(x-x_i) / ((x-x_j)*denominator_j)
        const coefficient = (product + 255 - log[x ^ points[j]] - denom[j]) % 255;
        const row = shards[j];
        for (let i = 0; i < size; ++i) {
          if (row[i]) result[i] ^= exp[coefficient + log[row[i]]];
        }
      }
    };
  }

  function split(data, size, n) {
    if (!(data instanceof Uint8Array)) throw new TypeError('Expected Uint8Array data');
    range(size, 1, 0xffffffff, 'Shard size');
    const k = Math.ceil(data.length / size);
    range(k, 1, 100, 'Data shard count');
    range(n, k, 255, 'Total shard count');
    const shards = [];
    const points = [];
    for (let j = 0; j < k; ++j) {
      const row = new Uint8Array(size);
      row.set(data.subarray(j * size, (j + 1) * size));
      shards.push(row);
      points.push(j + 1);
    }
    if (k < n) {
      const evaluate = interpolator(points, shards, size);
      for (let j = k; j < n; ++j) {
        const row = new Uint8Array(size);
        evaluate(j + 1, row);
        shards.push(row);
      }
    }
    return shards;
  }

  function same(a, b) {
    for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) return false;
    return true;
  }

  function recover(entries, k) {
    range(k, 1, 100, 'Data shard count');
    if (!Array.isArray(entries)) throw new TypeError('Expected an array of shards');
    const unique = new Map();
    let size;
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new TypeError('Expected [index, bytes]');
      const [index, row] = entry;
      range(index, 0, 254, 'Shard index');
      if (!(row instanceof Uint8Array)) throw new TypeError('Expected Uint8Array shard');
      if (size === undefined) size = row.length;
      if (!size || row.length !== size) throw new RangeError('Inconsistent or empty shards');
      if (unique.has(index) && !same(unique.get(index), row)) throw new Error('Conflicting duplicate shard');
      unique.set(index, row);
    }
    if (unique.size < k) throw new Error('Insufficient unique shards');

    // Take all available data rows first, then as many parity rows as needed.
    const indices = [...unique.keys()].sort((a, b) => a - b);
    const basis = indices.slice(0, k);
    const result = new Uint8Array(k * size);
    const evaluate = interpolator(basis.map(i => i + 1), basis.map(i => unique.get(i)), size);
    for (let i = 0; i < k; ++i) {
      const row = result.subarray(i * size, (i + 1) * size);
      if (unique.has(i)) row.set(unique.get(i));
      else evaluate(i + 1, row);
    }

    // Any surplus rows must belong to the same polynomial. With exactly k
    // rows this consistency check is impossible, hence the frame checksum.
    if (indices.length > k) {
      const check = new Uint8Array(size);
      for (let i = k; i < indices.length; ++i) {
        check.fill(0);
        evaluate(indices[i] + 1, check);
        if (!same(check, unique.get(indices[i]))) throw new Error('Inconsistent shards');
      }
    }
    return result;
  }

  root.Fec = { split, recover };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Fec;
})(globalThis);
