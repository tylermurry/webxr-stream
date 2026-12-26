// Runs in the headset's browser: sends head and controller movement, shows the pictures that come back, plays the sound.
const published = window.webxrStreamSignal; // set on the page of a published game, which pairs without a server
const $ = id => document.getElementById(id);
let ws, gameUp = false, replaced = false, session = null, begin = null, note = "", playing = false; // playing: pictures are arriving
let version = null, codecs = [], decoder = null, config = null, needKey = true, ready = [], waits = [], done = 0, id = 0, sources = [], lags = [], decodes = [], freeze = 0, lastShown = 0, shown = 0, shape = null, askFps = null, wantFps = 90, usualFps = 90, fps = 72;
let landed = [], decoded = []; // timing of each picture since the last pose, for the computer's bitrate control
const poses = new Map(), arrived = new Map(), received = new Map();
const send = o => ws?.readyState === 1 && ws.send(JSON.stringify(o));
const round = (m, p = 5) => Array.from(m, v => +v.toFixed(p));

function ui(text) {
  $("enter").disabled = ws?.readyState !== 1 || !!session || !navigator.xr;
  if (published && ws?.readyState !== 1 && !text) return; // the pairing text stays
  $("status").textContent = text || (!navigator.xr ? "This browser has no WebXR. Open this page in your headset's browser." : replaced ? "This page is open in another tab." : ws?.readyState !== 1 ? "Connecting to your computer…" : session ? (playing ? "Playing in VR" : note) : gameUp ? "Your game is ready." : "Connected. The game is opening on your computer.");
}

