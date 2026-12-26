// Serves the headset page and relays WebSocket messages: host <-> headset, and sound host -> headset.
// One port takes both: HTTPS from the network, and plain HTTP from this computer.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { once } from "node:events";
import { addresses } from "./identity.js";

const web = path.join(import.meta.dirname, "../web");
const pages = { "/": ["headset.html", "text/html; charset=utf-8"], "/headset.js": ["headset.js", "text/javascript"] };
// Changes whenever a page does, so a headset page that was left open knows to reload.
const build = () => { const h = crypto.createHash("sha256"); for (const f of ["headset.html", "headset.js", "host.js"]) h.update(fs.readFileSync(path.join(web, f))); return h.digest("hex").slice(0, 12); };
const partner = { host: "headset", headset: "host", "host-audio": "headset-audio", "headset-audio": "host-audio" };
const TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10, MAX = 64 * 1024 * 1024;

function header(op, n) {
  const h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  h[0] = 0x80 | op;
  if (n < 126) h[1] = n;
  else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  return h;
}

// Calls onMessage(op, data) for every complete WebSocket message from a client.
function reader(socket, onMessage) {
  let chunks = [], have = 0, need = 2, parts = [], partOp = 0;
  socket.on("data", d => {
    chunks.push(d); have += d.length;
    if (have < need) return;
    const b = chunks.length > 1 ? Buffer.concat(chunks) : d;
    let at = 0;
    need = 2;
    while (true) {
      const left = b.length - at;
      if (left < 2) break;
      let n = b[at + 1] & 127;
      const hl = n === 126 ? 4 : n === 127 ? 10 : 2;
      if (left < hl + 4) { need = hl + 4; break; }
      if (n === 126) n = b.readUInt16BE(at + 2); else if (n === 127) n = Number(b.readBigUInt64BE(at + 2));
      if (n > MAX || !(b[at + 1] & 128)) return socket.destroy();
      if (left < hl + 4 + n) { need = hl + 4 + n; break; }
      const op = b[at] & 15, fin = b[at] & 128, from = at + hl + 4, mask = b.subarray(from - 4, from), out = Buffer.allocUnsafeSlow(n);
      b.copy(out, 0, from, from + n);
      const words = new Uint32Array(out.buffer, 0, n >> 2), key = mask.readUInt32LE(0);
      for (let i = 0; i < words.length; i++) words[i] ^= key;
      for (let i = words.length * 4; i < n; i++) out[i] ^= mask[i & 3];
      at = from + n;
      if (op >= CLOSE) { onMessage(op, out); continue; }
      if (op) partOp = op;
      parts.push(out);
      if (fin) { const whole = parts.length > 1 ? Buffer.concat(parts) : out; parts = []; onMessage(partOp, whole); }
    }
    chunks = at < b.length ? [b.subarray(at)] : [];
    have = b.length - at;
  });
}

const same = (a, b) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && crypto.timingSafeEqual(x, y); };

