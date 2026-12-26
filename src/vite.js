// vite.config.js: plugins: [stream()]
import { check, defaults, start, tidy } from "./index.js";
import { folder, publishedFiles, signal } from "./published.js";

export default function stream({ path = "/", publish = true, ...options } = {}) {
  const site = publish && { button: true, signal, ...(publish === true ? {} : publish) };
  let building = false, base = "/";
  return {
    name: "webxr-stream",
    configResolved(config) { building = !!site && config.command === "build" && !config.build.ssr; base = config.base; },

    // vite dev: this computer runs a small server that the headset connects to
    configureServer(server) {
      const http = server.httpServer;
      if (!http) return;
      let running = null;
      http.once("listening", () => setTimeout(() => { // Vite fills in its URLs just after it starts listening
        const base = server.resolvedUrls?.local[0] || `http${server.config.server.https ? "s" : ""}://localhost:${http.address().port}/`;
        running = start(new URL(path.replace(/^\//, ""), base).href, options).catch(e => { server.config.logger.error(`  [webxr-stream] ${e.message}`); return null; });
      }, 200));
      http.once("close", async () => (await running)?.stop());
      process.once("exit", () => running?.then(r => r?.stop()));
    },

    // vite build: the published game is only files, so it gets a page and scripts that pair without a server
    buildStart() {
      if (!building) return;
      const o = tidy({ ...defaults, ...options });
      check(o);
      if (!/^wss:\/\//.test(site.signal)) throw Error(`"publish.signal" must be an address that starts with wss://`);
      for (const [name, source] of Object.entries(publishedFiles(o, site.signal))) this.emitFile({ type: "asset", fileName: folder + name, source });
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { path: page }) {
        if (!building) return;
        const up = base === "" || base === "./" ? "../".repeat(page.replace(/^\//, "").split("/").length - 1) || "./" : base; // pages in folders, when the base is relative
        return [{ tag: "script", attrs: { src: `${up}${folder}boot.js`, "data-settings": JSON.stringify({ button: site.button }) }, injectTo: "head-prepend" }];
      },
    },
  };
}
