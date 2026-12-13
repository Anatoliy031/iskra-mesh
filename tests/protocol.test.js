'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Chat, Link, invite, normalize, frames, Collector, MAX, enc } = require('../web/protocol.js');
const Modem = require('../web/modem.js');

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
}

function phone(code, side) {
  const chat = new Chat(storage());
  chat.pair(code, side);
  return chat;
}

function pair() {
  const code = invite();
  return [phone(code, 0), phone(code, 1)];
}

function changedWire(wire, index) {
  const data = Buffer.from(wire.slice(4), 'base64url');
  data[index] ^= 128;
  return 'IM1.' + data.toString('base64url');
}

// Native transports may signal connection in a different order at each end.
// Keep all emitted messages in a queue so tests control loss and ordering.
function radio([a, b] = pair()) {
  const pending = [], events = [[], []], onChange = [null, null];
  const peers = ['ble:A', 'ble:B'];
  const links = [a,b].map((chat, from) => new Link(chat, (peer, data) => {
    assert.equal(peer, peers[1-from]);
    assert.ok(Buffer.byteLength(data) <= 800);
    pending.push({from, data});
  }, result => events[from].push(result), () => onChange[from]?.()));

  function up(i) { links[i].up(peers[1-i]); }
  function down(i) { links[i].down(peers[1-i]); }
  function deliver({from, data}) { links[1-from].data(peers[from], data); }
  function flush(reversed = false) {
    for (let count = 0; pending.length; count++) {
      assert.ok(count < 100, 'handshake or receipt loop');
      const frame = reversed ? pending.pop() : pending.shift();
      deliver(frame);
    }
  }
  function connect() {
    up(0); up(1); flush();
    assert.ok(links.every(link => link.ready));
  }
  return {a, b, links, events, pending, onChange, up, down, deliver, flush, connect};
}

test('pair code normalizes human input, checks transcription errors and maintains opposite roles', () => {
  const code = invite();
  assert.match(code, /^I1(-[0-9A-HJKMNP-TV-Z]{4}){7}$/);
  assert.notEqual(code, invite());
  assert.equal(normalize('  ' + code.toLowerCase().replaceAll('-', ' \n ') + ' '), code);
  const a = phone(code.toLowerCase(), 0), b = phone(code, 1);
  assert.equal(a.mark, b.mark);
  assert.equal(a.s.code, b.s.code);
  assert.throws(() => a.pair(invite(), 0));
  assert.throws(() => phone(code, 2));
  for (const bad of [code.slice(0, -1), code + 'A', code.slice(0,-1) + (code.endsWith('0') ? '1' : '0'),
    '', null, {}, 'I1-OOOO-OOOO-OOOO-OOOO-OOOO-OOOO-OOOO']) assert.throws(() => normalize(bad));
});

test('one packet accepts exactly 480 UTF-8 bytes for ASCII, Cyrillic and emoji', () => {
  assert.equal(MAX, 480);
  const [a,b] = pair();
  for (const text of ['A'.repeat(480), 'Ж'.repeat(240), '🌐'.repeat(120)]) {
    assert.equal(enc(text).length, MAX);
    const m = a.send(text);
    assert.equal(Buffer.from(m.wire.slice(4), 'base64url').length, 513);
    assert.equal(b.receive(m.wire).text, text);
    assert.throws(() => a.send(text + '!'));
  }
  for (const text of ['', ' \t\n ', 'x'.repeat(481)]) assert.throws(() => a.send(text));
  assert.equal(a.send('  привет\nмир  ').text, 'привет\nмир');
  assert.equal(a.s.messages.length, 4);
});

test('independent nonces, direction binding, wrong pairs, malformed and tampered packets', () => {
  const [a,b] = pair();
  const c = phone(invite(), 1);
  const text = 'Не передавать открытым текстом';
  const m = a.send(text), repeated = a.send(text);
  assert.notEqual(m.id, repeated.id);
  assert.notEqual(m.wire, repeated.wire);
  assert.ok(!m.wire.includes(a.s.code) && !m.wire.includes(text));
  assert.throws(() => a.receive(m.wire));
  assert.throws(() => c.receive(m.wire));
  for (const data of [null, 2, {}, '', 'IM1.', 'IM1.!!!', 'IM1.' + 'A'.repeat(901),
    'IM1.' + 'A'.repeat(740), m.wire + '=', changedWire(m.wire,0),
    changedWire(m.wire,21), changedWire(m.wire,33)]) assert.throws(() => b.receive(data));
  assert.equal(b.s.messages.length, 0);
  const r = b.receive(m.wire);
  assert.throws(() => a.receive(changedWire(r.wire, 33)));
  assert.throws(() => b.receive(r.wire));
  assert.throws(() => phone(a.s.code,0).receive(r.wire)); // missing original
  assert.ok(!a.s.messages[0].done);
  assert.ok(a.receive(r.wire).ack);
  assert.ok(a.s.messages[0].done);
  assert.ok(!a.s.messages[1].done);
});

