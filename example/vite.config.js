import { defineConfig } from "vite";
import stream from "webxr-stream/vite";

export default defineConfig({ plugins: [stream({ stats: true })] });
