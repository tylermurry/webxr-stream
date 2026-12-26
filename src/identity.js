// This computer's HTTPS certificate and pairing secret, kept in ~/.webxr-stream so headsets only need approving once.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DAY = 86400000;

// IPv4 addresses other devices can reach, Wi-Fi and Ethernet before virtual networks.
export function addresses() {
  const real = name => /^(en|eth|wl|wi-?fi|ethernet)/i.test(name) ? 0 : 1;
  return Object.entries(os.networkInterfaces()).sort(([a], [b]) => real(a) - real(b))
    .flatMap(([, list]) => list).filter(a => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")).map(a => a.address);
}

// ---- a self-signed certificate, written as DER by hand because Node can't create one ----
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const seq = (...p) => der(0x30, ...p), octets = b => der(4, b), yes = der(1, Buffer.from([255]));
const oid = hex => der(6, Buffer.from(hex, "hex"));
const time = ms => der(0x17, Buffer.from(new Date(ms).toISOString().replace(/^..|[-:T]|\.\d+/g, "")));
const ECDSA_SHA256 = seq(oid("2a8648ce3d040302"));

export function makeCertificate(ips, now = Date.now()) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const serial = crypto.randomBytes(16);
  serial[0] = serial[0] & 0x7f | 0x40; // positive, with no leading zero
  const name = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from("webxr-stream"))))), expires = now + 397 * DAY;
  const names = seq(der(0x82, Buffer.from("localhost")), ...["127.0.0.1", ...ips].map(ip => der(0x87, Buffer.from(ip.split(".").map(Number)))));
  const extensions = seq(
    seq(oid("551d13"), yes, octets(seq())), // not a certificate authority
    seq(oid("551d0f"), yes, octets(der(3, Buffer.from([7, 0x80])))), // digital signature
    seq(oid("551d25"), octets(seq(oid("2b06010505070301")))), // web server
    seq(oid("551d11"), octets(names)));
  const body = seq(der(0xa0, der(2, Buffer.from([2]))), der(2, serial), ECDSA_SHA256, name, seq(time(now - DAY), time(expires)), name, publicKey.export({ type: "spki", format: "der" }), der(0xa3, extensions));
  const cert = seq(body, ECDSA_SHA256, der(3, Buffer.from([0]), crypto.sign("sha256", body, privateKey)));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`, ips, expires };
}

export function loadIdentity(ips = addresses(), dir = path.join(os.homedir(), ".webxr-stream")) {
  const file = path.join(dir, "identity.json");
  let old = {};
  try { old = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const secret = /^[0-9a-f]{64}$/.test(old.secret) ? old.secret : crypto.randomBytes(32).toString("hex");
  if (secret === old.secret && old.key && old.cert && old.expires > Date.now() + 7 * DAY && ips.every(ip => old.ips?.includes(ip))) return old;
  const id = { secret, ...makeCertificate([...new Set([...ips, ...(old.ips || [])])].slice(0, 20)) }; // keep addresses from other networks, so moving between them doesn't make a new one
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(id), { mode: 0o600 });
  fs.renameSync(temp, file);
  return id;
}
