// Opens the game in a separate Chrome window and adds the fake headset before any game code runs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const isFile = f => { try { return fs.statSync(f).isFile(); } catch { return false; } };
export function findChrome(given) {
  const [name, set] = given ? ['"chrome" is set to', given] : ["STREAM_CHROME is set to", process.env.STREAM_CHROME];
  if (set) {
    const exe = /\.app\/?$/.test(set) ? path.join(set, "Contents/MacOS", path.basename(set).replace(/\.app$/, "")) : set; // a Mac app is a folder with the program inside
    if (!isFile(exe)) throw Error(`${name} "${set}", but there is no program there`);
    return exe;
  }
  const list = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", path.join(os.homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  const exe = list.find(isFile);
  if (!exe) throw Error('Google Chrome not found. Install it, or set the "chrome" option to its path.');
  return exe;
}

const isLoopback = hostname => ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || hostname.endsWith(".localhost");
// Whether the game's server is running. Only known for this computer: other addresses may need Chrome's proxy settings, so they count as running.
export function isUp(url) {
  const { protocol, hostname, port } = new URL(url);
  if (!isLoopback(hostname)) return Promise.resolve(true);
  return new Promise(done => {
    const s = net.connect({ port: +port || (protocol === "https:" ? 443 : 80), host: hostname === "127.0.0.1" ? hostname : hostname === "[::1]" ? "::1" : "localhost" });
    const end = up => { s.destroy(); done(up); };
    s.setTimeout(2000, () => end(false)); s.on("connect", () => end(true)).on("error", () => end(false));
  });
}

export async function openGame({ url, options, port, token, log, onExit }) {
  const exe = findChrome(options.chrome);
  const child = spawn(exe, [`--user-data-dir=${path.join(os.homedir(), ".webxr-stream", "chrome-" + port)}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--window-size=900,640",
    "--autoplay-policy=no-user-gesture-required", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
    "--disable-component-update", "--disk-cache-size=104857600", "about:blank"],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const [, , , input, output] = child.stdio, waiting = new Map();
  let n = 0, rest = "", dead = false;
  const gone = () => { if (dead) return; dead = true; for (const w of waiting.values()) w.no(Error("Chrome closed")); waiting.clear(); onExit(); };
  child.on("exit", gone);
  child.on("error", gone);
  input.on("error", () => {});
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { if (dead) return no(Error("Chrome closed")); waiting.set(++n, { ok, no }); input.write(JSON.stringify({ id: n, method, params, sessionId }) + "\0"); });
  output.setEncoding("utf8");
  output.on("data", d => {
    const parts = (rest + d).split("\0");
    rest = parts.pop();
    for (const p of parts) {
      const m = JSON.parse(p), w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); if (m.error) w.no(Error(m.error.message)); else w.ok(m.result); }
      else if (m.method === "Runtime.exceptionThrown") { const x = m.params.exceptionDetails; log(`game error: ${(x.exception?.description || x.text).split("\n")[0]}`); }
      else if (m.method === "Target.targetDestroyed" && m.params.targetId === page) child.kill(); // on a Mac, Chrome stays running after its window closes
    }
  });
  let page = null;
  try {
    await send("Target.setDiscoverTargets", { discover: true });
    page = (await send("Target.getTargets")).targetInfos.find(t => t.type === "page").targetId;
    const { sessionId } = await send("Target.attachToTarget", { targetId: page, flatten: true }), on = (m, p) => send(m, p, sessionId);
    if (isLoopback(new URL(url).hostname)) await on("Security.setIgnoreCertificateErrors", { ignore: true }); // local dev servers often use a self-made certificate
    const settings = { ...options, chrome: undefined, ws: `ws://127.0.0.1:${port}/ws/`, token };
    await Promise.all([on("Page.enable"), on("Runtime.enable"), on("Network.enable"), on("Page.setBypassCSP", { enabled: true })]);
    await on("Network.setBlockedURLs", { urls: ["*virtual:iwsdk-dev-runtime*"] }); // IWSDK's own emulator would replace our headset
    await on("Page.addScriptToEvaluateOnNewDocument", { source: `(${fs.readFileSync(path.join(import.meta.dirname, "../web/host.js"), "utf8").trim().replace(/;$/, "")})(${JSON.stringify(settings)});` });
    const r = await on("Page.navigate", { url });
    if (r.errorText) throw Error(`${url}: ${r.errorText}`);
  } catch (e) { child.kill(); throw e; }
  if (process.platform === "darwin") spawn("caffeinate", ["-di", "-w", String(child.pid)], { stdio: "ignore" }).on("error", () => {}); // keep the Mac awake while the game is open
  return { close: () => child.kill() };
}
