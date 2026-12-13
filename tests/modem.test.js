'use strict';
// Run with node tests/modem.test.js. No hardware and no network access required.
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const M = require('../web/modem.js');
assert.equal(globalThis.Modem, M);
assert.equal(M.rate, 12000);
assert.throws(() => M.encode(new Uint8Array(39)), TypeError);
assert.throws(() => M.encode(new Uint8Array(41)), TypeError);

let state = 0x1234;
function random() {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return (state + 0.5) / 4294967296;
}
const frame = () => Uint8Array.from({length:40}, () => random()*256);
const gaussian = () => Math.sqrt(-2*Math.log(random())) * Math.sin(2*Math.PI*random());

function concat(...arrays) {
  const x = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
  let p = 0;
  for (const a of arrays) { x.set(a, p); p += a.length; }
  return x;
}

function decode(x, mode = 'chunks') {
  const packets = [];
  const dec = new M.Decoder(packet => packets.push(packet));
  if (mode === 'whole') dec.push(x);
  else for (let i = 0; i < x.length;) {
    const n = mode === 'single' ? 1 : 1 + Math.floor(random()*512);
    dec.push(x.subarray(i, i + n));
    i += n;
  }
  return packets;
}

// Shift the whole signal by a constant additive frequency, independently of
// sample-clock drift. The quadrature component uses a 63-tap Hilbert filter.
function offset(x, df) {
  const y = new Float32Array(x.length), h = [];
  for (let i = 1; i < 32; i += 2)
    h.push(2/(Math.PI*i) * (0.54 + 0.46*Math.cos(i*Math.PI/32)));
  for (let j = 0; j < x.length; j++) {
    let v = 0;
    for (let i = 1; i < 32; i += 2)
      v += h[i >> 1] * ((x[j-i] || 0) - (x[j+i] || 0));
    const phase = 2*Math.PI*df*j/M.rate;
    y[j] = x[j]*Math.cos(phase) - v*Math.sin(phase);
  }
  return y;
}

function channel(x, snr, drift, df) {
  if (df) x = offset(x, df);
  const prefix = 10000 + Math.floor(random()*30000);
  // SNR relative to nominal active symbol RMS. White noise over the full
  // 0..6 kHz Nyquist band. Drift is fractional change in signal duration.
  const rms = Math.pow(10, -snr/20) * 0.85/Math.sqrt(2);
  const y = new Float32Array(Math.round(x.length*(1+drift)) + prefix);
  for (let i = 0; i < y.length; i++) {
    const t = (i-prefix)/(1+drift), j = Math.floor(t), f = t-j;
    const signal = (1-f)*(x[j] || 0) + f*(x[j+1] || 0);
    y[i] = 0.08*(signal + rms*gaussian());
  }
  return y;
}

const data = Array.from({length:64}, frame);
data[0].fill(0);
data[1].fill(255);
const clean = data.map(M.encode), stream = concat(...clean);
assert.equal(clean[0].length, 19200);
assert.ok(clean[0].every(t => Math.abs(t) <= 1));
assert.deepEqual(decode(clean[0], 'single'), [data[0]]);
assert.deepEqual(decode(stream, 'whole'), data);
assert.deepEqual(decode(stream), data);
assert.deepEqual(decode(new Float32Array(2*M.rate)), []);
const noise = Float32Array.from({length:60*M.rate}, (_, i) =>
  0.07*gaussian() + 0.05*Math.sin(2*Math.PI*1000*i/M.rate));
const noiseStart = performance.now();
assert.deepEqual(decode(noise), []);
console.log('60s noise + continuous tone, decoder ms:', (performance.now()-noiseStart).toFixed(1));
assert.deepEqual(decode(concat(noise, clean[2])), [data[2]]);

// Blank four entire code bytes (8 consecutive tones). A longer dropout
// must reject this damaged packet and recover the next one.
const first = 96 + 12*168;
const faded = clean[4].slice();
faded.fill(0, first, first + 8*168);
assert.deepEqual(decode(faded), [data[4]]);
faded.fill(0, first, first + 30*168);
assert.deepEqual(decode(concat(faded, clean[5])), [data[5]]);
for (let i = 0; i < 20; i++) {
  const damaged = clean[i].slice();
  for (const pos of [0, i+1, 41, 49]) {
    const start = first + pos*336;
    damaged.set(clean[i+1].subarray(start, start+336), start);
  }
  assert.deepEqual(decode(damaged), [data[i]]);
}

for (const [snr, drift, df, minimum] of [
  [-6, 0, 0, 62],
  [-3, +0.01, +35, 62],
  [-3, -0.01, -35, 62],
  [0, 0, +60, 62],
  [0, 0, -60, 62],
  [-8, 0, 0, 35],
  [-10, 0, 0, 0]
]) {
  const x = channel(stream, snr, drift, df);
  const start = performance.now(), decoded = decode(x);
  const ms = (performance.now()-start)/data.length;
  let previous = -1;
  for (const packet of decoded) {
    const index = data.findIndex(row => row.every((v,p) => packet[p] === v));
    assert.ok(index > previous, 'false, reordered or duplicate frame');
    previous = index;
  }
  console.log(snr+'dB', (drift*100)+'%', df+'Hz', decoded.length+'/'+data.length,
    'decoder ms/frame:', ms.toFixed(2));
  assert.ok(decoded.length >= minimum);
}
console.log('Audio modem checks passed');
