// Ties the pieces together: relay server, and the game in its own Chrome window.
import { createRelay } from "./server.js";
import { addresses, loadIdentity } from "./identity.js";
import { findChrome, isUp, openGame } from "./chrome.js";

export const defaults = {
  port: 8123, // address on the headset: https://<this computer>:<port>
  lan: true, // let headsets on the network connect; false allows only this computer
  codec: "auto", // "auto" | "hevc" | "h264"
  mbps: null, // highest video bitrate; by default it finds the most that fits without adding lag, up to 300
  fps: 90, // refresh rate to ask for; the headset uses the closest one it has
  foveation: true, // full detail in the middle and less at the edges, which is sharper and faster to send
  depth: true, // send a small depth map, so things stay in place when the head moves
  scale: 1, // picture size relative to the headset's default
  adaptive: true, // follow the network, headset and computer; false keeps one bitrate and picture size
  stats: false, // print live numbers in the terminal while playing
  sound: true,
  enter: null, // CSS selector of the game's Enter VR button, if it isn't found automatically
  click: null, // CSS selector, or a list of them, of buttons to press once before VR starts, such as "Enable sound"
  chrome: null, // path to Chrome
};

export const tidy = o => ({ ...o, click: [o.click ?? []].flat().filter(Boolean).join(", ") || null });
export function check(o) {
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw Error(`"port" must be a whole number from 1 to 65535`);
  for (const k of ["mbps", "scale", "fps"]) if (!(k === "mbps" && o[k] === null) && (!Number.isFinite(o[k]) || o[k] <= 0)) throw Error(`"${k}" must be a number above 0`);
  if (!["auto", "hevc", "h264"].includes(o.codec)) throw Error(`"codec" must be "auto", "hevc" or "h264"`);
  if (o.enter != null && typeof o.enter !== "string") throw Error(`"enter" must be a CSS selector`);
  if (o.click != null && ![o.click].flat().every(s => typeof s === "string")) throw Error(`"click" must be a CSS selector or a list of them`);
}

// One line for every few seconds of play, showing the worst of them where that matters.
function summary(list) {
  const last = list.at(-1), most = k => Math.max(...list.map(s => s[k])), usual = k => list.map(s => s[k]).sort((a, b) => a - b)[list.length >> 1], least = k => Math.min(...list.map(s => s[k]));
  return `${least("targetMbps")}-${most("targetMbps")} Mbps allowed, ${Math.round(usual("mbps"))} used | ${least("shown")}/${last.fps} pictures/s | lag ${usual("lag")} ms, worst ${most("lagWorst")} | freeze ${most("freeze")} ms | ` +
    `encode ${usual("encode")}, network ${usual("network")} (+${most("networkExtra")}), decode ${usual("decode")} (+${most("decodeExtra")}) ms | ${last.width}x${last.height} sent as ${last.sentWidth}x${last.sentHeight} ${last.codec} | ${last.heldBy ? `held by ${last.heldBy}` : "not held back"}`;
}

export async function start(url, options = {}) {
  let o = { ...defaults, ...options };
  const log = m => console.log(`  [webxr-stream] ${m}`);
  check(o);
  findChrome(o.chrome); // a wrong path is better known now than when the headset connects
  o = tidy(o);
  let game = null, waiting = false, opening = null, stopped = false, last = null, recent = [];
  const tell = text => relay.toHeadset({ type: "note", text }), pause = ms => new Promise(r => setTimeout(r, ms));
  async function open() {
    if (!await isUp(url)) {
      waiting = true;
      log(`can't reach the game at ${url}. Is it running? It will open as soon as it is.`);
      tell(cantReach);
      while (!stopped && relay.hasHeadset() && !await isUp(url)) await pause(1000);
      waiting = false;
      if (stopped || !relay.hasHeadset()) return;
      tell("Opening the game on your computer…");
    }
    log("opening the game in its own Chrome window");
    let mine = null;
    const g = await openGame({ url, options: o, port: relay.port, token: relay.token, log, onExit() { if (!mine || game !== mine) return; game = null; if (!stopped) tell("The game window was closed. Press Enter VR to open it again."); } });
    if (stopped) g.close(); else game = mine = g;
  }
  const cantReach = `Can't reach your game at ${url}. Is it running? It will open as soon as it is.`;
  const launch = () => {
    if (waiting) return tell(cantReach);
    if (game || opening || stopped) return;
    opening = open()
      .catch(e => { log(`could not open the game: ${e.message}`); tell("Could not open the game. See the terminal on your computer."); })
      .finally(() => { opening = null; });
  };
  const relay = await createRelay({
    port: o.port, lan: o.lan, identity: loadIdentity(), log,
    onHeadset() { relay.toHeadset({ type: "settings", fps: o.fps, usual: true }); launch(); },
    onCode(code) {
      const [first, ...more] = addresses().map(a => `https://${a}:${o.port}`);
      if (!first) return log("this computer isn't on a network, so a headset can't reach it. Join the same Wi-Fi as your headset and restart.");
      log(`on your headset, open ${first}${more.length ? ` (or ${more.join(", ")})` : ""}`);
      log(`the first time, accept the certificate warning and enter the code ${code}`);
    },
    onMessage(m) {
      if (m.type === "open") launch();
      else if (m.type === "start" && m.layer && o.stats) log(`headset picture: ${m.w}x${m.h} per eye (layer ${m.layer.usual} wide by default, native factor ${m.layer.native}, asked for ${m.layer.asked}x, got ${m.layer.got})`);
      else if (m.type === "log") log(String(m.text).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").slice(0, 600)); // includes text from the game's page
      else if (m.type === "stats") last = m;
      else if (m.type === "telemetry" && o.stats) { recent.push(m); if (recent.length >= 3) { log(summary(recent)); recent = []; } }
      else if (m.type === "stop" && last) { log(`VR ended. Last second: ${last.shown} pictures/s, ${last.lag} ms lag`); last = null; recent = []; }
    },
  });
  if (!o.lan) log(`ready for this computer only, at http://localhost:${o.port}`);
  log("the game opens in its own Chrome window once the headset page connects");
  isUp(url).then(up => { if (!up && !stopped && !opening) log(`nothing is running at ${url} yet. Start your game before you connect.`); });
  return { port: relay.port, async stop() { stopped = true; game?.close(); await relay.stop(); } };
}
