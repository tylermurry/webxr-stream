import type { Options } from "./index.js";
interface Plugin { name: string; configResolved(config: any): void; configureServer(server: any): void; buildStart(this: any): void; transformIndexHtml: { order: "post"; handler(html: string, context: any): any } }
/** Vite plugin that streams the game to a headset, from the dev server and from the published game. */
export default function stream(options?: Options & {
  /** Page to open, such as "/?level=2". Default "/". */
  path?: string;
  /** What `vite build` adds, so players can stream your published game. `false` adds nothing. Default true. */
  publish?: boolean | {
    /** Show the "Play on headset" button. Without it, link to the game's address with `?webxr-stream`. Default true. */
    button?: boolean;
    /** MQTT server that passes the pairing messages, starting with wss://. Default: a free public one. */
    signal?: string;
  };
}): Plugin;