export async function createRelay({ port, lan, identity, log, onHeadset, onMessage, onCode }) {
  const token = crypto.randomBytes(16).toString("hex"), peers = {}, sockets = new Set();
  let code, misses = 0, closedUntil = 0;
  const newCode = () => { misses = 0; code = String(crypto.randomInt(1e6)).padStart(6, "0"); };
  newCode();
  const loopback = req => /^127\./.test(req.socket.remoteAddress || "");
  const origin = req => `http${req.socket.encrypted ? "s" : ""}://${req.headers.host}`;
  const ours = req => { const h = req.headers.host || ""; return ["localhost", "127.0.0.1", ...addresses()].some(a => h === `${a}:${port}`); }; // refuses other names, so a website can't point its own name here
  const paired = req => loopback(req) || (req.headers.cookie || "").split(/;\s*/).some(c => c.startsWith("webxr-stream=") && same(c.slice(13), identity.secret));

  function tryCode(req, res) {
    let body = "";
    req.on("data", d => { body += d; if (body.length > 100) req.destroy(); });
    req.on("end", () => {
      if (Date.now() < closedUntil) { res.writeHead(429); return res.end(); }
      if (same(body, code)) { res.writeHead(204, { "Set-Cookie": `webxr-stream=${identity.secret}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict` }); log("headset paired"); return res.end(); }
      if (++misses >= 5) { closedUntil = Date.now() + 30000; newCode(); onCode(code); } // 5 tries per code, then a pause, so guessing would take months
      res.writeHead(403); res.end();
    });
  }
  function onRequest(req, res) {
    if (!ours(req)) { res.writeHead(404); return res.end(); }
    if (!req.socket.encrypted && !loopback(req)) { res.writeHead(307, { Location: `https://${req.headers.host}/` }); return res.end(); }
    const pathname = req.url.split("?")[0], page = Object.hasOwn(pages, pathname) && pages[pathname];
    if (pathname === "/pair" && req.method === "POST") { if (req.headers.origin !== origin(req)) { res.writeHead(403); return res.end(); } return tryCode(req, res); }
    if (pathname === "/pair") { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); return res.end(JSON.stringify({ paired: paired(req), build: build() })); }
    if (!page) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": page[1], "Cache-Control": "no-store", "X-Frame-Options": "DENY" });
    res.end(fs.readFileSync(path.join(web, page[0])));
  }
  function onUpgrade(req, socket, head) {
    socket.on("error", () => {});
    const [pathname, query] = req.url.split("?"), me = pathname.slice(4), other = Object.hasOwn(partner, me) && partner[me], key = req.headers["sec-websocket-key"];
    // The game page is on this computer and proves itself with the token; the headset page must be the one we served, on a paired headset.
    const allowed = me.startsWith("host") ? loopback(req) && query === `k=${token}` : (req.socket.encrypted || loopback(req)) && paired(req) && req.headers.origin === origin(req);
    if (!other || !key || !ours(req) || !allowed) return socket.destroy();
    if (head.length) socket.unshift(head);
    const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (op, d) => { if (!socket.writable) return; socket.cork(); socket.write(header(op, d.length)); socket.write(d); socket.uncork(); };
    const self = { send, json: m => send(TEXT, Buffer.from(JSON.stringify(m))), replace() { const c = Buffer.alloc(2); c.writeUInt16BE(4000); send(CLOSE, c); socket.end(); } }; // a dropped page reconnects, a replaced one gives up
    peers[me]?.replace();
    peers[me] = self;
    if (me === "headset") { log("headset connected"); onHeadset(); }
    if (peers[other]) { peers[other].json({ type: "peer", up: true }); self.json({ type: "peer", up: true }); }
    reader(socket, (op, d) => {
      if (peers[me] !== self) return;
      if (op === CLOSE) return socket.end();
      if (op === PING) return send(PONG, d);
      if (op === PONG) return;
      if (me === "headset" && op === TEXT && !d.subarray(0, 14).includes('"pose"')) { try { onMessage(JSON.parse(d)); } catch {} }
      if (me === "host" && op === TEXT && /^\{"type":"(telemetry|log)"/.test(d.subarray(0, 20))) { try { onMessage(JSON.parse(d)); } catch {} return; } // for the terminal, not the headset
      peers[other]?.send(op, d);
    });
    socket.on("close", () => {
      if (peers[me] !== self) return;
      delete peers[me];
      if (me === "headset") log("headset disconnected");
      peers[other]?.json({ type: "peer", up: false });
    });
  }

  const plain = http.createServer(onRequest).on("upgrade", onUpgrade), secure = https.createServer({ key: identity.key, cert: identity.cert }, onRequest).on("upgrade", onUpgrade);
  const server = net.createServer({ noDelay: true }, socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket)).on("error", () => {});
    socket.setTimeout(10000, () => socket.destroy()); // a connection that never says anything
    socket.once("data", first => { // a TLS greeting starts with byte 22
      socket.setTimeout(0);
      socket.pause(); socket.unshift(first);
      (first[0] === 22 ? secure : plain).emit("connection", socket);
      process.nextTick(() => socket.resume());
    });
  });
  for (let tries = 0; ; tries++) { // a restarting dev server may still hold the port for a moment
    try { server.listen(port, lan ? "0.0.0.0" : "127.0.0.1"); await once(server, "listening"); break; }
    catch (e) { if (e.code !== "EADDRINUSE" || tries >= 10) throw e.code === "EADDRINUSE" ? Error(`port ${port} is in use. Stop the other program or set a different "port".`) : e; await new Promise(r => setTimeout(r, 300)); }
  }
  if (lan) onCode(code);
  return {
    port, token,
    hasHeadset: () => !!peers.headset,
    toHeadset: m => peers.headset?.json(m),
    stop: () => new Promise(r => { server.close(() => r()); for (const s of sockets) s.destroy(); setTimeout(r, 500).unref(); }),
  };
}
