// Published games only: the first script on the page. Adds a button that opens the game for streaming,
// and loads the fake headset before the game when the address has ?webxr-stream.
(() => {
  const here = new URL("./", document.currentScript.src).href, settings = JSON.parse(document.currentScript.dataset.settings || "{}");
  if (window.top !== window) return;
  if (new URLSearchParams(location.search).has("webxr-stream")) return document.write(`<script src="${here}host.js"><\/script>`); // runs before the rest of the page
  const agent = navigator.userAgent, onHeadset = /OculusBrowser|Quest|Pico|Wolvic|HeadsetBrowser/i.test(agent);
  if (settings.button === false || (!onHeadset && /Android|iPhone|iPad|Mobile/i.test(agent))) return;
  addEventListener("DOMContentLoaded", () => {
    const box = document.createElement("div"), root = box.attachShadow({ mode: "open" }), a = document.createElement("a"), to = new URL(location.href);
    to.searchParams.set("webxr-stream", "");
    a.href = onHeadset ? here : to.href;
    a.textContent = onHeadset ? "Stream from your computer" : "Play on headset";
    root.innerHTML = "<style>a{position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:12px 18px;border-radius:10px;background:#15181a;color:#fff;font:600 15px system-ui;text-decoration:none;box-shadow:0 0 0 1px #ffffff40}a:hover{background:#2a3034}a:focus-visible{outline:3px solid #3f7ff0;outline-offset:2px}</style>";
    root.append(a);
    document.body.append(box);
  });
})();
