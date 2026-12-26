// Published games only: joins the computer and the headset directly over WebRTC, using a 6-digit code.
// Both ends get an object that works like a WebSocket, so the rest of the code can't tell the difference.
// The code names a room on an MQTT server, where the two swap one offer and one answer. Pictures never go there.
const streamLink = (() => {
  const PIECE = 64 * 1024, store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const random = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, "0")).join("");
  const hash = s => { let a = 0xdeadbeef, b = 0x41c6ce57; for (const c of s) { a = Math.imul(a ^ c.codePointAt(0), 2654435761); b = Math.imul(b ^ c.codePointAt(0), 1597334677); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); }; // keeps games apart, not secret

  // The few parts of MQTT 3.1.1 needed to pass short messages. Reconnects by itself.
  function broker(url, topics, { onReady, onLost, onMessage }) {
    const utf8 = new TextEncoder(), text = s => { const b = utf8.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
    const packet = (type, body) => { const size = []; let n = body.length; do { size.push(n % 128 | (n > 127 ? 128 : 0)); n >>= 7; } while (n); return new Uint8Array([type, ...size, ...body]); };
    let ws, closed = false, ready = false, beat, again;
    function open() {
      let rest = [];
      ws = new WebSocket(url, "mqtt");
      ws.binaryType = "arraybuffer";
      const late = setTimeout(() => ws.close(), 10000);
      ws.onopen = () => ws.send(packet(0x10, [...text("MQTT"), 4, 2, 0, 60, ...text(`ws${random(8)}`)]));
      ws.onclose = () => { clearTimeout(late); clearInterval(beat); ready = false; if (!closed) { onLost?.(); again = setTimeout(open, 3000); } };
      ws.onmessage = e => {
        rest.push(...new Uint8Array(e.data));
        while (true) { // one message can hold several packets, or part of one
          let size = 0, i = 1;
          for (let shift = 0; ; shift += 7) { if (i >= rest.length) return; size |= (rest[i] & 127) << shift; if (rest[i++] < 128) break; }
          if (rest.length < i + size) return;
          const type = rest[0] >> 4, body = rest.slice(i, i + size);
          rest = rest.slice(i + size);
          if (type === 2) { if (body[1]) return ws.close(); ws.send(packet(0x82, [0, 1, ...topics.flatMap(t => [...text(t), 0])])); }
          else if (type === 9) { clearTimeout(late); ready = true; beat = setInterval(() => ws.send(new Uint8Array([0xc0, 0])), 30000); onReady?.(); }
          else if (type === 3) {
            const end = 2 + (body[0] << 8 | body[1]), read = (from, to) => new TextDecoder().decode(new Uint8Array(body.slice(from, to)));
            let m; try { m = JSON.parse(read(end)); } catch { continue; }
            if (m && !closed) onMessage(read(2, end), m);
          }
        }
      };
    }
    open();
    return { send(topic, m) { if (ready && ws.readyState === 1) ws.send(packet(0x30, [...text(topic), ...utf8.encode(JSON.stringify(m))])); }, close() { closed = true; clearTimeout(again); ws.close(); } };
  }

  // Strangers can use the same server, so only addresses on the local network are sent, and only those are accepted.
  // Someone elsewhere who guesses a code then has no way to reach either device.
  const local = sdp => String(sdp).split(/\r?\n/).filter(l => !l.startsWith("a=candidate:") || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[\w-]+\.local$)/.test(l.split(" ")[4])).join("\r\n");
  async function describe(pc, description) { // everything goes in one message, so wait for the addresses
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== "complete") await Promise.race([new Promise(r => setTimeout(r, 2000)), new Promise(r => pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && r()))]);
    return local(pc.localDescription.sdp);
  }

  class Link {
    readyState = 0; onopen = null; onclose = null; onmessage = null; onsound = null; cleanup = [];
    use(pc, main, sound) { // one channel for everything in order, and one for sound, where a late piece is useless
      const parts = [];
      main.binaryType = sound.binaryType = "arraybuffer";
      this.pc = pc; this.main = main; this.soundChannel = sound;
      main.onmessage = ({ data }) => {
        if (typeof data === "string") return this.onmessage?.({ data });
        parts.push(new Uint8Array(data, 1));
        if (!new Uint8Array(data)[0]) return; // more to come
        const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { whole.set(p, at); at += p.length; }
        parts.length = 0;
        this.onmessage?.({ data: whole.buffer });
      };
      sound.onmessage = ({ data }) => this.onsound?.(data);
      main.onclose = () => this.close("lost");
      const leave = () => pc.close(); // tells the other side right away
      addEventListener("pagehide", leave);
      this.cleanup.push(() => removeEventListener("pagehide", leave), () => pc.close());
    }
    opened() { this.readyState = 1; this.onopen?.(); }
    send(data) {
      if (this.main?.readyState !== "open") return;
      if (typeof data === "string") return this.main.send(data);
      for (let at = 0; at < data.length; at += PIECE - 1) {
        const piece = data.subarray(at, at + PIECE - 1), out = new Uint8Array(piece.length + 1);
        out[0] = at + piece.length >= data.length ? 1 : 0; out.set(piece, 1);
        this.main.send(out);
      }
    }
    sound(data) { if (this.soundChannel?.readyState === "open" && this.soundChannel.bufferedAmount < 100000) this.soundChannel.send(data); }
    close(reason = "closed") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      for (const f of this.cleanup.splice(0)) f();
      this.onclose?.({ code: 1000, reason });
    }
  }

  // The computer: shows a code and waits. A headset that was here before finds it through the remembered room instead.
  function host({ signal, app, fps, onState }) {
    const link = new Link(), code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0"), prefix = `webxr-stream/${hash(app)}/`;
    let known = store.get("webxr-stream-room");
    if (!known) store.set("webxr-stream-room", known = random(16));
    let current = null; // the headset being answered: { id, topic, pc, answer }
    const server = broker(signal, [prefix + code, prefix + known], {
      onReady: () => { if (!current) onState("waiting", code); },
      onLost: () => { if (!current) onState("offline"); },
      async onMessage(topic, m) {
        if (typeof m.offer !== "string" || typeof m.sdp !== "string") return;
        if (current) { if (current.id === m.offer && current.answer) server.send(topic, current.answer); return; }
        const mine = current = { id: m.offer }, pc = new RTCPeerConnection(), channels = {};
        const giveUp = () => { if (current !== mine || link.readyState) return; pc.close(); current = null; onState("waiting", code, "The headset couldn't connect. Check that both are on the same Wi-Fi, and not a guest network."); };
        const late = setTimeout(giveUp, 15000);
        pc.ondatachannel = ({ channel }) => {
          channels[channel.label] = channel;
          if (!channels.main || !channels.sound || link.main) return;
          link.use(pc, channels.main, channels.sound);
          const begin = () => {
            if (link.readyState) return;
            clearTimeout(late); server.close();
            for (const hello of [{ type: "room", room: known }, { type: "settings", fps, usual: true }, { type: "peer", up: true }]) link.send(JSON.stringify(hello));
            onState("connected"); link.opened();
          };
          if (channels.main.readyState === "open") begin(); else channels.main.onopen = begin;
        };
        pc.addEventListener("connectionstatechange", () => { if (pc.connectionState === "failed") { if (link.readyState) link.close("lost"); else { clearTimeout(late); giveUp(); } } });
        try {
          await pc.setRemoteDescription({ type: "offer", sdp: local(m.sdp) });
          mine.answer = { answers: m.offer, sdp: await describe(pc, await pc.createAnswer()) };
          server.send(topic, mine.answer);
        } catch (e) { console.error("[webxr-stream]", e); clearTimeout(late); giveUp(); }
      },
    });
    link.cleanup.push(() => server.close());
    return link;
  }

  // The headset: with a code, tries it once. Without one, keeps looking for the computer it was paired with.
  function headset({ signal, app, code }) {
    const link = new Link(), topic = `webxr-stream/${hash(app)}/${code || store.get("webxr-stream-paired")}`, me = random(8), pc = new RTCPeerConnection();
    const main = pc.createDataChannel("main"), sound = pc.createDataChannel("sound", { maxRetransmits: 0 });
    let offer = null, answered = false;
    link.use(pc, main, sound);
    const fail = reason => { if (!link.readyState) link.close(reason); };
    const ask = () => { if (offer && !answered) server.send(topic, offer); };
    const server = broker(signal, [topic], {
      onReady: ask,
      async onMessage(_, m) {
        if (m.answers !== me || answered || typeof m.sdp !== "string") return;
        answered = true;
        timers.push(setTimeout(fail, 15000, "network"));
        try { await pc.setRemoteDescription({ type: "answer", sdp: local(m.sdp) }); } catch (e) { console.error(e); fail("network"); }
      },
    });
    const timers = [setInterval(ask, 3000)];
    if (code) timers.push(setTimeout(() => answered || fail("code"), 12000));
    link.cleanup.push(() => server.close(), () => timers.forEach(clearTimeout));
    main.onopen = () => { timers.forEach(clearTimeout); server.close(); link.opened(); };
    pc.addEventListener("connectionstatechange", () => { if (pc.connectionState === "failed") link.close(link.readyState ? "lost" : "network"); });
    pc.createOffer().then(o => describe(pc, o)).then(sdp => { offer = { offer: me, sdp }; ask(); }).catch(e => { console.error(e); fail("network"); });
    return link;
  }
  return { host, headset, paired: () => !!store.get("webxr-stream-paired"), remember: room => store.set("webxr-stream-paired", room) };
})();