const socket = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/`;
async function connect() {
  if (published) return find();
  let paired, build;
  try { ({ paired, build } = await (await fetch("/pair", { cache: "no-store" })).json()); } catch { ui(); return setTimeout(connect, 1000); }
  if (version && build !== version) return location.reload(); // the computer was updated while this page was open
  version = build;
  $("pair").hidden = paired; $("enter").hidden = !paired;
  if (!paired) { session?.end(); $("status").textContent = "Enter the code shown in the terminal on your computer."; return $("code").focus(); }
  ws = new WebSocket(`${socket}headset`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => ui();
  ws.onclose = e => { gameUp = false; replaced = e.code === 4000; note = "Connection lost. Reconnecting…"; ui(); if (!replaced) setTimeout(connect, 1000); };
  ws.onmessage = e => typeof e.data === "string" ? message(JSON.parse(e.data)) : picture(e.data);
}
// Published games: look for the computer this headset knows, or use the code that was typed.
function find(code) {
  const known = streamLink.paired();
  ws = null;
  $("pair").hidden = false; $("enter").hidden = true;
  if (!code && !known) { $("status").textContent = "Open the game on your computer, choose “Play on headset” and type the code here."; return $("code").focus(); }
  const link = ws = streamLink.headset({ signal: published, app: new URL("./", location.href).href, code });
  $("status").textContent = code ? "Connecting…" : "Looking for your computer. Open the game there and choose “Play on headset”, or type a new code.";
  link.onopen = () => { $("pair").hidden = true; $("enter").hidden = false; ui(); };
  link.onmessage = e => typeof e.data === "string" ? message(JSON.parse(e.data)) : picture(e.data);
  link.onsound = data => hear?.(data);
  link.onclose = ({ reason }) => {
    if (ws !== link) return; // a newer try took over
    gameUp = false; playing = false; note = "Connection lost. Reconnecting…";
    if (reason === "code" || (reason === "network" && code)) { ws = null; $("status").textContent = reason === "code" ? "No computer is showing that code. Check it and try again." : "Found your computer, but couldn't connect. Check that both are on the same Wi-Fi, and not a guest network."; return; }
    setTimeout(() => ws === link && find(), 1000);
  };
}
$("pair").onsubmit = async e => {
  e.preventDefault();
  if (published) {
    const code = $("code").value.replace(/\D/g, ""), old = ws;
    $("code").value = "";
    if (code.length !== 6) return $("status").textContent = "The code has 6 digits.";
    find(code);
    return old?.close();
  }
  const answer = await fetch("/pair", { method: "POST", body: $("code").value.replace(/\D/g, "") }).catch(() => null);
  $("code").value = "";
  if (answer?.ok) connect();
  else $("status").textContent = answer?.status === 429 ? "Too many tries. Wait 30 seconds, then use the new code in the terminal." : answer ? "That code didn't match. Check the terminal: it changes after 5 tries." : "Couldn't reach your computer. Try again.";
};
function message(m) {
  if (m.type === "peer") { gameUp = m.up; playing = false; note = m.up ? "Starting your game…" : "Waiting for the game…"; ui(); if (m.up) begin?.(); }
  else if (m.type === "ready") { setShape(m.shape); makeDecoder(); }
  else if (m.type === "room") streamLink.remember(m.room);
  else if (m.type === "settings") { wantFps = m.fps; if (m.usual) usualFps = m.fps; askFps?.(); }
  else if (m.type === "note") { note = m.text; ui(m.text); }
  else if (m.type === "ended") session?.end();
  else if (m.type === "pulse") for (const s of sources) if (keyOf(s) === m.key) s.gamepad?.hapticActuators?.[0]?.pulse(m.a, m.ms)?.catch?.(() => {});
}

// A short name for each input source that stays the same while it exists.
const keys = new WeakMap();
let lastKey = 0;
const keyOf = s => { if (!keys.has(s)) keys.set(s, `i${++lastKey}`); return keys.get(s); };

// ---- pictures ----
function clearPictures() { ready.forEach(f => f.close()); ready = []; waits = []; arrived.clear(); received.clear(); landed = []; decoded = []; }
function makeDecoder() {
  if (decoder && decoder.state !== "closed") decoder.close();
  clearPictures(); needKey = true;
  const mine = decoder = new VideoDecoder({
    error(e) { console.error(e); if (mine === decoder && session) setTimeout(() => { if (mine === decoder && session) { makeDecoder(); send({ type: "key" }); } }, 100); },
    output(f) {
      if (mine !== decoder) return f.close();
      done = Math.max(done, f.timestamp / 1000); // the computer waits when too many pictures aren't decoded yet
      arrived.set(f.timestamp / 1000, performance.now());
      const came = received.get(f.timestamp / 1000);
      if (came) { const took = performance.now() - came; decodes.push(took); decoded.push(+took.toFixed(1)); }
      for (const k of received.keys()) if (k <= f.timestamp / 1000) received.delete(k);
      ready.push(f);
      while (ready.length > 2) ready.shift().close(); // one to show and one spare, so uneven arrival doesn't lose pictures
    },
  });
  decoder.configure(config);
}
function setShape(s) { shape = s; config = { codec: s.codec, codedWidth: s.w, codedHeight: s.h, optimizeForLatency: true, hardwareAcceleration: "prefer-hardware" }; }
function picture(data) {
  const n = new DataView(data).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, n))), p = poses.get(h.id);
  landed.push([h.id, +performance.now().toFixed(1)]);
  if (decoder?.state !== "configured" || (needKey && !h.key)) { done = Math.max(done, h.id); return; }
  needKey = false;
  if (h.shape && (h.shape.w !== shape.w || h.shape.h !== shape.h)) { setShape(h.shape); decoder.configure(config); } // the computer changed the picture size
  if (p) p.shape = shape;
  received.set(h.id, performance.now());
  decoder.decode(new EncodedVideoChunk({ type: h.key ? "key" : "delta", timestamp: h.id * 1000, data: new Uint8Array(data, 4 + n) }));
}
function nextPicture(now) {
  // Every recent picture waited over a whole refresh, so the spare only adds lag: drop it.
  if (ready.length > 1 && waits.length >= fps >> 2 && Math.min(...waits) > 1000 / fps + 1) { ready.shift().close(); waits = []; }
  if (!ready.length) { waits = []; return null; }
  const f = ready.shift(), k = f.timestamp / 1000;
  waits.push(now - (arrived.get(k) ?? now));
  if (waits.length > fps >> 2) waits.shift();
  for (const a of arrived.keys()) if (a <= k) arrived.delete(a);
  return f;
}

// ---- drawing ----
const gl = $("view").getContext("webgl2", { xrCompatible: true, antialias: false, alpha: false });
function program(vs, fs) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const o = gl.createShader(t); gl.shaderSource(o, "#version 300 es\nprecision highp float;" + s); gl.compileShader(o); gl.attachShader(p, o); }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  return { p, u: Object.fromEntries(Array.from({ length: gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) }, (_, i) => gl.getActiveUniform(p, i).name).map(n => [n, gl.getUniformLocation(p, n)])) };
}
function texture() {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return t;
}
// Turns each screen point into a direction, rotates it into the head pose the picture was drawn for, and looks it up there.
// With a depth map it also moves each point: a fine grid asks what each screen point shows from where the head is now. It tries distances
// from near to far and takes the first one where the picture really has something, so near things keep their edges.
const GRID = 180, STEPS = 20;
const video = program(`uniform vec4 now,old; uniform mat3 turn; uniform vec3 moved; uniform float side; uniform sampler2D near,smoothNear; out vec3 d;
  vec3 ray;
  vec3 seen(float close){ return moved*close+ray*(1.+moved.z*close)/-ray.z; } // where a thing at 1/close meters was in the picture
  vec2 spot(vec3 p){ return vec2((clamp((old.x*p.x+old.z*p.z)/-p.z*.5+.5,.004,.996)+side)*.5,(old.y*p.y+old.w*p.z)/-p.z*.5+.5); }
  float closeness(sampler2D map, float close){ vec3 p=seen(close); if(p.z>=-.01) return 0.; float v=textureLod(map,spot(p),0.).r; return v/max(1.-v,.2); }
  void main(){ vec2 n=vec2(gl_VertexID%${GRID + 1},gl_VertexID/${GRID + 1})/${GRID}.*2.-1.;
    ray=turn*vec3((n.x+now.z)/now.x,(n.y+now.w)/now.y,-1.); d=ray; gl_Position=vec4(n,0,1);
    if(moved==vec3(0)||ray.z>=-.01) return;
    const float gap=4./${STEPS}.; float close=-1., beside=0.; bool behind=false;
    for(int i=0;i<=${STEPS};i++){ float c=4.-float(i)*gap, v=closeness(near,c); if(v<c-.001){ if(!behind) beside=c; continue; } if(v-c<gap*1.2&&abs(closeness(near,v)-v)<gap*.4){ close=v; break; } behind=true; }
    if(close<0.){ d=seen(beside); return; } // the picture never saw this, because something was in front of it: use the background right beside that
    for(int i=0;i<3;i++){ float v=closeness(near,close); if(abs(v-close)<gap) close=v; }
    float v=closeness(smoothNear,close); if(abs(v-close)<.06) close=v;
    d=seen(close); }`,
`uniform vec4 old; uniform vec2 size; uniform float side; uniform vec2 from,to; uniform vec3 ax,ay; uniform sampler2D tex; in vec3 d; out vec4 c;
  float squeeze(float s, vec3 k, float S, float E) { // the reverse of toSource in host.js
    bool low=s<k.x; float M=low?k.y:E-k.y-k.z, L=low?k.x:S-k.x-k.z, x=low?k.x-s:s-k.x-k.z;
    if(x<=0.) return k.y+s-k.x;
    float q=(L-M)/(M*M), t=q>1e-9?(sqrt(1.+4.*q*x)-1.)/(2.*q):x; return low?k.y-t:k.y+k.z+t; }
  void main(){ if(d.z>=-.01){c=vec4(0,0,0,1);return;} vec2 n=vec2(old.x*d.x+old.z*d.z,old.y*d.y+old.w*d.z)/-d.z; vec2 s=clamp(n*.5+.5,0.,1.)*from, e=clamp(vec2(squeeze(s.x,ax,from.x,to.x),squeeze(s.y,ay,from.y,to.y)),vec2(1.),to-1.); c=vec4(texture(tex,vec2((e.x+side*to.x)/size.x,(to.y-e.y)/size.y)).rgb,1); }`);
// Unpacks the depth map from the strip below the picture into a small texture of its own.
const CELLS = 160, unpack = program(`void main(){ gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0,1); }`,
`uniform sampler2D tex; uniform vec2 size; uniform float top; uniform int bands; out vec4 c;
  float cell(ivec2 p,int side){ p=clamp(p,0,${CELLS - 1}); int each=(${CELLS}+bands-1)/bands;
    vec2 at=vec2(((side*bands+p.y/each)*${CELLS}+p.x)*2+1,top+float(p.y%each*2+1)); return texture(tex,at/size).r; }
  void main(){ ivec2 p=ivec2(gl_FragCoord.xy); int side=p.x/${CELLS}; p.x%=${CELLS};
    float own=cell(p,side), most=own; for(int i=0;i<25;i++) most=max(most,cell(p+ivec2(i%5-2,i/5-2),side)); // widen near things by 2 cells, so their edges and thin lines move in one piece
    float v=most-own>.03?most:own; c=vec4(v<.012?0.:v); }`);
const corners = new Uint16Array(GRID * GRID * 6);
for (let y = 0, k = 0; y < GRID; y++) for (let x = 0; x < GRID; x++, k += 6) { const a = y * (GRID + 1) + x, b = a + GRID + 1; corners.set([a, a + 1, b, a + 1, b + 1, b], k); }
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW);
const exact = gl.createSampler();
for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.samplerParameteri(exact, k, gl.NEAREST);
const nearTex = texture(), nearTarget = gl.createFramebuffer();
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, CELLS * 2, CELLS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
gl.bindFramebuffer(gl.FRAMEBUFFER, nearTarget); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, nearTex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
function readDepth({ w, h, eye, bands }) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, nearTarget); gl.viewport(0, 0, CELLS * 2, CELLS); gl.useProgram(unpack.p);
  gl.uniform2f(unpack.u.size, w, h); gl.uniform1f(unpack.u.top, eye[1]); gl.uniform1i(unpack.u.bands, bands);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
const movedBetween = (was, is) => [0, 4, 8].map(c => was[c] * (is[12] - was[12]) + was[c + 1] * (is[13] - was[13]) + was[c + 2] * (is[14] - was[14])); // in the old view's directions
const panel = program(`uniform mat4 view; uniform vec4 now; out vec2 uv;
  void main(){ uv=vec2(gl_VertexID&1,gl_VertexID>>1); vec3 v=(view*vec4((uv.x-.5)*1.6,1.4+(uv.y-.5)*.4,-2.,1)).xyz; gl_Position=vec4(now.x*v.x+now.z*v.z,now.y*v.y+now.w*v.z,0,-v.z); }`,
`uniform sampler2D tex; in vec2 uv; out vec4 c; void main(){ c=texture(tex,vec2(uv.x,1.-uv.y)); }`);
const videoTex = texture(), panelTex = texture(), text = document.createElement("canvas"), tx = text.getContext("2d");
text.width = 1024; text.height = 256;
let drawnNote = "";
function drawNote() {
  gl.bindTexture(gl.TEXTURE_2D, panelTex);
  if (note === drawnNote) return;
  drawnNote = note;
  tx.fillStyle = "#1d2225"; tx.fillRect(0, 0, 1024, text.height);
  tx.fillStyle = "#fff"; tx.font = "600 44px system-ui"; tx.textAlign = "center"; tx.textBaseline = "middle"; 
  const lines = [""];
  for (const word of note.split(" ")) { const longer = `${lines.at(-1)} ${word}`.trim(); if (lines.at(-1) && tx.measureText(longer).width > 960) lines.push(word); else lines[lines.length - 1] = longer; }
  lines.forEach((l, i) => tx.fillText(l, 512, text.height / 2 + (i - (lines.length - 1) / 2) * 54, 980));
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, text);
}
const lens = p => [p[0], p[5], p[8], p[9]];
const turnBetween = (was, is) => { const o = new Float32Array(9); for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = was[r * 4] * is[c * 4] + was[r * 4 + 1] * is[c * 4 + 1] + was[r * 4 + 2] * is[c * 4 + 2]; return o; };

// ---- sound ----
let audio = null, hear = null;
async function startSound() {
  if (audio) return audio.resume();
  audio = new AudioContext({ latencyHint: "interactive" });
  audio.resume();
  const code = `registerProcessor("stream-play", class extends AudioWorkletProcessor {
    constructor() { super(); this.s = new Map(); this.port.onmessage = e => { e.data.onmessage = m => this.add(m.data); }; }
    add(data) {
      const d = new DataView(data), id = d.getUint32(0, true), rate = d.getUint32(4, true), pcm = new Int16Array(data, 8), n = pcm.length / 2;
      let s = this.s.get(id);
      if (!s) this.s.set(id, s = { rate, size: rate, buf: new Float32Array(rate * 2), w: 0, r: 0, on: false, target: 0.04, fill: 0.04 });
      s.done = !n; s.idle = 0;
      for (let i = 0; i < n; i++) { const k = (s.w + i) % s.size * 2; s.buf[k] = pcm[i * 2] / 32768; s.buf[k + 1] = pcm[i * 2 + 1] / 32768; }
      s.w += n;
      if ((s.w - s.r) / rate > s.target + 0.12) s.r = s.w - s.target * rate; // too far behind: skip ahead
    }
    process(_, [out]) {
      const [L, R] = out;
      for (const [id, s] of this.s) {
        const have = (s.w - s.r) / s.rate;
        if (!s.on) { if (have >= s.target) { s.on = true; s.fill = have; } else { if (++s.idle > 4000) this.s.delete(id); continue; } }
        s.fill += (have - s.fill) * 0.01;
        const step = s.rate / sampleRate * (1 + Math.max(-0.01, Math.min(0.01, (s.fill - s.target) * 0.25))); // nudge the speed to follow the computer's clock
        for (let i = 0; i < L.length; i++) {
          const f = Math.floor(s.r);
          if (f + 1 >= s.w) { s.on = false; if (!s.done) s.target = Math.min(s.target + 0.01, 0.1); break; } // ran dry: keep a little more next time
          const t = s.r - f, a = f % s.size * 2, b = (f + 1) % s.size * 2;
          L[i] += s.buf[a] + (s.buf[b] - s.buf[a]) * t; R[i] += s.buf[a + 1] + (s.buf[b + 1] - s.buf[a + 1]) * t; s.r += step;
        }
      }
      return true;
    } });`;
  await audio.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const player = new AudioWorkletNode(audio, "stream-play", { numberOfInputs: 0, outputChannelCount: [2] }), ch = new MessageChannel();
  if (published) hear = data => ch.port1.postMessage(data, [data]);
  else new Worker(URL.createObjectURL(new Blob([`onmessage = e => { const out = e.data; const go = () => { const ws = new WebSocket("${socket}headset-audio"); ws.binaryType = "arraybuffer"; ws.onmessage = m => { if (typeof m.data !== "string") out.postMessage(m.data, [m.data]); }; ws.onclose = c => { if (c.code !== 4000) setTimeout(go, 1000); }; }; go(); };`], { type: "text/javascript" }))).postMessage(ch.port1, [ch.port1]);
  player.port.postMessage(ch.port2, [ch.port2]);
  player.connect(audio.destination);
}

// ---- VR ----
async function enterVR() {
  startSound().catch(e => console.error("sound:", e));
  const S = session = await navigator.xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor", "hand-tracking"] });
  const pinching = new Set(); // hands may have no buttons, only select events
  for (const t of ["selectstart", "selectend"]) S.addEventListener(t, e => pinching[t === "selectstart" ? "add" : "delete"](e.inputSource));
  note = gameUp ? "Starting your game…" : "Opening the game on your computer…"; playing = false;
  ui();
  send({ type: "open" });
  S.addEventListener("end", () => { send({ type: "stop" }); session = begin = askFps = null; if (decoder && decoder.state !== "closed") decoder.close(); decoder = null; clearPictures(); poses.clear(); audio?.suspend(); ui(); });
  S.addEventListener("visibilitychange", () => { send({ type: "visibility", state: S.visibilityState }); if (S.visibilityState === "hidden") audio?.suspend(); else audio?.resume(); });
  await gl.makeXRCompatible();
  // Browsers often start with fewer pixels than the screen has, and not all of them say how many that is. So ask for more: what the browser calls native, or about 2100 per eye.
  const makeLayer = framebufferScaleFactor => new XRWebGLLayer(S, gl, { antialias: false, alpha: false, depth: false, framebufferScaleFactor });
  const native = XRWebGLLayer.getNativeFramebufferScaleFactor?.(S) || 1;
  let layer = makeLayer(1);
  const usual = layer.framebufferWidth, asked = Math.min(1.5, Math.max(1, native, Math.min(1.25, 4200 / usual)));
  if (asked > 1.02) try { layer = makeLayer(asked); } catch (e) { console.error("larger picture:", e); }
  if ("fixedFoveation" in layer) layer.fixedFoveation = 0;
  S.updateRenderState({ baseLayer: layer });
  const local = await S.requestReferenceSpace("local"), floor = await S.requestReferenceSpace("local-floor").catch(() => null), base = floor || local;
  const guess = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.6, 0, 1]; // no floor: assume a standing height
  let current = null, second = 0;
  const joints = hand => { // all 25 finger joints, or nothing while the hand is out of sight
    const list = [...hand.values()], m = new Float32Array(400), size = new Float32Array(25);
    if (!lastFrame.fillPoses(list, base, m) || !lastFrame.fillJointRadii(list, size)) return { j: null };
    if (!floor) for (let i = 13; i < 400; i += 16) m[i] += 1.6;
    return { j: round(m, 4), jr: round(size, 4) };
  };
  let lastFrame = null;
  wantFps = usualFps; // the computer may have asked for less last time
  askFps = () => S.supportedFrameRates?.length && S.updateTargetFrameRate?.([...S.supportedFrameRates].sort((a, b) => Math.abs(a - wantFps) - Math.abs(b - wantFps))[0])?.catch?.(() => {});
  askFps();
  S.addEventListener("frameratechange", () => { if (S.frameRate) { fps = S.frameRate; if (begin) send({ type: "rate", fps }); } });
  const gaps = []; // browsers that don't say their refresh rate: time the first frames
  let before = 0, asking = false;
  const setUp = async (view, centers) => {
    const even = v => Math.round(v / 16) * 16, w = even(view.width), h = even(view.height);
    codecs = [];
    for (const [name, codec] of [["hevc", w * 2 * h > 8912896 ? "hev1.1.6.L156.B0" : "hev1.1.6.L153.B0"], ["h264", "avc1.640034"]]) if ((await VideoDecoder.isConfigSupported({ codec, codedWidth: w * 2, codedHeight: h }).catch(() => ({}))).supported) codecs.push(name);
    if (session !== S) return;
    begin = () => { current = null; playing = false; lastShown = 0; clearPictures(); needKey = true; send({ type: "start", w, h, fps, codecs, centers, layer: { usual, native: +native.toFixed(2), asked: +asked.toFixed(2), got: layer.framebufferWidth } }); };
    if (gameUp) begin();
  };
  S.requestAnimationFrame(function draw(time, frame) {
    S.requestAnimationFrame(draw);
    lastFrame = frame;
    const now = performance.now(), pose = frame.getViewerPose(base);
    if (!pose) return;
    const at = m => { if (floor) return round(m); const o = round(m); o[13] += 1.6; return o; };
    if (!asking) {
      if (before) gaps.push(time - before);
      before = time;
      if (S.frameRate) fps = S.frameRate;
      else if (gaps.length >= 20) fps = Math.round(1000 / gaps.sort((a, b) => a - b)[10]);
      if (S.frameRate || gaps.length >= 20) { asking = true; setUp(layer.getViewport(pose.views[0]), pose.views.map(({ projectionMatrix: p }) => [(1 - p[8]) / 2, (1 - p[9]) / 2])); }
    }
    if (gameUp && decoder) {
      sources = [...S.inputSources];
      const c = {}, bits = (b, k) => b.reduce((n, x, i) => n | !!x?.[k] << i, 0);
      for (const s of sources) {
        if (s.targetRayMode === "screen") continue;
        const r = frame.getPose(s.targetRaySpace, base), g = s.gripSpace && frame.getPose(s.gripSpace, base), b = s.gamepad?.buttons.length ? [...s.gamepad.buttons] : [{ value: +pinching.has(s), pressed: pinching.has(s), touched: pinching.has(s) }];
        if (r) c[keyOf(s)] = { hd: s.handedness, m: s.targetRayMode, r: at(r.transform.matrix), g: at((g || r).transform.matrix), b: b.map(x => +(x?.value ?? 0).toFixed(3)), p: bits(b, "pressed"), t: bits(b, "touched"), a: Array.from(s.gamepad?.axes || [], x => +(x ?? 0).toFixed(3)), f: [...s.profiles], ...(s.hand && joints(s.hand)) };
      }
      const v = pose.views.map(x => ({ m: round(x.transform.matrix), p: round(x.projectionMatrix, 6) })), l = floor && frame.getPose(local, floor);
      poses.set(++id, { now, v }); poses.delete(id - 200);
      send({ type: "pose", id, done, t: time, h: at(pose.transform.matrix), lo: l ? round(l.transform.matrix) : guess, v: v.map(x => ({ m: at(x.m), p: x.p })), c, landed, decoded });
      landed = []; decoded = [];
    }
    const f = nextPicture(now);
    if (f) {
      const p = poses.get(f.timestamp / 1000);
      gl.bindTexture(gl.TEXTURE_2D, videoTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f);
      f.close();
      if (p) { current = p; if (p.shape.bands) readDepth(p.shape); shown++; if (lastShown) freeze = Math.max(freeze, now - lastShown); lastShown = now; if (!playing) { playing = true; ui(); } lags.push((frame.predictedDisplayTime ?? now + 1500 / fps) - p.now); }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0.05, 0.06, 0.07, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const live = current && gameUp;
    if (live) { gl.useProgram(video.p); gl.bindTexture(gl.TEXTURE_2D, videoTex); gl.uniform2f(video.u.from, ...current.shape.from); gl.uniform2f(video.u.to, ...current.shape.eye); gl.uniform2f(video.u.size, current.shape.w, current.shape.h); gl.uniform1i(video.u.near, 1); gl.uniform1i(video.u.smoothNear, 2); gl.bindSampler(1, exact); for (const unit of [gl.TEXTURE2, gl.TEXTURE1]) { gl.activeTexture(unit); gl.bindTexture(gl.TEXTURE_2D, nearTex); } gl.activeTexture(gl.TEXTURE0); }
    else { gl.useProgram(panel.p); drawNote(); }
    pose.views.forEach((v, i) => {
      const vp = layer.getViewport(v), u = live ? video.u : panel.u;
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      gl.uniform4fv(u.now, lens(v.projectionMatrix));
      if (live) { gl.uniform4fv(u.old, lens(current.v[i].p)); gl.uniformMatrix3fv(u.turn, false, turnBetween(current.v[i].m, v.transform.matrix)); gl.uniform1f(u.side, i); gl.uniform3f(u.moved, ...(current.shape.bands ? movedBetween(current.v[i].m, v.transform.matrix) : [0, 0, 0])); gl.uniform3f(u.ax, ...current.shape.axes[i][0]); gl.uniform3f(u.ay, ...current.shape.axes[i][1]); gl.drawElements(gl.TRIANGLES, GRID * GRID * 6, gl.UNSIGNED_SHORT, 0); }
      else { const m = v.transform.inverse.matrix; if (!floor) { m[12] -= m[4] * 1.4; m[13] -= m[5] * 1.4; m[14] -= m[6] * 1.4; } gl.uniformMatrix4fv(u.view, false, m); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
    });
    if (now - second > 1000) {
      const at = (list, part) => Math.round(list.sort((a, b) => a - b)[Math.floor(list.length * part)] ?? 0);
      if (second && lags.length) send({ type: "stats", shown: Math.round(shown * 1000 / (now - second)), lag: at(lags, 0.5), lagWorst: at(lags, 0.95), freeze: Math.round(freeze), decode: at(decodes, 0.5) });
      second = now; shown = 0; lags = []; decodes = []; freeze = 0;
    }
  });
}
$("enter").onclick = () => enterVR().catch(e => { console.error(e); const s = session; session = null; s?.end().catch(() => {}); ui(`Could not start VR: ${e.message}`); });

if (window.VideoDecoder) { connect(); ui(); }
else $("status").textContent = "This browser can't decode the video (it has no WebCodecs). Open this page over HTTPS in an up-to-date browser.";
