import type { Options } from "./index.js";
/** Vite plugin that streams the game to a headset while the dev server runs. */
export default function stream(options?: Options & {
  /** Page to open, such as "/?level=2". Default "/". */
  path?: string;
}): { name: string; apply: "serve"; configureServer(server: any): void };
