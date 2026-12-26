// Published games only: starts the fake headset, and shows the code to type on the real one.
const streamPanel = here => {
  const box = document.createElement("div"), root = box.attachShadow({ mode: "open" }), address = here.replace(/^https?:\/\//, "");
  root.innerHTML = `<style>
    section{position:fixed;inset:0;z-index:2147483647;display:grid;place-content:center;justify-items:center;gap:18px;padding:24px;background:#15181af2;color:#f3f4f4;font:18px/1.4 system-ui;text-align:center}
    h1{font-size:34px;line-height:1.1;margin:0}p{margin:0;max-width:30em;color:#c3c9cc}strong{color:#fff;font-size:22px;overflow-wrap:anywhere}
    output{font:600 72px/1 ui-monospace,monospace;letter-spacing:.12em;padding:20px 12px 20px 24px;border-radius:16px;background:#fff;color:#15181a}a{color:#9dbcf8}[hidden]{display:none}
  </style><section role="dialog" aria-label="Play on your headset"><h1>Play on your headset</h1><p id="how">On the headset, open<br><strong></strong><br>and type this code:</p><output hidden></output><p id="state" role="status">Getting a code…</p><a>Back to the game</a></section>`;
  const $ = s => root.querySelector(s), back = new URL(location.href), show = () => { if (document.body && !box.isConnected) document.body.append(box); };
  back.searchParams.delete("webxr-stream");
  $("a").href = back.href;
  $("strong").textContent = address;
  addEventListener("DOMContentLoaded", show);
  let awake = null;
  const code = (text, note) => { show(); box.hidden = false; $("output").hidden = $("#how").hidden = !text; $("output").textContent = text || ""; $("#state").textContent = note; };
  return (state, digits, problem) => {
    if (state === "waiting") code(digits, problem || "A headset that has been here before connects by itself. Keep this window open while you play.");
    else if (state === "offline") code("", "Can't reach the pairing service. Check the internet connection. Trying again…");
    else if (state === "unsupported") code("", "This browser can't stream the game. Open this page in Chrome on your computer.");
    else if (state === "connected") { box.hidden = true; navigator.wakeLock?.request("screen").then(l => { awake?.release(); awake = l; }).catch(() => {}); } // keep the computer awake
  };
};
