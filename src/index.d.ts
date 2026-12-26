export interface Options {
  /** Port the headset connects to. Default 8123. */
  port?: number;
  /** Let headsets on the network connect. Default true. */
  lan?: boolean;
  /** Video format. Default "auto". */
  codec?: "auto" | "hevc" | "h264";
  /** Highest video bitrate. By default it finds the most that fits, up to 300. */
  mbps?: number | null;
  /** Refresh rate to ask the headset for. Default 90. */
  fps?: number;
  /** Full detail in the middle and less at the edges. Default true. */
  foveation?: boolean;
  /** Keep things in place when the head moves, using the game's depth buffer. Default true. */
  depth?: boolean;
  /** Picture size. Default 1. */
  scale?: number;
  /** Follow the network, headset and computer. Default true. */
  adaptive?: boolean;
  /** Print live numbers in the terminal while playing. Default false. */
  stats?: boolean;
  /** Send sound to the headset. Default true. */
  sound?: boolean;
  /** CSS selector of the game's Enter VR button, if it isn't found automatically. */
  enter?: string | null;
  /** CSS selector, or a list of them, of buttons to press once before VR starts, such as "Enable sound". */
  click?: string | string[] | null;
  /** Path to Chrome, if it isn't found automatically. */
  chrome?: string | null;
}
export const defaults: Required<Options>;
/** Streams the game at this address until `stop()` is called. */
export function start(url: string, options?: Options): Promise<{ port: number; stop(): Promise<void> }>;

/** Live numbers for the last second. Times are in milliseconds. */
export interface StreamStats {
  /** Typical time from a movement to the picture showing it. */
  lag: number;
  /** The same for the worst 5% of pictures. */
  lagWorst: number;
  /** Pictures per second on the headset. */
  shown: number;
  /** Pictures per second sent by the computer. */
  drawn: number;
  /** The headset's refresh rate. */
  fps: number;
  /** Longest time without a new picture. */
  freeze: number;
  /** Time the game's code takes. */
  draw: number;
  /** Time the video encoder takes. */
  encode: number;
  /** Time the headset's decoder takes. */
  decode: number;
  /** From sending a picture until the headset says it has it. */
  network: number;
  /** How much longer than its recent best `network` is. */
  networkExtra: number;
  /** How much longer than its recent best `decode` is. */
  decodeExtra: number;
  /** Bitrate used. */
  mbps: number;
  /** Bitrate currently allowed. */
  targetMbps: number;
  /** The most the bitrate may reach. */
  maxMbps: number;
  /** What stops the bitrate rising, if anything. */
  heldBy: "network" | "headset" | "computer" | null;
  /** Picture size per eye as the game draws it. */
  width: number;
  height: number;
  /** Picture size per eye as sent. */
  sentWidth: number;
  sentHeight: number;
  /** Below 1 when the picture was made smaller to keep up. */
  scale: number;
  codec: "hevc" | "h264";
}
declare global {
  interface Window {
    /** Only there while the game is opened by webxr-stream. `stats` is null until streaming starts. */
    readonly webxrStream?: { readonly stats: StreamStats | null };
  }
}
