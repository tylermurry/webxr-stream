// vite.config.js: plugins: [stream()]
import { start } from "./index.js";

export default function stream({ path = "/", ...options } = {}) {
  return {
    name: "webxr-stream",
    apply: "serve",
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
  };
}
