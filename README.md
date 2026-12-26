# webxr-stream

**Let your computer draw the VR game, and your headset just show it.**

A standalone headset is a phone strapped to your face. It's a very good phone, but your laptop can draw a lot more. webxr-stream runs your WebXR game on the computer and sends it to the headset over Wi-Fi. There's no app to install on either end, only a web page and a six-digit code.

It works with games made in three.js, A-Frame, Babylon.js or IWSDK, both while you're building them and after you've published them.

![Your computer draws the game and sends pictures, sound and vibration to the headset over Wi-Fi. The headset sends movement and buttons back, 72 or 90 times a second.](https://cdn.jsdelivr.net/npm/webxr-stream@0.2/docs/how-it-works.svg)

## Get started

You need Node 20.19 or newer, Google Chrome, and a headset on the same Wi-Fi whose browser supports WebXR and WebCodecs. The Quest 3's does.

```bash
npm install -D webxr-stream
```

```js
// vite.config.js
import { defineConfig } from "vite";
import stream from "webxr-stream/vite";

export default defineConfig({ plugins: [stream()] });
```

Run `vite dev`. The terminal prints an address and a code:

1. Open the address in your headset's browser. It looks like `https://192.168.1.20:8123`.
2. Accept the certificate warning, then type the code.
3. Press **Enter VR**.

Your game opens in its own Chrome window on the computer and appears in the headset. Leave that window open while you play. Next time there's no code to type, because the headset remembers your computer.

> **Why the warning?** Browsers only allow VR on HTTPS pages, so your computer makes its own certificate. The headset has never seen it before and says so. A published game has a real certificate and no warning.

**Not using Vite?** Start your game however you normally do, and point the command at it:

```bash
npx webxr-stream http://localhost:5173
```

## Publish your game

Run `vite build` and put the result on any static host, such as GitHub Pages, Netlify or your own server. The plugin has added a **Play on headset** button to your game.

1. A player opens your game in Chrome on their computer and clicks **Play on headset**. A code appears.
2. On the headset, they open the address shown above the code. It's your game's address followed by `webxr-stream/`.
3. They type the code and press **Enter VR**.

It's the same code and the same steps as in development. What changes is who makes the introduction:

![In development, the headset connects to a small server on your computer. After publishing, a pairing server introduces the two devices and then they talk directly.](https://cdn.jsdelivr.net/npm/webxr-stream@0.2/docs/pairing.svg)

A few things to know before you launch:

- **You don't pay for any streaming.** Each player's own computer draws the game, and the video goes straight across their own Wi-Fi.
- **Both devices must be on the same network.** Guest and office Wi-Fi often stop devices from seeing each other, and then this can't work.
- **Use your own pairing server for anything serious.** By default, pairing goes through [EMQX's free public MQTT server](https://www.emqx.com/en/mqtt/public-mqtt5-broker). It's fine for demos but comes with no promises, and strangers can read what passes through it: the code and each device's local network address, never the game. Any MQTT server that accepts `wss://` will do.
- **Expect about 50 Mbps.** A published game uses WebRTC, which carried about that much to a Quest 3 in our tests.

```js
stream({
  publish: {
    signal: "wss://mqtt.example.com/mqtt", // your own pairing server
    button: false,                         // use your own button: link it to ?webxr-stream
  },
})
```

Set `publish: false` to leave your build untouched.

## How it works

The idea fits in one sentence: the game thinks it's talking to a headset, and the headset thinks it's playing a video.

### Fooling the game

Before your game loads, a script swaps the browser's WebXR for a stand-in. When the game asks where the player's head is, the answer comes from the real headset across the room. When it draws a frame, the frame is captured. Your game needs no changes because, as far as it can tell, a headset is plugged in.

### Racing the clock

Your head moves, and the picture has to catch up. This is roughly where the time went on a MacBook Air and a Quest 3, both on Wi-Fi:

![About 80 milliseconds in all: 26 to encode, 20 for the network, 7 to decode, and 27 for everything else.](https://cdn.jsdelivr.net/npm/webxr-stream@0.2/docs/lag.svg)

Eighty milliseconds would feel awful if you had to wait it out every time you looked around, so you don't. Each picture arrives labelled with the head position it was drawn for. Just before showing it, the headset works out how far you've moved since and shifts the picture to match. Looking around feels immediate. Things in your *hands* can't be corrected that way, so they trail your real movement slightly.

### Packing the picture

Two full-size eyes, 72 times a second, is too much for Wi-Fi. But you mostly look straight ahead, so the edges don't need as much detail:

![Each picture is squeezed at the edges, sent with a small strip of depth, and stretched back on the headset.](https://cdn.jsdelivr.net/npm/webxr-stream@0.2/docs/picture.svg)

### Finding the speed limit

Wi-Fi changes from second to second. The headset reports when each picture arrives. If pictures start taking longer than they did at their best, a queue is forming, so the bitrate drops before you notice. When things are calm it creeps back up. If the network gets really slow, the picture shrinks for a while and grows back once it recovers.

### Where to find it in the code

| File | What it does |
|---|---|
| [`web/host.js`](web/host.js) | The stand-in headset: capturing, encoding and choosing the bitrate |
| [`web/headset.js`](web/headset.js) | The page on the headset: decoding, correcting and showing pictures |
| [`src/server.js`](src/server.js) | Development: pairs the headset and passes messages |
| [`src/chrome.js`](src/chrome.js) | Development: opens the game in Chrome with the stand-in loaded |
| [`web/link.js`](web/link.js) | Published games: pairs by code and connects the two directly |
| [`src/published.js`](src/published.js) | Published games: the files that `vite build` adds |

## Options

You probably don't need any. If you do, pass them to `stream({ ... })`, or to the command as flags such as `--mbps 100`.

**Getting into the game**

| Option | Default | What it does |
|---|---|---|
| `path` | `"/"` | Page to open in development, such as `"/?level=2"` (plugin only) |
| `enter` | found for you | CSS selector of your game's Enter VR button |
| `click` | none | CSS selector, or a list, of buttons to press first, such as "Enable sound". As a flag, repeat `--click` |
| `publish` | `true` | What `vite build` adds. See [Publish your game](#publish-your-game) (plugin only) |

**Picture and sound**

| Option | Default | What it does |
|---|---|---|
| `mbps` | automatic | Highest bitrate. It looks for the best one by itself, up to 300 |
| `fps` | `90` | Refresh rate to ask for. Drops to 72 if the computer can't keep up |
| `scale` | `1` | Picture size. `0.9` is faster and slightly softer |
| `foveation` | `true` | Less detail at the edges. `--no-foveation` turns it off |
| `depth` | `true` | Keeps things in place when you lean or walk. `--no-depth` turns it off |
| `adaptive` | `true` | Follows the network and both devices. `--no-adaptive` keeps one bitrate and size |
| `sound` | `true` | Sends sound to the headset (`--no-sound`) |
| `codec` | `"auto"` | `"hevc"` or `"h264"` |

**Development only**

| Option | Default | What it does |
|---|---|---|
| `stats` | `false` | Prints live numbers in the terminal (`--stats`) |
| `port` | `8123` | Port the headset connects to |
| `lan` | `true` | `--no-lan` lets only this computer connect, with no code or warning |
| `chrome` | found for you | Path to Chrome. The `STREAM_CHROME` environment variable also works |

## Make it look better

- **Plug the computer into the router.** This matters most. If both devices are on Wi-Fi, every picture crosses the air twice.
- Keep the headset on 5 or 6 GHz Wi-Fi, in the same room as the router.
- Leave `mbps` alone, unless you need to save room for other people on the network.
- Turn on `stats` to see what's holding things back: the network, the headset or the computer.

## When something goes wrong

| What you see | What to do |
|---|---|
| The page won't load on the headset | Check that both are on the same Wi-Fi and the address starts with `https://`. In development, your firewall must allow Node |
| The code doesn't work | Use the newest one. In development it changes after 5 wrong tries and on every start |
| "Couldn't connect", though the code was right | The network is keeping the two apart. Avoid guest Wi-Fi |
| "Can't reach your game" | Start your game's server. The game opens by itself once it's running |
| "Couldn't find the game's Enter VR button" | Set `enter`, for example `enter: "#play-vr"`. The terminal, or the browser console in a published game, lists the buttons it saw |
| "Pressed … but the game didn't start VR" | Another button may have to come first: set `click`. If it pressed the wrong one, set `enter` |
| No sound in a published game | Click once on the game's page on the computer. Browsers keep pages silent until you do |
| "Port in use" | Another game is already streaming. Stop it, or set `port` |
| Lag or freezes | Plug the computer into the router, then look at `stats` |

To make a computer forget every headset in development, delete `~/.webxr-stream/identity.json`.

## Read the numbers yourself

Your game can see how the stream is doing. `window.webxrStream` doesn't exist in an ordinary browser, and `stats` is `null` until streaming starts:

```js
const stats = window.webxrStream?.stats;
if (stats) console.log(`${stats.lag} ms lag, ${stats.shown} pictures/s`);
```

For TypeScript, add `import type {} from "webxr-stream";`.

<details>
<summary>What each number means</summary>

Times are in milliseconds, and everything covers the last second.

| Value | Meaning |
|---|---|
| `lag`, `lagWorst` | From your movement to the picture showing it: typical, and worst 5% |
| `shown`, `drawn`, `fps` | Pictures per second on the headset, sent by the computer, and the headset's refresh rate |
| `freeze` | Longest time without a new picture |
| `draw`, `encode`, `decode` | Time taken by the game's code, the video encoder and the headset's decoder |
| `network` | From sending a picture until the headset says it has it |
| `networkExtra`, `decodeExtra` | How much longer than their recent best those take. This steers the bitrate |
| `mbps`, `targetMbps`, `maxMbps` | Bitrate used, currently allowed, and the most it may reach |
| `heldBy` | What stops the bitrate rising: `"network"`, `"headset"`, `"computer"` or `null` |
| `width`, `height`, `sentWidth`, `sentHeight` | Picture size per eye, as drawn and as sent |
| `scale`, `codec` | Below `1` when the picture was made smaller to keep up, and the video format |

</details>

## What it can't do

- **VR only.** No passthrough, hit testing, anchors or WebXR layers.
- **WebGL only.** three.js's WebGPU renderer hasn't been tried.
- **Tested on one setup:** a Quest 3 with a Mac. Other headsets, Windows and Linux may well work, but nobody has checked.
- **Published games are new in 0.2.** The connection has been tested to a Quest 3, but the full game only between two browser windows so far.
- **Very near objects can smear** at the edges when you move fast. Depth correction is skipped for games using WebGL 1, reversed depth or a canvas without depth. If yours uses logarithmic depth, turn it off with `--no-depth`.
- **Hands need permission.** Without hand tracking allowed on the page, games get a fixed hand pose.
- **Sound from other websites** stays on the computer unless they allow cross-origin use.

## Work on webxr-stream

```bash
npm install
npm run example
```

The example is a small stress test with a sharpness chart, a sweeping dial and noisy cubes that are hard to compress. The right trigger adds cubes, and the left removes them. To try it without a headset, set `lan: false` and open `http://localhost:8123`: the game will load, but entering VR needs a browser with WebXR, such as one with an emulator extension.

To measure what a direct connection to your headset can carry, run `npx vite speedtest --host` and open the page on both devices.

## License

MIT