test('offline reopen, idempotent imports and receipts outlive both peers restarting', () => {
  let [a,b] = pair();
  const m = a.send('Переход у ручья');
  const r = b.receive(m.wire);
  a = new Chat(a.store); b = new Chat(b.store);
  assert.equal(a.mark, b.mark);
  assert.equal(a.s.messages[0].wire, m.wire);
  assert.equal(b.s.messages[0].text, m.text);
  const again = b.receive(m.wire);
  assert.equal(again.duplicate, true);
  assert.equal(again.wire, r.wire);
  assert.equal(b.s.messages.length, 1);
  assert.deepEqual(a.receive(again.wire), {ack:true,duplicate:false});
  a = new Chat(a.store);
  assert.deepEqual(a.receive(again.wire), {ack:true,duplicate:true});
  assert.equal(a.s.messages.length, 1);
  assert.equal(a.s.messages[0].done, true);
  a.commit(null);
  assert.equal(new Chat(a.store).s, null);
});

test('failed persistence never acknowledges an unstored message', () => {
  const [a,b] = pair();
  const message = a.send('Отметка');
  const write = b.store.setItem;
  b.store.setItem = () => { throw Error('quota'); };
  assert.throws(() => b.receive(message.wire));
  assert.deepEqual(b.s.messages, []);
  b.store.setItem = write;
  const r = b.receive(message.wire);
  assert.equal(r.text, message.text);
  assert.deepEqual(a.receive(r.wire), {ack:true,duplicate:false});
});

test('BLE handshakes converge with either peer first, dropped greetings and reversed delivery', () => {
  for (const first of [0,1]) {
    for (const reversed of [false,true]) {
      const net = radio();
      net.up(first);
      net.flush(); // the other endpoint is not listening yet
      assert.ok(!net.links[first].ready);
      net.up(1-first);
      net.flush(reversed);
      assert.ok(net.links.every(link => link.ready));
      for (const link of net.links) link.tick();
      assert.equal(net.pending.length, 0);
      net.down(first);
      assert.equal(net.links[first].ready, false);
      assert.equal(net.links[first].send('offline'), false);
    }
  }
  const net = radio();
  net.up(0); net.up(1);
  net.pending.length = 0;
  net.links.forEach(link => link.tick());
  net.flush();
  assert.ok(net.links.every(link => link.ready));
});

test('wrong pair or same side never authenticates, even after retries', () => {
  const code = invite();
  for (const other of [phone(invite(),1), phone(code,0)]) {
    const net = radio([phone(code,0), other]);
    net.up(0); net.up(1);
    net.flush();
    for (let i=0; i<3; ++i) {
      net.links.forEach(link => link.tick());
      net.flush();
    }
    assert.ok(net.links.every(link => !link.ready));
    assert.equal(net.links[0].send(net.a.send('private').wire), false);
    assert.equal(net.pending.length, 0);
    assert.deepEqual(net.b.s.messages, []);
  }
});

test('fresh challenge rejects a replayed proof, malformed frames and unsolicited traffic', () => {
  const net = radio();
  net.up(0); net.up(1);
  const challenge = net.pending.shift();
  net.deliver(challenge);
  const proof = net.pending.find(f => f.from === 1 && f.data.startsWith('P'));
  assert.ok(proof);
  net.flush();
  net.down(0); net.down(1);
  net.up(0);
  assert.notEqual(net.pending[0].data, challenge.data);
  net.deliver(proof);
  const wire = net.b.send('Задержанный сигнал').wire;
  for (const data of [null, {}, 5, 'P', 'H!', 'H' + '!'.repeat(22), 'D' + wire, 'Q'.repeat(801)]) {
    net.deliver({from:1,data});
  }
  assert.equal(net.links[0].ready, false);
  assert.deepEqual(net.a.s.messages, []);
  net.down(0);
  net.pending.length = 0;
  net.connect();
  assert.deepEqual(net.a.s.messages, []);
});

