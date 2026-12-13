// Web Bluetooth is central-only. The other end must advertise the Iskra
// service (BleLink.java / BleLink.swift). Iskra.Link authenticates the peer.
(function (root) {
  'use strict';
  const SERVICE = '27312c80-1427-467c-866b-1e85a8e8ed76';
  const RX = '27312c81-1427-467c-866b-1e85a8e8ed76';
  const TX = '27312c82-1427-467c-866b-1e85a8e8ed76';
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let serial = 0;

  class BrowserBLE {
    static get supported() {
      return !!(root.navigator && root.navigator.bluetooth && root.navigator.bluetooth.requestDevice);
    }

    constructor(event) {
      this.event = event;
      this.session = null;
    }

    // Call directly from a click. requestDevice requires transient user activation.
    async connect() {
      if (this.session) return this.session.online;
      const s = {
        peer: 'ble:web' + (++serial), online: false, early: [],
        queue: [], queued: 0, bytes: new Uint8Array(4096), pos: 0
      };
      this.session = s;
      if (!BrowserBLE.supported) {
        this.close(s, 'Web Bluetooth недоступен. Используйте совместимый браузер и защищённую страницу.');
        return false;
      }
      try {
        const device = await root.navigator.bluetooth.requestDevice({
          filters: [{services: [SERVICE]}]
        });
        if (this.session !== s) return false;
        s.device = device;
        s.lost = () => this.close(s, 'Соединение Bluetooth прервано');
        device.addEventListener('gattserverdisconnected', s.lost);
        s.timer = setTimeout(() => this.close(s, 'Истекло время подключения Bluetooth'), 20000);
        const gatt = await device.gatt.connect();
        if (this.session !== s) {
          // stop() can race an in-flight connection to the same device.
          if (!this.session || this.session.device !== device) gatt.disconnect();
          return false;
        }
        const service = await gatt.getPrimaryService(SERVICE);
        if (this.session !== s) return false;
        s.rx = await service.getCharacteristic(RX);
        if (this.session !== s) return false;
        s.tx = await service.getCharacteristic(TX);
        if (this.session !== s) return false;
        s.notify = event => this.receive(s, event.target.value);
        s.tx.addEventListener('characteristicvaluechanged', s.notify);
        await s.tx.startNotifications();
        if (this.session !== s) return false;
      } catch (e) {
        const cancelled = !s.device && e.name === 'NotFoundError';
        this.close(s, cancelled ? 'Устройство не выбрано' :
          'Не удалось подключиться. Включите Bluetooth и откройте «Искру» на втором телефоне.');
        return false;
      }
      clearTimeout(s.timer);
      s.online = true;
      this.event({type:'up', peer:s.peer});
      // A native peripheral may send its hello during subscription.
      for (const data of s.early) {
        if (this.session === s) this.event({type:'data', peer:s.peer, data});
      }
      s.early.length = 0;
      return this.session === s;
    }

    receive(s, view) {
      if (s !== this.session) return;
      if (!view || view.byteLength < 2 || view.byteLength > 509) {
        s.pos = 0;
        return;
      }
      const packet = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      const header = packet[0];
      if (header & 128) {
        s.expected = 0;
        s.pos = 0;
      } else if (!s.pos) return;
      if ((header & 63) !== s.expected || s.pos + packet.length - 1 > s.bytes.length) {
        s.pos = 0;
        return;
      }
      s.expected = (s.expected + 1) & 63;
      s.bytes.set(packet.subarray(1), s.pos);
      s.pos += packet.length - 1;
      if (!(header & 64)) return;
      const payload = s.bytes.subarray(0, s.pos);
      s.pos = 0;
      let data;
      try { data = decoder.decode(payload); } catch { return; }
      if (s.online) this.event({type:'data', peer:s.peer, data});
      else if (s.early.length < 4) s.early.push(data);
    }

    send(peer, data) {
      const s = this.session;
      if (!s || !s.online || s.peer !== peer || typeof data !== 'string' ||
          !data.length || data.length > 4096) return false;
      const bytes = encoder.encode(data);
      if (bytes.length > 4096 || s.queue.length >= 128 || s.queued + bytes.length > 32768) {
        this.event({type:'status', peer, data:'Bluetooth · превышен размер пакета или очереди'});
        return false;
      }
      s.queued += bytes.length;
      s.queue.push(bytes);
      if (s.queue.length === 1) this.write(s);
      return true;
    }

    async write(s) {
      // Web Bluetooth exposes no negotiated ATT MTU. Use the universal
      // 20-byte value size, reserving one byte for flags and sequence.
      try {
        while (s.queue.length) {
          const bytes = s.queue[0];
          for (let i = 0, seq = 0; i < bytes.length; i += 19, seq++) {
            if (this.session !== s) return;
            const part = bytes.subarray(i, i + 19);
            const packet = new Uint8Array(part.length + 1);
            packet[0] = (i === 0 ? 128 : 0) | (i + 19 >= bytes.length ? 64 : 0) | (seq & 63);
            packet.set(part, 1);
            if (s.rx.writeValueWithResponse) await s.rx.writeValueWithResponse(packet);
            else await s.rx.writeValue(packet);
          }
          s.queue.shift();
          s.queued -= bytes.length;
        }
      } catch {
        this.close(s, 'Передача Bluetooth прервана. Подключитесь снова.');
      }
    }

    close(s, message) {
      if (!s || s !== this.session) return;
      this.session = null;
      clearTimeout(s.timer);
      if (s.tx && s.notify) s.tx.removeEventListener('characteristicvaluechanged', s.notify);
      if (s.device) {
        s.device.removeEventListener('gattserverdisconnected', s.lost);
        try { s.device.gatt.disconnect(); } catch {}
      }
      if (s.online) this.event({type:'down', peer:s.peer});
      if (message) this.event({type:'status', peer:s.peer, data:message});
    }

    stop() {
      this.close(this.session);
    }
  }

  root.BrowserBLE = BrowserBLE;
  if (typeof module !== 'undefined' && module.exports) module.exports = BrowserBLE;
})(globalThis);
