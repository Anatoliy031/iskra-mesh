// Synthetic bridge input only. Physical audio, WebKit and AVFoundation need an iPhone.
const Sound = require('../../web/sound.js');
const Iskra = require('../../web/protocol.js');
const Modem = require('../../web/modem.js');
const assert = require('node:assert/strict');

for (const rate of [44100, 48000]) {
  const storage = { getItem: () => null, setItem: () => {} };
  const sender = new Iskra.Chat(storage), recipient = new Iskra.Chat(storage);
  const code = Iskra.invite();
  sender.pair(code, 0);
  recipient.pair(code, 1);
  const sent = sender.send('Проверка звука на телефонах');
  const signal = Sound.samples(sent.wire);
  let received, events = 0;
  const collector = new Iskra.Collector();
  const input = new Sound.Input(frame => {
    const packet = collector.push(frame);
    if (packet?.wire) received = recipient.receive(packet.wire);
  });
  const lead = 451, step = Modem.rate / rate;
  const end = rate + Math.ceil(signal.length / step);
  const sizes = [2048, 4410, 4800, 2048, 512];
  let sample = 0;
  while (sample < end) {
    // Simulate playback with a fractional sample clock and varying tap lengths.
    const count = Math.min(end - sample, sizes[events % sizes.length], Math.floor(rate / 10));
    const pcm = Buffer.alloc(count * 2);
    for (let i = 0; i < count; i++, sample++) {
      const t = (sample - lead) * step, k = Math.floor(t), f = t - k;
      const v = ((signal[k] || 0) * (1 - f) + (signal[k + 1] || 0) * f) * 0.38;
      pcm.writeInt16LE(Math.round(Math.min(1, Math.max(-1, v)) * 32767), i * 2);
    }
    const event = JSON.parse(JSON.stringify({ type: 'pcm', data: pcm.toString('base64'), rate }));
    const bytes = Buffer.from(event.data, 'base64');
    const floats = Float32Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, count), x => x / 32768);
    input.push(floats, event.rate);
    events++;
  }
  assert.equal(received.text, sent.text);
  assert.equal(sender.receive(received.wire).ack, true);
  console.log('PCM16 bridge simulation passed', { rate, events });
}