test('BLE delivers, acknowledges, tolerates duplicate replays and reports authentication failure', () => {
  const net = radio();
  net.connect();
  const m = net.a.send('И'.repeat(240));
  assert.equal(net.links[0].send(m.wire), true);
  const frame = net.pending.shift();
  net.deliver(frame);
  assert.ok(!net.a.s.messages[0].done);
  assert.equal(net.b.s.messages[0].text, m.text);
  assert.equal(net.pending.length, 1);
  net.pending.length = 0; // lose the receipt, then retransmit the message
  net.deliver(frame);
  net.flush();
  assert.equal(net.b.s.messages.length, 1);
  assert.equal(net.events[1][1].duplicate, true);
  assert.equal(net.events[0][0].ack, true);
  assert.equal(net.a.s.messages[0].done, true);
  net.deliver({from:0,data:'D'+changedWire(m.wire,12)});
  assert.ok(net.events[1].at(-1).error);
  assert.equal(net.b.s.messages.length, 1);
  assert.equal(net.pending.length, 0);
  const response = net.b.send('Вижу');
  assert.equal(net.links[1].send(response.wire),true);
  net.flush();
  assert.equal(net.a.s.messages.at(-1).text, response.text);
  assert.equal(net.b.s.messages.at(-1).done, true);
});

test('a send on the first ready callback survives asymmetric handshake completion', () => {
  for (const first of [0,1]) {
    const net = radio();
    const [sender, recipient] = first === 0 ? [net.b,net.a] : [net.a,net.b];
    const m = sender.send('Первое сообщение');
    let sent = false;
    net.onChange[1-first] = () => {
      const link = net.links[1-first];
      if (!sent && link.ready) sent = link.send(m.wire);
    };
    net.up(first);
    net.flush(); // first H lost
    net.up(1-first);
    net.flush();
    assert.equal(sent,true);
    assert.equal(recipient.s.messages.length,1);
    assert.equal(recipient.s.messages[0].text,m.text);
    assert.equal(sender.s.messages[0].done,true);
  }
});

test('40-byte shards at every length boundary recover in arbitrary order with erasures and repeats', () => {
  const [a,b] = pair();
  for (let len=1; len<=MAX; ++len) {
    if (len !== 1 && len !== MAX && (len+33)%31 > 1) continue;
    const m = a.send('x'.repeat(len));
    const shards = frames(m.wire);
    const k = Math.ceil((len+33)/31);
    assert.equal(shards.length, k + Math.ceil(k/2));
    assert.ok(shards.every((row,i) => row.length === 40 && row[8] === i));
    const collector = new Collector();
    const surviving = shards.slice(-k).reverse();
    const first = collector.push(surviving[0]);
    assert.equal(first.have,1);
    let status;
    for (const row of surviving) status = collector.push(row);
    assert.equal(status.have,k);
    assert.equal(status.wire, m.wire);
    assert.equal(b.receive(status.wire).text, m.text);
  }
});

test('collector separates interleaved streams, bounds memory and rejects damaged frames', () => {
  const [a] = pair();
  const m1 = a.send('Возвращаюсь'), m2 = a.send('Good');
  const first = frames(m1.wire), second = frames(m2.wire);
  const collector = new Collector();
  assert.equal(collector.push(first[0]).have,1);
  assert.equal(collector.push(second[2]).have,1);
  assert.equal(collector.push(first[2]).wire,m1.wire);
  assert.equal(collector.push(second[1]).wire,m2.wire);
  const corrupted = first[0].slice();
  corrupted[15] ^= 1;
  collector.push(corrupted);
  assert.throws(() => collector.push(first[1]));
  collector.push(first[0]);
  assert.equal(collector.push(first[1]).wire,m1.wire);
  const invalid = first[0].slice();
  invalid[8] = 255;
  for (const data of [null, 'text', new Uint8Array(39), new Uint8Array(40), invalid]) {
    assert.equal(collector.push(data), null);
  }
  for (let i=0; i<20; ++i) collector.push(frames(a.send('A').wire)[0]);
  assert.ok(collector.bins.size <= 8);
});

