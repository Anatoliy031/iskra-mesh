'use strict';
// Mock GATT tests. No radio, chooser, permissions or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require.resolve('../web/browserble.js'), 'utf8');
const uuid = n => '27312c8' + n + '-1427-467c-866b-1e85a8e8ed76';
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  const events = [], writes = [], ops = [], navigator = {};
  const context = {navigator, TextDecoder, TextEncoder, setTimeout, clearTimeout, Uint8Array};
  vm.runInNewContext(source, context);
  const api = new context.BrowserBLE(event => events.push(event));
  const tx = new EventTarget(), device = new EventTarget();
  function notify(values) {
    const raw = Uint8Array.of(0x55, ...values, 0x55);
    tx.value = new DataView(raw.buffer, 1, raw.length-2);
    tx.dispatchEvent(new Event('characteristicvaluechanged'));
  }
  tx.startNotifications = async () => { ops.push('subscribe'); notify([0xc0, 72]); };
  let busy = false;
  const rx = {
    async writeValueWithResponse(fragment) {
      if (busy) throw Error('concurrent GATT writes');
      busy = true;
      writes.push(fragment.slice());
      await Promise.resolve();
      busy = false;
    }
  };
  const service = {
    async getCharacteristic(id) {
      ops.push(id);
      if (id === uuid(1)) return rx;
      if (id === uuid(2)) return tx;
      throw Error('unknown characteristic');
    }
  };
  device.gatt = {
    async connect() { ops.push('connect'); return this; },
    disconnect() { ops.push('disconnect'); },
    async getPrimaryService(id) { ops.push(id); return service; }
  };
  navigator.bluetooth = {
    async requestDevice(opt) { ops.push(JSON.stringify(opt)); return device; }
  };
  return {api, events, writes, ops, device, notify, navigator, rx};
}

test('chooser filter, early hello, queued writes, UTF-8 fragmentation and sequence wraps', async () => {
  const {api, events, writes, ops, notify} = setup();
  assert.equal(await api.connect(), true);
  assert.deepEqual(ops, [JSON.stringify({filters:[{services:[uuid(0)]}]}),
    'connect', uuid(0), uuid(1), uuid(2), 'subscribe']);
  assert.deepEqual(events.map(e => e.type), ['up','data']);
  assert.equal(events[1].data, 'H');
  const peer = events[0].peer;
  assert.match(peer, /^ble:web/);
  const large = 'A'.repeat(18) + '🌐' + 'a'.repeat(4074);
  assert.equal(api.send('wrong', 'x'), false);
  assert.equal(api.send(peer, large + 'z'), false);
  assert.equal(api.send(peer, large), true);
  assert.equal(api.send(peer, 'OK'), true);
  await flush();
  assert.equal(writes.length, 217);
  assert.equal(writes[0][0], 128);
  assert.equal(writes[64][0], 0);
  assert.equal(writes[215][0], 64 | (215 & 63));
  assert.deepEqual([...writes[216]], [0xc0,79,75]);
  for (const w of writes) {
    assert.ok(w.length <= 20);
    notify(w);
  }
  assert.deepEqual(events.filter(e => e.type === 'data').map(e => e.data), ['H',large,'OK']);
  api.stop();
  api.stop();
  assert.equal(events.filter(e => e.type === 'down').length, 1);
  assert.equal(api.send(peer, 'x'), false);
});

test('reject invalid fragments, accept full native notification, discard stale events', async () => {
  const {api, events, notify, device} = setup();
  await api.connect();
  notify([128,65]);
  notify([66,66]); // missing fragment
  notify([65,67]); // orphan
  notify([192,255]); // malformed UTF-8
  notify([192,...new Uint8Array(509)]); // oversized ATT notification
  for (let i=0; i<9; i++) notify([i === 0 ? 128 : i,...new Uint8Array(508)]);
  notify([64|9,65]); // orphan after overflow
  notify([192,...new Uint8Array(508).fill(65)]);
  assert.deepEqual(events.filter(e => e.type === 'data').map(e => e.data), ['H','A'.repeat(508)]);
  device.dispatchEvent(new Event('gattserverdisconnected'));
  const count = events.length;
  notify([192,65]);
  assert.equal(events.length, count);
  assert.equal(events.filter(e => e.type === 'down').length, 1);
  assert.equal(await api.connect(), true);
  assert.equal(events.filter(e => e.type === 'up').length, 2);
  assert.notEqual(events.at(-1).peer, events[0].peer);
  api.stop();
});

test('no hardware support, chooser cancellation, stop during chooser', async () => {
  const {api, events, navigator, device, ops} = setup();
  delete navigator.bluetooth;
  assert.equal(await api.connect(), false);
  navigator.bluetooth = {requestDevice: async () => { throw {name:'NotFoundError'}; }};
  assert.equal(await api.connect(), false);
  let choose;
  navigator.bluetooth.requestDevice = () => new Promise(resolve => { choose=resolve; });
  const result = api.connect();
  api.stop();
  choose(device);
  assert.equal(await result, false);
  assert.deepEqual(events.map(e => e.type), ['status','status']);
  assert.deepEqual(ops, []);
});

test('write failure disconnects once and discards queued fragments', async () => {
  const {api, events, rx} = setup();
  let attempts = 0;
  rx.writeValueWithResponse = async () => { attempts++; throw Error('lost'); };
  await api.connect();
  api.send(events[0].peer, 'a'.repeat(1024));
  api.send(events[0].peer, 'b');
  await flush();
  assert.equal(attempts, 1);
  assert.deepEqual(events.map(e => e.type), ['up','data','down','status']);
});
