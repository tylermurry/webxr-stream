# webxr-stream

Play a WebXR game (IWSDK, three.js, A-Frame or Babylon.js) on your VR headset while your computer does the rendering. The headset connects over Wi-Fi and acts as a display: pictures, sound and vibration go to it, and head, hand and controller movement come back. There is nothing to install on it.

You need Node 20.19+, Google Chrome, and a headset on the same network whose browser has WebXR and WebCodecs.

## Add it to your game

```bash
npm install -D webxr-stream
```

```js
// vite.config.js
import { defineConfig } from "vite";
import stream from "webxr-stream/vite";

export default defineConfig({ plugins: [stream()] });
```

Start your game with `vite dev`, then:

1. In the headset's browser, open the address shown in the terminal, such as `https://192.168.1.20:8123`.
2. The first time, accept the certificate warning and enter the 6-digit code from the terminal. Bookmark the page: the headset stays paired.
3. Press **Enter VR**.

The warning appears because your computer makes its own certificate; browsers only allow VR on HTTPS pages. If the page doesn't load, check that your computer's firewall allows Node.

Once the headset's page connects, the game opens in its own Chrome window on the computer. Nothing opens before that. Leave the window open while you play. The plugin does nothing in `vite build`, so your published game is unchanged.

Not using Vite? Start your game's server and point the command at it:

```bash
npx webxr-stream http://localhost:5173
```

### Try it without a headset

Set `lan: false` (or `--no-lan`) and open `http://localhost:8123` on the same computer. There is no certificate warning and no code. This shows that the game opens and loads. Pressing **Enter VR** also needs WebXR in that browser, such as from an emulator extension.

## Options

Pass them to `stream({ ... })`, or as flags such as `--mbps 100`. None are required.

```js
stream({
  path: "/?level=2",
  enter: "#play-vr",
  click: ["#enable-sound", ".skip-intro"],
  stats: true,
})
```

| Option | Default | What it does |
|---|---|---|
| `path` | `"/"` | Page to open, such as `"/?level=2"` (Vite plugin only) |
| `enter` | found automatically | CSS selector of the game's Enter VR button |
| `click` | none | CSS selector, or a list of them, of buttons to press once before VR, such as "Enable sound". As a flag, repeat `--click` |
| `mbps` | automatic | Highest video bitrate. By default it starts at 200 and finds the most that fits without adding lag, up to 300 |
| `fps` | `90` | Refresh rate to ask for. The headset uses the closest one it has. Drops to 72 while the computer can't keep up |
| `foveation` | `true` | Full detail in the middle and less at the edges, which is faster to send. `--no-foveation` turns it off |
| `depth` | `true` | Sends a small depth map so things stay in place when you lean or walk. `--no-depth` turns it off |
| `scale` | `1` | Picture size. `0.9` is faster and slightly softer |
| `adaptive` | `true` | Follows the network, headset and computer. `--no-adaptive` keeps one bitrate and picture size |
| `stats` | `false` | Print live numbers in the terminal while playing (`--stats`) |
| `sound` | `true` | Send sound to the headset (`--no-sound`) |
| `codec` | `"auto"` | `"hevc"` or `"h264"` |
| `port` | `8123` | Port the headset connects to |
| `lan` | `true` | Let headsets on the network connect. `--no-lan` allows only this computer |
| `chrome` | found automatically | Path to Chrome. The `STREAM_CHROME` environment variable also works |

## If something goes wrong

The terminal says what happened, and the headset shows a short version.

| What you see | What to do |
|---|---|
| The page doesn't load on the headset | Check that both are on the same network, the address starts with `https://`, and the computer's firewall allows Node |
| The code doesn't work | It changes after 5 wrong tries and each time the stream starts. Use the newest one in the terminal |
| "Can't reach your game" | Start your game's server. The game opens by itself once it's running |
| "Couldn't find the game's Enter VR button" | The terminal lists the buttons on the page. Set `enter` to the right one, such as `enter: "#play-vr"`, or press it in the game window |
| "Pressed … but the game didn't start VR" | Another button may be needed first: set `click`. If the wrong button was pressed, set `enter` |
| Port in use | Another game is streaming. Stop it or set `port` |
| Lag or freezes | Turn on `stats` and see what the stream is held by, then see below |