test('full 480-byte packet and its receipt survive PCM playback with missing audio frames', () => {
  const [a,b] = pair();
  function playback(wire, expectedCount) {
    const shards = frames(wire);
    assert.equal(shards.length, expectedCount);
    const collector = new Collector();
    let result;
    const decoder = new Modem.Decoder(frame => {
      const status = collector.push(frame);
      if (status?.wire) result = status.wire;
    });
    // Keep only the last k frames, discard the first n-k including the header rows.
    const k = Math.ceil(Buffer.from(wire.slice(4),'base64url').length/31);
    for (const frame of shards.slice(-k)) {
      const samples = Modem.encode(frame);
      for (let i=0; i<samples.length; i+=317) decoder.push(samples.subarray(i,i+317));
    }
    decoder.push(new Float32Array(1200));
    assert.equal(result,wire);
    return result;
  }
  const m = a.send('С'.repeat(240));
  const result = b.receive(playback(m.wire,26));
  assert.equal(result.text,m.text);
  assert.equal(a.receive(playback(result.wire,3)).ack,true);
  assert.equal(a.s.messages[0].done,true);
});

test('multipart grouping preserves UTF-8 characters, interleaving and status across restarts', () => {
  let [a,b] = pair();
  const firstText = 'a'.repeat(463) + '🌍' + ' Первая строка\nВторая строка  '.repeat(60) + 'конец';
  const secondText = '🏳️‍🌈'.repeat(71);
  const first = a.compose(firstText);
  const second = a.compose(secondText);
  assert.ok(first.length > 4 && second.length > 1);
  assert.notEqual(first[0].group, second[0].group);
  assert.ok(first.every(m => m.total === first.length && enc(m.text).length <= 464));
  assert.equal(first[0].text.length, 463);
  assert.equal(second.map(m => m.text).join(''),secondText);
  assert.deepEqual(a.timeline().map(row => row.text),[firstText,secondText]);

  const last = first.at(-1);
  const receipt = b.receive(last.wire);
  assert.equal(b.receive(last.wire).duplicate,true);
  for (const packet of second.slice().reverse()) a.receive(b.receive(packet.wire).wire);
  b = new Chat(b.store);
  assert.equal(b.timeline()[0].complete,false);
  assert.equal(b.timeline()[0].text,'');
  assert.equal(b.timeline()[1].text,secondText);
  for (const packet of first.slice(0,-1).reverse()) a.receive(b.receive(packet.wire).wire);
  assert.deepEqual(b.timeline().map(row => row.text),[firstText,secondText]);
  a = new Chat(a.store);
  assert.deepEqual(a.timeline().map(row => row.done),[false,true]);
  a.receive(receipt.wire);
  assert.deepEqual(a.timeline().map(row => row.done),[true,true]);
});

test('compose switches precisely at the byte limit and commits all parts atomically', () => {
  const [a,b] = pair();
  assert.throws(() => a.compose('  '));
  const text = 'я'.repeat(240);
  const single = a.compose(text);
  assert.equal(single.length,1);
  assert.equal(single[0].group,undefined);
  assert.equal(b.receive(single[0].wire).text,text);
  const multi = a.compose(text + '!');
  assert.equal(multi.length,2);
  assert.equal(multi[0].text + multi[1].text,text+'!');
  const before = new Chat(a.store).s;
  a.store.setItem = () => { throw Error('quota'); };
  assert.throws(() => a.compose('x'.repeat(2000)));
  assert.deepEqual(a.s,before);
  assert.deepEqual(new Chat(a.store).s,before);
});

test('a long text of over 100 parts is reassembled with one BLE receipt per unique part', () => {
  const net = radio();
  net.connect();
  const text = 'Связь на расстоянии. '.repeat(1300).trim();
  const messages = net.a.compose(text);
  assert.ok(messages.length > 100);
  for (const m of messages) {
    assert.equal(net.links[0].send(m.wire),true);
    net.flush();
  }
  assert.equal(net.a.timeline()[0].done,true);
  assert.equal(net.b.timeline()[0].text,text);
  assert.equal(net.events[0].length,messages.length);
  assert.ok(net.events[0].every(r => r.ack && !r.duplicate));
  assert.equal(new Chat(net.b.store).timeline()[0].text,text);
});
