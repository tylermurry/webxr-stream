// The files a published game needs, so that a computer and a headset can find each other with a code and no server of yours.
import fs from "node:fs";
import path from "node:path";

const read = f => fs.readFileSync(path.join(import.meta.dirname, "../web", f), "utf8");
const json = v => JSON.stringify(v).replace(/</g, "\\u003c");
export const folder = "webxr-stream/";
export const signal = "wss://broker.emqx.io:8084/mqtt"; // free, public and without promises: see "Publishing your game" in the README

export function publishedFiles(options, server) {
  const { codec, mbps, fps, foveation, depth, scale, adaptive, sound, enter, click } = options;
  const settings = { codec, mbps, fps, foveation, depth, scale, adaptive, sound, enter, click, firstMbps: 50 }; // data channels carry less than a local connection, so start low
  const host = `(() => {
const here = new URL("./", document.currentScript.src).href;
${read("link.js")}
${read("panel.js")}
const show = streamPanel(here);
if (!window.VideoEncoder || !window.RTCPeerConnection) return show("unsupported");
(${read("host.js").trim().replace(/;$/, "")})({ ...${json(settings)}, open: () => streamLink.host({ signal: ${json(server)}, app: here, fps: ${json(fps)}, onState: show }) });
})();
`;
  const page = read("headset.html").replace('<script src="/headset.js"></script>', `<script>window.webxrStreamSignal = ${json(server)};</script><script src="link.js"></script><script src="headset.js"></script>`);
  return { "boot.js": read("boot.js"), "host.js": host, "link.js": read("link.js"), "headset.js": read("headset.js"), "index.html": page };
}
