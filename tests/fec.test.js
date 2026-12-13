'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const Fec = require('../web/fec.js');

function randomSource(seed) {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
}

function shuffle(items, random) {
  const shuffled = items.slice();
  for (let i = shuffled.length - 1; i > 0; --i) {
    const j = random() % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function indexed(shards) {
  return shards.map((row, i) => [i, row]);
}

test('loads as a browser script and exposes the same API as CommonJS', () => {
  assert.equal(globalThis.Fec, Fec);
  const scope = {};
  runInNewContext(readFileSync(require.resolve('../web/fec.js'), 'utf8'), scope);
  assert.deepEqual(Object.keys(scope.Fec).sort(), ['recover', 'split']);
  const data = runInNewContext('new Uint8Array([5,6,7])', scope);
  const rows = scope.Fec.split(data, 2, 4);
  assert.deepEqual(Array.from(scope.Fec.recover([[2,rows[2]], [3,rows[3]]], 2)), [5,6,7,0]);
});

test('first rows are systematic, padded and independent of input and output buffers', () => {
  const input = Buffer.from([8, 41, 5, 0, 0]);
  const rows = Fec.split(input, 3, 5);
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.ok(row instanceof Uint8Array);
    assert.equal(row.length, 3);
  }
  input.fill(0);
  assert.deepEqual(Array.from(rows[0]), [8, 41, 5]);
  assert.deepEqual(Array.from(rows[1]), [0, 0, 0]);
  const reconstructed = Fec.recover(indexed(rows), 2);
  assert.deepEqual(Array.from(reconstructed), [8, 41, 5, 0, 0, 0]);
  reconstructed.fill(0);
  assert.equal(rows[0][0], 8);
  assert.equal(rows[0].buffer === rows[1].buffer, false);
});

test('all subsets, including insufficient subsets, for each dimension up to n=8', () => {
  const random = randomSource(1625);
  for (let n = 1; n <= 8; ++n) {
    for (let k = 1; k <= n; ++k) {
      const size = 7;
      const data = Uint8Array.from({ length: k * size - (n % size) }, () => random());
      const padded = new Uint8Array(k * size);
      padded.set(data);
      const rows = indexed(Fec.split(data, size, n));
      for (let mask = 0; mask < (1 << n); ++mask) {
        const picked = shuffle(rows.filter(([i]) => mask & (1 << i)), random);
        if (picked.length < k) assert.throws(() => Fec.recover(picked, k), /Insufficient/);
        else assert.deepEqual(Fec.recover(picked, k), padded, 'n=' + n + ' k=' + k + ' mask=' + mask);
      }
    }
  }
});

// Slow independent reference: multiply bits then reduce, and evaluate a known
// polynomial by Horner's rule. This checks compatibility, beyond a round-trip.
function multiply(a, b) {
  let product = 0;
  for (let bit = 0; bit < 8; ++bit) if ((b >> bit) & 1) product ^= a << bit;
  for (let bit = 14; bit >= 8; --bit) if ((product >> bit) & 1) product ^= 0x11d << (bit - 8);
  return product;
}

test('all 255 evaluation points agree with direct polynomial evaluation in GF(256)', () => {
  const random = randomSource(999);
  const k = 100;
  const size = 16;
  const polys = Array.from({ length: size }, () => Uint8Array.from({ length: k }, () => random()));
  polys[0].fill(0); // zero polynomial
  polys[1].fill(0); polys[1][k-2] = 1; // identity function
  const expected = Array.from({ length: 255 }, (_, index) =>
    Uint8Array.from(polys, coefficients =>
      coefficients.reduce((y, c) => multiply(y, index + 1) ^ c, 0)));
  const input = new Uint8Array(k * size);
  for (let i = 0; i < k; ++i) input.set(expected[i], i * size);
  assert.deepEqual(Fec.split(input, size, 255), expected);
  assert.deepEqual(Fec.recover(indexed(expected).slice(-k), k), input);
});

test('100-out-of-255 decoding at 16, 24 and 32 bytes across erasures and repeated frames', () => {
  const random = randomSource(0xa6c9342);
  for (const size of [16, 24, 32]) {
    const k = 100;
    const input = Uint8Array.from({ length: k * size - 5 }, () => random());
    const padded = new Uint8Array(k * size);
    padded.set(input);
    const entries = indexed(Fec.split(input, size, 255));
    assert.deepEqual(Fec.recover(entries.slice(-k).reverse(), k), padded);
    assert.deepEqual(Fec.recover(entries.slice(0, k), k), padded);
    assert.deepEqual(Fec.recover(entries, k), padded);
    for (let trial = 0; trial < 30; ++trial) {
      const survivors = shuffle(entries, random).slice(0, k);
      const repeated = survivors.slice(4, 25).map(([i, row]) => [i, row.slice()]);
      assert.deepEqual(Fec.recover(shuffle([...survivors, ...repeated], random), k), padded);
    }
    assert.throws(() => Fec.recover(entries.slice(-99), k), /Insufficient/);
  }
});

test('k=1 repeats one data row and handles the maximum shard index', () => {
  const rows = Fec.split(new Uint8Array([0,255,1,128]), 4, 255);
  for (const row of rows) assert.deepEqual(row, rows[0]);
  assert.deepEqual(Fec.recover([[254, rows[254]]], 1), rows[0]);
  assert.throws(() => Fec.recover([[254, rows[254]], [254, rows[254]]], 2), /Insufficient/);
});

test('conflicting duplicate or surplus data fails closed', () => {
  const entries = indexed(Fec.split(new Uint8Array([1,2,3,4,5]), 2, 8));
  assert.throws(() => Fec.recover([...entries, [7, new Uint8Array([0,0])]], 3), /Conflicting/);
  entries[7][1][0] ^= 0x80;
  assert.throws(() => Fec.recover(entries, 3), /Inconsistent/);
  assert.throws(() => Fec.recover(entries.slice(-4), 3), /Inconsistent/);
});

test('invalid inputs never silently truncate data or wrap shard indices', () => {
  const bytes = new Uint8Array([3,5]);
  for (const invalid of [-1, 0, 1.1, null, NaN, Infinity, '2', undefined]) {
    assert.throws(() => Fec.split(bytes, invalid, 4));
    assert.throws(() => Fec.split(bytes, 1, invalid));
    assert.throws(() => Fec.recover([[0, bytes]], invalid));
  }
  assert.throws(() => Fec.split(new Uint8Array(0), 16, 1));
  assert.throws(() => Fec.split([1,2,3], 1, 4));
  assert.throws(() => Fec.split(bytes, 1, 1));
  assert.throws(() => Fec.split(bytes, 1, 256));
  assert.throws(() => Fec.split(new Uint8Array(101), 1, 101));
  assert.throws(() => Fec.recover([], 101), RangeError);
  for (const index of [-1, 255, 0.1, '1', null, NaN]) {
    assert.throws(() => Fec.recover([[index, bytes]], 1));
  }
  for (const entries of [null, [], [null], [[0]], [[0, bytes, 2]], [[0, [1]]],
    [[0, new Uint8Array(0)]], [[0, bytes], [1, bytes.slice(1)]]]) {
    assert.throws(() => Fec.recover(entries, 1));
  }
});
