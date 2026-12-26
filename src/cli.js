#!/usr/bin/env node
import fs from "node:fs";
import { parseArgs } from "node:util";
import { start } from "./index.js";

const HELP = `Usage:
  webxr-stream <game address>   Stream a running game to a VR headset on your network

Example: webxr-stream http://localhost:5173

Options:
  --enter <selector>   The game's Enter VR button, if it isn't found automatically
  --click <selector>   Buttons to press once before VR, such as "Enable sound". Can be repeated
  --mbps <number>      Highest video bitrate (finds the most that fits, up to 300)
  --fps <number>       Refresh rate to ask the headset for (90)
  --scale <number>     Picture size (1)
  --codec <name>       auto, hevc or h264 (auto)
  --port <number>      Port the headset connects to (8123)
  --chrome <path>      Path to Chrome
  --no-sound           Keep sound on the computer
  --no-adaptive        Keep one bitrate (200, or --mbps) and picture size
  --stats              Print live numbers while playing
  --no-foveation       Send the whole picture at one detail level
  --no-depth           Don't correct for head movement using depth
  --no-lan             Only allow this computer
  -h, --help           Show this help
  -v, --version        Show the version`;
const fail = m => { console.error(`  [webxr-stream] ${m}`); process.exit(1); };

const str = { type: "string" }, flag = { type: "boolean" };
let args;
try { args = parseArgs({ allowPositionals: true, options: { port: str, codec: str, mbps: str, fps: str, scale: str, enter: str, click: { ...str, multiple: true }, chrome: str, "no-sound": flag, "no-adaptive": flag, "no-lan": flag, "no-foveation": flag, "no-depth": flag, stats: flag, help: { ...flag, short: "h" }, version: { ...flag, short: "v" } } }); }
catch (e) { fail(`${e.message.split(". ")[0]}. See "webxr-stream --help".`); }
const { values: v, positionals: [target, ...extra] } = args;

if (v.help) { console.log(HELP); process.exit(); }
if (v.version) { console.log(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version); process.exit(); }
if (!target) { console.error(HELP); process.exit(1); }
if (extra.length) fail(`unexpected "${extra[0]}". See "webxr-stream --help".`);

const url = /^https?:\/\//i.test(target) ? target : `http://${target}`;
if (!URL.canParse(url)) fail(`"${target}" is not a web address. Example: http://localhost:5173`);
const options = { sound: !v["no-sound"], adaptive: !v["no-adaptive"], lan: !v["no-lan"], foveation: !v["no-foveation"], depth: !v["no-depth"], stats: !!v.stats };
for (const k of ["port", "mbps", "fps", "scale"]) if (v[k] !== undefined) options[k] = v[k].trim() ? +v[k] : NaN;
for (const k of ["codec", "enter", "click", "chrome"]) if (v[k]) options[k] = v[k];
try {
  const t = await start(url, options);
  for (const s of ["SIGINT", "SIGTERM"]) process.once(s, async () => { await t.stop(); process.exit(); });
} catch (e) { fail(e.message); }