## Get the best picture

- Connect the computer to the router with a cable, and the headset to 5 or 6 GHz Wi-Fi in the same room.
- Leave `mbps` alone. The bitrate rises until pictures take about one refresh longer to arrive and decode, then backs off. Cuts that don't reduce the delay are undone. Set it only to leave room for other people on the network.

## Test your setup

In a copy of this project:

```bash
npm install
npm run example
```

The example is a small stress test. A panel shows lag, pictures per second, freezes, bitrate and what is holding the stream back, and the terminal prints the same numbers every 3 seconds. Around it are a sharpness chart, a sweeping dial and noisy cubes that are hard to compress. The right trigger adds cubes and the left removes them.

Your own game can read the same numbers. `window.webxrStream` is missing in an ordinary browser, and `stats` is `null` until streaming starts:

```js
const stats = window.webxrStream?.stats;
if (stats) console.log(`${stats.lag} ms lag, ${stats.shown} pictures/s`);
```

In TypeScript, add `import type {} from "webxr-stream";` to the file for the types.

| Value | Meaning |
|---|---|
| `lag`, `lagWorst` | Time from your movement to the picture showing it: typical, and worst 5% |
| `shown`, `drawn`, `fps` | Pictures per second on the headset, sent by the computer, and the headset's refresh rate |
| `freeze` | Longest time without a new picture |
| `draw`, `encode`, `decode` | Time the game's code, the video encoder and the headset's decoder take |
| `network` | From sending a picture until the headset says it has it |
| `networkExtra`, `decodeExtra` | How much longer than their recent best those take. This is what steers the bitrate |
| `mbps`, `targetMbps`, `maxMbps` | Bitrate used, currently allowed, and the most it may reach |
| `heldBy` | What stops the bitrate rising: `"network"`, `"headset"`, `"computer"` or `null` |
| `width`, `height`, `sentWidth`, `sentHeight` | Picture size per eye as the game draws it, and as sent with the edges squeezed |
| `scale`, `codec` | Below `1` when the picture was made smaller to keep up, and video format |

Times are in milliseconds. Everything covers the last second.

## Limits

- VR only: no passthrough, hit testing, anchors or WebXR layers.
- WebGL only. three.js's WebGPU renderer hasn't been tried.
- Things in your hands trail your real movement by the lag, about 70 to 90 ms over Wi-Fi with a Quest 3 and a MacBook Air.
- Leaning and walking are corrected using the game's depth buffer. Very near objects can smear slightly at their edges when you move fast. This is skipped for games that use WebGL 1, reversed depth or a canvas without depth. If yours uses logarithmic depth, turn it off with `--no-depth`.
- Built on WebXR alone, but only tried on Quest 3 with a Mac so far. Windows and Linux are untested.
- Finger tracking needs hand tracking allowed for the page on the headset. Without it, games get a fixed hand pose.
- Sound from another website's `<audio>` or `<video>` stays on the computer unless it allows cross-origin use.

## How it works

1. `src/server.js` serves the headset page over HTTPS and passes messages between the headset and the game. Only paired headsets can connect. The certificate and pairing secret are in `~/.webxr-stream/identity.json`; delete it to unpair every headset. The game's Chrome profile is in `~/.webxr-stream/chrome-<port>`. It keeps saved games between runs, and can be deleted while nothing is streaming.
2. `src/chrome.js` opens the game in Chrome and adds `web/host.js` before the game loads.
3. `web/host.js` pretends to be a WebXR headset using the headset's real movement. It squeezes the edges of each drawn picture, adds a small depth map in a strip below it, encodes it with the hardware video encoder and captures the game's sound.
4. `web/headset.js` decodes each picture and shifts it to match where your head is now, using the depth map to move near things more than far ones.

## License

MIT
