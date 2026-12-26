// Runs in the game page before the game. Pretends to be a WebXR headset driven by the real headset,
// then sends every drawn picture and all sound to it.
function streamHost(cfg) {
  if (window.top !== window || !location.protocol.startsWith("http")) return;

  // ---- transforms (column-major 4x4, rigid) ----
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const mul = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
  const inv = m => { const t = i => -(m[i * 4] * m[12] + m[i * 4 + 1] * m[13] + m[i * 4 + 2] * m[14]); return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, t(0), t(1), t(2), 1]; };
  function toQuat(m) {
    const [a, b, c] = [m[0], m[5], m[10]];
    let x, y, z, w;
    if (a + b + c > 0) { w = Math.sqrt(1 + a + b + c) / 2; x = (m[6] - m[9]) / (4 * w); y = (m[8] - m[2]) / (4 * w); z = (m[1] - m[4]) / (4 * w); }
    else if (a > b && a > c) { x = Math.sqrt(1 + a - b - c) / 2; w = (m[6] - m[9]) / (4 * x); y = (m[1] + m[4]) / (4 * x); z = (m[8] + m[2]) / (4 * x); }
    else if (b > c) { y = Math.sqrt(1 + b - a - c) / 2; w = (m[8] - m[2]) / (4 * y); x = (m[1] + m[4]) / (4 * y); z = (m[6] + m[9]) / (4 * y); }
    else { z = Math.sqrt(1 + c - a - b) / 2; w = (m[1] - m[4]) / (4 * z); x = (m[8] + m[2]) / (4 * z); y = (m[6] + m[9]) / (4 * z); }
    return { x, y, z, w };
  }
  class RigidTransform {
    constructor(p = {}, q = {}) {
      const { x: px = 0, y: py = 0, z: pz = 0 } = p;
      let { x = 0, y = 0, z = 0, w = 1 } = q;
      const l = Math.hypot(x, y, z, w) || 1; x /= l; y /= l; z /= l; w /= l;
      this.position = { x: px, y: py, z: pz, w: 1 };
      this.orientation = { x, y, z, w };
      this.matrix = new Float32Array([1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, px, py, pz, 1]);
    }
    get inverse() { return fromMatrix(inv(this.matrix)); }
  }
  const fromMatrix = m => new RigidTransform({ x: m[12], y: m[13], z: m[14] }, toQuat(m));

  // ---- fake WebXR ----
  let ws, pose = null, session = null, canvas = null, width = 0, height = 0, inVR = false, waiting = [], offer = null, inputs = {};
  let scale = 1, clock = null, fps = cfg.fps, rate = Math.min(cfg.mbps ?? 200, cfg.firstMbps ?? 200); // Mbps
  const say = o => {
    if (cfg.open && o.type === "log") console.info(`[webxr-stream] ${o.text}`);
    if (cfg.open && (o.type === "log" || o.type === "telemetry")) return; // meant for the terminal
    if (ws?.readyState === 1) ws.send(JSON.stringify(o));
  };
  const eyeW = () => Math.round(width / 2 * scale / 16) * 16, eyeH = () => Math.round(height * scale / 16) * 16;
  const event = (type, extra) => Object.assign(new Event(type), extra);

  class Space extends EventTarget { constructor(where) { super(); this.where = where; } } // where(pose) gives its place in floor coordinates, or null
  class ReferenceSpace extends Space {
    onreset = null;
    getOffsetReferenceSpace(t) { return new ReferenceSpace(p => mul(this.where(p), t.matrix)); }
  }
  const relative = (space, base, p) => { const a = space.where(p), b = base.where(p); return a && b ? fromMatrix(mul(inv(b), a)) : null; };
  const spaces = { viewer: p => p.h, local: p => p.lo, "local-floor": () => IDENTITY };

  class Layer { // the game draws straight into its own canvas, both eyes side by side, above a thin strip that holds the depth map
    constructor(s, gl) {
      canvas = gl.canvas; canvas.width = width; canvas.height = height + ROWS;
      if (depthMap?.gl !== gl) depthMap = { gl, draw: cfg.depth ? makeDepthMap(gl) : null };
      Object.assign(this, { framebuffer: null, framebufferWidth: width, framebufferHeight: height + ROWS, antialias: true, ignoreDepthValues: true, fixedFoveation: 0 });
    }
    getViewport(v) { return { x: v.eye === "left" ? 0 : eyeW(), y: height + ROWS - eyeH(), width: eyeW(), height: eyeH() }; }
    static getNativeFramebufferScaleFactor() { return 1; }
  }

  const finger = f => ["metacarpal", "phalanx-proximal", "phalanx-intermediate", "phalanx-distal", "tip"].map(p => `${f}-finger-${p}`);
  const JOINTS = ["wrist", "thumb-metacarpal", "thumb-phalanx-proximal", "thumb-phalanx-distal", "thumb-tip", ...["index", "middle", "ring", "pinky"].flatMap(finger)];
  const makeHand = key => new Map(JOINTS.map((jointName, i) => [jointName, Object.assign(new Space(p => p.c[key]?.j?.slice(i * 16, i * 16 + 16) || null), { jointName, radius: p => p.c[key]?.jr?.[i] ?? 0 })]));

  function makeInput(key, c) {
    const pulse = async (a, ms) => { say({ type: "pulse", key, a, ms }); return true; };
    const at = k => new Space(p => p.c[key]?.[k] || null);
    return { handedness: c.hd, targetRayMode: c.m, targetRaySpace: at("r"), gripSpace: at("g"), profiles: c.f, hand: "j" in c && session.enabledFeatures.includes("hand-tracking") ? makeHand(key) : null,
      gamepad: c.m !== "tracked-pointer" ? null : { id: "", index: -1, connected: true, mapping: "xr-standard", axes: [0, 0, 0, 0], buttons: Array.from({ length: c.b.length }, () => ({ pressed: false, touched: false, value: 0 })),
        hapticActuators: [{ type: "vibration", pulse, playEffect: async (_, e = {}) => { await pulse(Math.max(e.strongMagnitude || 0, e.weakMagnitude || 0), e.duration || 0); return "complete"; } }] } };
  }

  class Session extends EventTarget {
    visibilityState = "visible"; environmentBlendMode = "opaque"; interactionMode = "world-space"; isSystemKeyboardSupported = false;
    renderState = { depthNear: 0.1, depthFar: 1000, inlineVerticalFieldOfView: null, baseLayer: null, layers: [] };
    callbacks = new Map(); id = 0; ended = false;
    constructor(features) {
      super();
      this.enabledFeatures = features;
      for (const t of ["end", "visibilitychange", "inputsourceschange", "select", "selectstart", "selectend", "squeeze", "squeezestart", "squeezeend", "frameratechange"]) this.addEventListener(t, e => this["on" + t]?.(e));
    }
    get frameRate() { return fps; }
    get supportedFrameRates() { return new Float32Array([fps]); }
    get inputSources() { return Object.values(inputs).map(i => i.source); }
    requestAnimationFrame(f) { this.callbacks.set(++this.id, f); return this.id; }
    cancelAnimationFrame(id) { this.callbacks.delete(id); }
    async requestReferenceSpace(type) { if (!spaces[type]) throw new DOMException(`${type} is not supported`, "NotSupportedError"); return new ReferenceSpace(spaces[type]); }
    updateRenderState(s = {}) { this.renderState = { ...this.renderState, ...s }; }
    async updateTargetFrameRate() {}
    async end() { finish(this, true); }
  }
  function finish(s, tell) {
    if (!s || s.ended) return;
    s.ended = true; s.callbacks.clear();
    if (session === s) { session = null; canvas = null; inputs = {}; if (tell) { inVR = false; say({ type: "ended" }); } }
    s.dispatchEvent(event("end", { session: s }));
    card();
  }
  function begin(init = {}) {
    const ok = ["viewer", "local", "local-floor", "hand-tracking"], missing = (init.requiredFeatures || []).find(f => !ok.includes(f));
    if (missing) throw new DOMException(`${missing} is not supported while streaming`, "NotSupportedError");
    finish(session, false);
    return session = new Session([...new Set([...ok.slice(0, 2), ...(init.requiredFeatures || []), ...(init.optionalFeatures || []).filter(f => ok.includes(f))])]);
  }
  const vrOnly = mode => { if (mode !== "immersive-vr") throw new DOMException(`${mode} is not supported while streaming`, "NotSupportedError"); };
  const xr = Object.assign(new EventTarget(), {
    isSessionSupported: async mode => mode === "immersive-vr",
    async requestSession(mode, init) { vrOnly(mode); if (!inVR) { card("Now press Enter VR on the headset"); await new Promise(r => waiting.push(r)); } return begin(init); },
    async offerSession(mode, init) { vrOnly(mode); return new Promise((ok, no) => { offer = () => { offer = null; try { ok(begin(init)); } catch (e) { no(e); } }; }); },
  });
  Object.defineProperty(navigator, "xr", { get: () => xr, set() {}, configurable: false });
  for (const [k, v] of Object.entries({ XRRigidTransform: RigidTransform, XRWebGLLayer: Layer, XRSession: Session, XRSpace: Space, XRReferenceSpace: ReferenceSpace, XRWebGLBinding: undefined, XRMediaBinding: undefined }))
    Object.defineProperty(window, k, { value: v, writable: true, configurable: true });
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) if (C) C.prototype.makeXRCompatible = async () => {};

  function updateInputs(p) { // p.c holds every input the headset has now: controllers, hands, or a pinch that only exists while it lasts
    const added = [], removed = [], ending = [], fire = [];
    const drop = key => {
      const { source, down } = inputs[key];
      ["select", "squeeze"].forEach((name, i) => { if (down[i]) ending.push(...(source.targetRayMode === "transient-pointer" ? [[name, source]] : []), [name + "end", source]); });
      removed.push(source); delete inputs[key];
    };
    for (const [key, { source }] of Object.entries(inputs)) { const c = p.c[key]; if (!c || source.profiles.join() !== c.f.join() || source.targetRayMode !== c.m || source.handedness !== c.hd) drop(key); }
    for (const [key, c] of Object.entries(p.c)) {
      if (!inputs[key]) { inputs[key] = { source: makeInput(key, c), down: [] }; added.push(inputs[key].source); }
      const { source, down } = inputs[key], pad = source.gamepad;
      c.b.forEach((value, i) => {
        const pressed = !!(c.p >> i & 1), name = ["select", "squeeze"][i];
        if (name && pressed !== !!down[i]) fire.push(...(pressed ? [[name + "start", source]] : [[name, source], [name + "end", source]]));
        down[i] = pressed;
        if (pad) pad.buttons[i] = { value, pressed, touched: !!(c.t >> i & 1) };
      });
      if (pad) pad.axes = c.a;
    }
    return { added, removed, ending, fire };
  }

  // ---- depth map: how far away things are, so the headset can move them correctly when the head moves ----
  // Copies the game's own depth buffer, keeps the nearest thing in each of 160 x 160 cells per eye, and draws that as gray into the strip
  // at the bottom of the canvas: 1 pixel per cell, in 4 rows of 160 x 40 side by side for each eye. 0 is infinitely far.
  const CELLS = 160, ROWS = 40;
  let depthMap = null, drawing = false; // drawing: the game is drawing a picture right now
  function makeDepthMap(gl) {
    if (!(gl instanceof WebGL2RenderingContext) || !gl.getContextAttributes()?.depth) return null;
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, "void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1); }"], [gl.FRAGMENT_SHADER, `
      uniform highp sampler2D depth; uniform vec2 eye, lens; uniform float bottom; out vec4 color;
      void main() {
        ivec2 at = ivec2(gl_FragCoord.xy); if (at.x >= ${CELLS * 8}) { color = vec4(0, 0, 0, 1); return; }
        int side = at.x / ${CELLS * 4}, x = at.x % ${CELLS * 4};
        vec2 cell = vec2(x % ${CELLS}, x / ${CELLS} * ${ROWS} + at.y), corner = vec2(float(side) * eye.x, bottom);
        float near = 0.;
        for (int i = 0; i < 100; i++) {
          float z = texelFetch(depth, ivec2(corner + (cell + (vec2(i % 10, i / 10) + .5) / 10.) / ${CELLS}. * eye), 0).r;
          if (z < 1. && abs(z - .5) > 2e-7) near = max(near, (z * 2. - 1. + lens.x) / lens.y); // exactly .5 is an effect drawn over the whole screen, not a surface
        }
        near = clamp(near, 0., 4.); color = vec4(vec3(near / (near + 1.)), 1);
      }`]]) { const o = gl.createShader(type); gl.shaderSource(o, `#version 300 es\nprecision highp float; precision highp int;${code}`); gl.compileShader(o); gl.attachShader(program, o); }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn("[webxr-stream] depth map:", gl.getProgramInfoLog(program)); return null; }
    const at = Object.fromEntries(["eye", "lens", "bottom"].map(n => [n, gl.getUniformLocation(program, n)])), copy = gl.createTexture(), target = gl.createFramebuffer(), vao = gl.createVertexArray();
    let w = 0, h = 0, works = null;
    const formats = [[gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, gl.DEPTH_STENCIL_ATTACHMENT], [gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.DEPTH_ATTACHMENT], [gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, gl.DEPTH_ATTACHMENT], [gl.DEPTH32F_STENCIL8, gl.DEPTH_STENCIL, gl.FLOAT_32_UNSIGNED_INT_24_8_REV, gl.DEPTH_STENCIL_ATTACHMENT]];
    const switches = [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.DITHER, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE, gl.RASTERIZER_DISCARD];
    // Some engines wipe the whole depth buffer before drawing the right eye. Keep that to the right eye, so the left one's depth survives.
    const clear = gl.clear;
    gl.clear = function (bits) {
      const both = bits & (gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      if (!drawing || !(bits & gl.DEPTH_BUFFER_BIT) || gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) || gl.isEnabled(gl.SCISSOR_TEST) || gl.getParameter(gl.VIEWPORT)[0] !== eyeW()) return clear.call(gl, bits);
      if (bits & ~both) clear.call(gl, bits & ~both);
      const box = gl.getParameter(gl.SCISSOR_BOX);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(eyeW(), 0, width - eyeW(), height + ROWS);
      clear.call(gl, both);
      gl.disable(gl.SCISSOR_TEST); gl.scissor(...box);
    };
    return p => { // p is the projection the game drew with. Returns whether the strip now holds depth. Leaves the game's settings as they were.
      if (works === false || gl.isContextLost() || gl.getParameter(gl.DEPTH_CLEAR_VALUE) < 0.5) return false; // reversed depth isn't supported
      const get = k => gl.getParameter(k), was = { program: get(gl.CURRENT_PROGRAM), vao: get(gl.VERTEX_ARRAY_BINDING), read: get(gl.READ_FRAMEBUFFER_BINDING), draw: get(gl.DRAW_FRAMEBUFFER_BINDING), unit: get(gl.ACTIVE_TEXTURE), view: get(gl.VIEWPORT), mask: get(gl.COLOR_WRITEMASK), on: switches.map(s => gl.isEnabled(s)) };
      gl.activeTexture(gl.TEXTURE0);
      const texture = get(gl.TEXTURE_BINDING_2D), sampler = get(gl.SAMPLER_BINDING), feedback = get(gl.TRANSFORM_FEEDBACK_ACTIVE) && !get(gl.TRANSFORM_FEEDBACK_PAUSED);
      if (feedback) { gl.activeTexture(was.unit); return false; }
      switches.forEach(s => gl.disable(s));
      gl.bindTexture(gl.TEXTURE_2D, copy); gl.bindSampler(0, null);
      const blit = () => { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST); };
      if (w !== canvas.width || h !== canvas.height) {
        w = canvas.width; h = canvas.height;
        const unpack = get(gl.PIXEL_UNPACK_BUFFER_BINDING);
        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
        while (gl.getError()) if (gl.isContextLost()) return false;
        works = false;
        for (const [inside, format, type, slot] of formats) { // the copy only works in the format the canvas itself uses
          gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, null, 0);
          gl.texImage2D(gl.TEXTURE_2D, 0, inside, w, h, 0, format, type, null);
          gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, slot, gl.TEXTURE_2D, copy, 0);
          blit();
          if (!gl.getError()) { works = true; break; }
        }
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, unpack);
      } else blit();
      if (works) {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); gl.bindVertexArray(vao); gl.useProgram(program); gl.colorMask(true, true, true, true);
        gl.viewport(0, 0, w, ROWS); gl.uniform2f(at.eye, eyeW(), eyeH()); gl.uniform2f(at.lens, p[10], p[14]); gl.uniform1f(at.bottom, height + ROWS - eyeH());
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindTexture(gl.TEXTURE_2D, texture); gl.bindSampler(0, sampler); gl.activeTexture(was.unit);
      gl.bindVertexArray(was.vao); gl.useProgram(was.program); gl.colorMask(...was.mask); gl.viewport(...was.view);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, was.read); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, was.draw);
      switches.forEach((s, i) => was.on[i] && gl.enable(s));
      return works;
    };
  }

  // ---- sharp center: the game draws at full size, and the edges are squeezed before encoding ----
  // Each axis has a middle part copied pixel for pixel; outside it, pixels get gradually wider, up to about 4 to 1 at the rim.
  // The headset does the reverse. Fewer pixels means faster encoding, and more bits for the part you look at.
  let sendW = 0, sendH = 0, axes = [], centers = [], bands = 0, stripH = 0, shape = null, shaper = null; // size of one eye as sent; axes[eye] = [x, y], each [source start, sent start, length] of the middle
  function resize(to) { // draws and sends smaller or larger pictures, starting with the next one
    scale = to;
    const from = [eyeW(), eyeH()];
    const less = Math.min(0.76, Math.sqrt(1280 * 1344 / (from[0] * from[1])) * scale); // about what a hardware encoder does quickly enough for 90 pictures a second
    [sendW, sendH] = from.map(v => cfg.foveation ? Math.round(v * less / 16) * 16 : v);
    bands = cfg.depth && width >= CELLS * 8 ? Math.min(4, Math.floor(sendW / (CELLS * 2))) : 0; // the depth map goes below the picture, 2 x 2 pixels per cell, in as many rows side by side as fit
    stripH = bands ? Math.ceil(Math.ceil(CELLS / bands) * 2 / 16) * 16 : 0;
    axes = centers.map(([x, y]) => [shapeAxis(from[0], sendW, x), shapeAxis(from[1], sendH, y)]);
    if (codec) { shape = { codec: CODECS[codec](), w: sendW * 2, h: sendH + stripH, eye: [sendW, sendH], from, axes, bands }; forceKey = true; if (encoder?.state === "configured") encoder.configure(encoderConfig(codec)); }
  }
  function shapeAxis(from, to, center) {
    const length = to === from ? 2 * Math.round(from / 4) : 2 * Math.round(from * 0.18), start = Math.round(Math.min(from * 0.9 - length, Math.max(from * 0.1, center * from - length / 2)));
    return [start, Math.round((to - length) * start / (from - length)), length];
  }
  function makeShaper() {
    const view = new OffscreenCanvas(16, 16), gl = view.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" }), program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, "void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1); }"], [gl.FRAGMENT_SHADER, `
      uniform sampler2D game; uniform vec2 from, to, full; uniform vec3 ax[4]; uniform int bands, strip, depth; out vec4 color;
      float toSource(float e, vec3 k, float S, float E, out float zoom) {
    float M = e < k.y ? k.y : E - k.y - k.z, L = e < k.y ? k.x : S - k.x - k.z, t = e < k.y ? k.y - e : e - k.y - k.z;
    zoom = 1.; if (t <= 0.) return k.x + e - k.y;
    float q = (L - M) / (M * M); zoom = 1. + 2. * q * t; t += q * t * t;
    return e < k.y ? k.x - t : k.x + k.z + t; }
      void main() {
        if (int(gl_FragCoord.y) < strip) {
          ivec2 cell = ivec2(gl_FragCoord.x, strip - 1 - int(gl_FragCoord.y)) / 2; int each = (${CELLS} + bands - 1) / bands, side = cell.x / (${CELLS} * bands), x = cell.x % (${CELLS} * bands), row = x / ${CELLS} * each + cell.y;
          color = vec4(0, 0, 0, 1);
          if (depth == 1 && side < 2 && cell.y < each && row < ${CELLS}) color.rgb = texelFetch(game, ivec2(side * ${CELLS * 4} + row / ${ROWS} * ${CELLS} + x % ${CELLS}, int(full.y) - 1 - row % ${ROWS}), 0).rrr;
          return;
        }
        vec2 e = gl_FragCoord.xy - vec2(0, strip), zoom; int eye = e.x < to.x ? 0 : 1; e.x -= float(eye) * to.x;
        vec2 s = vec2(toSource(e.x, ax[eye * 2], from.x, to.x, zoom.x), toSource(e.y, ax[eye * 2 + 1], from.y, to.y, zoom.y));
        vec3 sum = vec3(0);
        vec2 spread = max(zoom - 1., 0.) * .25; // average what gets squeezed, so edges don't shimmer
        for (int i = 0; i < 4; i++) {
          vec2 p = clamp((s + spread * vec2(i % 2 * 2 - 1, i / 2 * 2 - 1)), vec2(.5), from - .5);
          sum += texture(game, vec2(float(eye) * from.x + p.x, from.y - p.y) / full).rgb;
        }
        color = vec4(sum / 4., 1);
      }`]]) { const o = gl.createShader(type); gl.shaderSource(o, `#version 300 es\nprecision highp float; precision highp int;${code}`); gl.compileShader(o); gl.attachShader(program, o); }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(`picture shader: ${gl.getProgramInfoLog(program) || program && gl.getShaderInfoLog(gl.getAttachedShaders(program)[1])}`);
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const at = Object.fromEntries(["from", "to", "full", "ax", "bands", "strip", "depth"].map(n => [n, gl.getUniformLocation(program, n)]));
    return (source, depth) => {
      if (view.width !== shape.w || view.height !== shape.h) { view.width = shape.w; view.height = shape.h; gl.viewport(0, 0, shape.w, shape.h); }
      gl.uniform1i(at.bands, bands); gl.uniform1i(at.strip, stripH); gl.uniform1i(at.depth, depth ? 1 : 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform2f(at.from, eyeW(), eyeH()); gl.uniform2f(at.to, sendW, sendH); gl.uniform2f(at.full, width, height + ROWS); gl.uniform3fv(at.ax, axes.flat(2));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return view;
    };
  }

  // ---- pictures ----
  let encoder = null, codec = null, forceKey = true, encoding = new Map(), sent = [], made = 0;
  const CODECS = { hevc: () => sendW * 2 * (sendH + stripH) > 8912896 ? "hev1.1.6.L156.B0" : "hev1.1.6.L153.B0", h264: () => "avc1.640034" };
  const encoderConfig = name => ({ codec: CODECS[name](), width: sendW * 2, height: sendH + stripH, bitrate: rate * 1e6, framerate: fps, latencyMode: "realtime", hardwareAcceleration: "prefer-hardware", ...(name === "hevc" ? { hevc: { format: "annexb" } } : { avc: { format: "annexb" } }) });
  function setupEncoder() {
    if (encoder && encoder.state !== "closed") encoder.close();
    encoding.clear(); sent = []; forceKey = true;
    const mine = encoder = new VideoEncoder({
      error(e) { console.error("[webxr-stream] video encoder:", e); if (mine === encoder && inVR) setTimeout(() => mine === encoder && setupEncoder(), 500); },
      output(chunk) {
        if (mine !== encoder) return;
        const h = encoding.get(chunk.timestamp);
        for (const k of encoding.keys()) if (k <= chunk.timestamp) encoding.delete(k); // older ones were dropped by the encoder
        if (h) {
          encodes.push(performance.now() - h.at); delete h.at; bytes += chunk.byteLength; windowBytes += chunk.byteLength;
          h.key = chunk.type === "key"; if (!h.key) delete h.shape;
          const head = new TextEncoder().encode(JSON.stringify(h)), buf = new Uint8Array(4 + head.length + chunk.byteLength);
          new DataView(buf.buffer).setUint32(0, head.length, true); buf.set(head, 4); chunk.copyTo(buf.subarray(4 + head.length));
          if (ws.readyState === 1) { ws.send(buf); sent.push({ id: h.id, size: buf.length, at: performance.now() }); made++; windowMade++; }
        }
        draw();
      },
    });
    encoder.configure(encoderConfig(codec));
  }
  // Draws the newest pose, unless two pictures are still encoding or the network or the headset's decoder is falling behind.
  function draw() {
    if (!pose || !session?.callbacks.size || encoder?.state !== "configured" || sent.length > 6) return;
    const recent = performance.now() - 150; // the encoder may skip pictures without saying so; don't wait for those forever
    if ([...encoding.values()].filter(h => h.at > recent).length >= 2) return;
    const p = pose, s = session, { depthNear: n, depthFar: f } = s.renderState;
    pose = null;
    const views = p.v.map((v, i) => { const m = new Float32Array(v.p); m[10] = f === Infinity ? -1 : -(f + n) / (f - n); m[14] = f === Infinity ? -2 * n : -2 * f * n / (f - n); return { eye: i ? "right" : "left", space: new Space(() => v.m), projectionMatrix: m, recommendedViewportScale: null, requestViewportScale() {} }; });
    const at = (a, b) => { const transform = relative(a, b, p); return transform && { transform, emulatedPosition: false, linearVelocity: null, angularVelocity: null }; };
    const viewer = new Space(spaces.viewer);
    const frame = { session: s, predictedDisplayTime: p.now, getPose: at,
      getViewerPose: base => ({ ...at(viewer, base), views: views.map(v => ({ ...v, transform: relative(v.space, base, p) })) }),
      getJointPose: (joint, base) => { const g = at(joint, base); return g && { ...g, radius: joint.radius(p) }; },
      fillPoses(list, base, out) { let i = 0, all = true; for (const s of list) { const g = relative(s, base, p); if (g) out.set(g.matrix, i); else { out.fill(NaN, i, i + 16); all = false; } i += 16; } return all; },
      fillJointRadii(list, out) { let i = 0, all = true; for (const s of list) { out[i] = s.where(p) ? s.radius(p) : NaN; if (Number.isNaN(out[i++])) all = false; } return all; } };
    const { added, removed, ending, fire } = updateInputs(p), tell = list => { for (const [name, inputSource] of list) s.dispatchEvent(event(name, { frame, inputSource })); };
    tell(ending);
    if (added.length || removed.length) s.dispatchEvent(event("inputsourceschange", { session: s, added, removed }));
    tell(fire);
    const run = [...s.callbacks.values()];
    s.callbacks.clear();
    const started = performance.now();
    drawing = true;
    for (const g of run) try { g(p.now, frame); } catch (e) { reportError(e); }
    drawing = false;
    draws.push(performance.now() - started);
    if (s.ended || !canvas) return;
    if (canvas.width !== width || canvas.height !== height + ROWS) { canvas.width = width; canvas.height = height + ROWS; return; }
    const depth = !!(bands && depthMap?.draw?.(views[0].projectionMatrix));
    const picture = new VideoFrame((shaper ||= makeShaper())(canvas, depth), { timestamp: p.id * 1000, alpha: "discard" });
    encoding.set(p.id * 1000, { id: p.id, at: performance.now(), shape });
    encoder.encode(picture, { keyFrame: forceKey });
    forceKey = false;
    picture.close();
  }

  // ---- entering VR ----
  const findButton = () => {
    const usable = b => !b.disabled && b.getClientRects().length && !/exit|not (supported|allowed)/i.test(b.textContent);
    return [...document.querySelectorAll("#VRButton, button, a, [role=button]")].find(b => usable(b) && (b.id === "VRButton" || b.matches(".babylonVRicon:not(.vrdisplaypresenting)") || /\b(enter|start|play|launch|view)\b.*\b(vr|xr|headset|immersive)\b/i.test([b.textContent, b.ariaLabel, b.title].join(" "))));
  };
  // Names a button by what it says and a selector that finds it.
  const describe = b => {
    const text = (b.textContent.trim() || b.ariaLabel || b.title || b.value || "").replace(/\s+/g, " ").slice(0, 40), tag = b.localName;
    const selector = [b.id && `#${CSS.escape(b.id)}`, ...[...b.classList].map(c => `${tag}.${CSS.escape(c)}`), tag].find(s => s && document.querySelectorAll(s).length === 1);
    return [text && `"${text}"`, selector && `(${selector})`].filter(Boolean).join(" ") || `<${tag}>`;
  };
  // Says why VR hasn't started: briefly in the headset, and with the page's buttons in the terminal.
  function explain(problem) {
    const list = [...document.querySelectorAll("button, a, [role=button], input[type=button]")].filter(b => b.getClientRects().length).slice(0, 8).map(describe);
    say({ type: "note", text: `${problem}. Start VR in the game window on your computer, or see the terminal.` });
    say({ type: "log", text: `${problem}. ${list.length ? `Buttons on the page: ${list.join(", ")}.` : "The page has no buttons yet."} Start VR in the game window, or set "enter" to the right button's CSS selector.` });
  }
  let attempt = 0;
  const pressed = new WeakSet();
  async function enter(m) {
    if (!m.centers) return say({ type: "note", text: "This page is out of date. Reload it." });
    const mine = ++attempt, alive = () => mine === attempt && inVR;
    finish(session, false);
    inVR = true; pose = null; clock = null; scale = 1; slow = 0; askedLower = 0; calm = 0; calmWait = 20; trial = null; leaveIt = 0; retry = 0; fps = m.fps; resetRate(); delays = []; blocked = 0; stats = timing = null; const size = v => Math.round(v * cfg.scale / 16) * 16; width = size(m.w) * 2; height = size(m.h);
    const wanted = cfg.codec === "auto" ? ["hevc", "h264"] : [cfg.codec];
    codec = null; centers = m.centers;
    if (encoder && encoder.state !== "closed") encoder.close();
    resize(1);
    for (const c of wanted) if (!codec && m.codecs.includes(c) && (await VideoEncoder.isConfigSupported(encoderConfig(c)).catch(() => ({}))).supported) codec = c;
    if (!alive()) return;
    if (!codec) return say({ type: "note", text: "No video format works on both devices" });
    resize(1);
    say({ type: "ready", shape });
    setupEncoder();
    card();
    let clicked = null, when = 0, told = false;
    const all = (name, selector) => { // a selector that isn't valid CSS would otherwise stop everything without a word
      try { return selector ? [...document.querySelectorAll(selector)] : []; }
      catch { if (!told) { told = true; explain(`"${name}" is not a valid CSS selector: ${selector}`); } return []; }
    };
    const began = performance.now();
    while (alive() && !session?.callbacks.size) { // the game may still be loading
      const now = performance.now();
      for (const b of all("click", cfg.click)) if (!b.disabled && !pressed.has(b)) { pressed.add(b); b.click(); }
      if (!session) {
        if (waiting.length) waiting.splice(0).forEach(r => r());
        else if (offer) offer();
        else { const b = cfg.enter ? all("enter", cfg.enter)[0] : findButton(); if (b && (b !== clicked || now - when > 5000)) { clicked = b; when = now; b.click(); } }
      }
      if (!told && now - began > 6000 && !session) {
        told = true;
        if (clicked) explain(`Pressed ${describe(clicked)}, but the game didn't start VR`);
        else explain(cfg.enter ? `Nothing on the game's page matches "enter": ${cfg.enter}` : "Couldn't find the game's Enter VR button");
      }
      await new Promise(r => setTimeout(r, 200));
    }
  }
  function leave() { inVR = false; attempt++; pose = null; finish(session, false); if (encoder && encoder.state !== "closed") encoder.close(); encoder = null; card(); }

  // ---- bitrate: as much as fits without adding lag ----
  // The headset reports when each picture landed and how long it took to decode. When either starts taking longer
  // than it did at its best, a queue is forming, so we back off before it is seen as lag. Otherwise we creep up.
  const FLOOR = 10, CEILING = cfg.mbps ?? 300, START = Math.min(cfg.firstMbps ?? 200, CEILING);
  const LOW = Math.min(20, CEILING), ENOUGH = Math.min(25, CEILING); // below LOW the picture gets smaller; from ENOUGH one cut doesn't do that again
  const middle = list => list.length ? list.sort((a, b) => a - b)[list.length >> 1] : null;
  class Delay { // how much longer than its recent best something takes
    list = []; bests = []; extra = 0; high = 0;
    add(ms) { this.list.push(ms); }
    read() {
      const now = middle(this.list), n = this.list.length;
      this.list = [];
      if (n < 5) return;
      this.bests.push(now);
      if (this.bests.length > 120) this.bests.shift(); // a minute: long enough to remember a clear network, short enough that clocks drifting apart don't matter
      this.extra = now - Math.min(...this.bests);
      this.high = this.extra > 20 ? this.high + 1 : 0;
    }
    get rising() { return this.high >= 2 || this.extra > 25; } // one late moment is just Wi-Fi being Wi-Fi
  }
  const LATE = 10; // ms of extra delay worth paying for a better picture: about one refresh
  let network = new Delay(), decoder = new Delay(), above = 0, allowed = LATE, cuts = null, forget = 0, trouble = Infinity, patience = 10, quiet = 0, rest = 0, held = null, windowBytes = 0, windowLanded = 0, windowPoses = 0, windowStuck = 0, windowMade = 0, waited = 0;
  const extra = () => network.extra + decoder.extra; // what matters is the total
  const slower = () => decoder.extra > network.extra ? "headset" : "network";
  let limit = null; // what caused the last trouble
  function resetRate() { network = new Delay(); decoder = new Delay(); above = 0; allowed = LATE; cuts = null; forget = 0; trouble = Infinity; patience = 10; quiet = 0; waited = 0; rest = 3; held = null; windowBytes = windowLanded = windowPoses = windowStuck = windowMade = 0; if (cfg.adaptive) rate = START; }
  function setRate(mbps) {
    mbps = Math.max(Math.min(FLOOR, CEILING), Math.min(CEILING, mbps));
    if (mbps === rate) return;
    rate = mbps;
    if (encoder?.state === "configured") encoder.configure(encoderConfig(codec));
  }
  setInterval(() => { // twice a second
    const used = windowBytes * 8 / 1e6 / 0.5, landed = windowLanded * 8 / 1e6 / 0.5, stuck = windowStuck > windowPoses * 0.2, short = windowMade < windowPoses * 0.85 && used < rate * 0.8; // at a very low bitrate the encoder skips pictures to stay within it, and needs more, not less
    const seen = windowPoses;
    windowBytes = windowLanded = windowPoses = windowStuck = windowMade = 0;
    if (!cfg.adaptive || !session || !seen) return;
    if (!network.list.length && !network.bests.length && ++waited < 5) return; // the first pictures are slow while everything warms up
    network.read(); decoder.read();
    if (rest > 0) return rest--; // let the last change take effect before judging it
    const cause = stuck || network.rising || decoder.rising ? slower() : null;
    if (forget && !--forget) allowed = LATE;
    above = extra() > allowed ? above + 1 : 0;
    // Some delay doesn't come from the bitrate: a busy scene takes longer to decode at any size. If cuts didn't help, undo them and accept that delay for a minute.
    if (cuts) {
      cuts.after.push(extra());
      if (cuts.after.length > 4) cuts.after.shift();
      if (stuck || cause || extra() > 25) cuts = null; // a real jam
      else if (rate <= cuts.used * 0.8 && cuts.after.length === 4) {
        const { from, before, after } = cuts, left = middle(after);
        cuts = null;
        if (left > before - 2) { allowed = Math.min(20, Math.max(LATE, left + 4)); forget = 120; above = 0; trouble = Infinity; patience = 10; quiet = 0; rest = 1; held = null; return setRate(from); }
      } else if (quiet > 20) cuts = null; // they worked
    }
    if (cause) {
      if (quiet > 3) patience = Math.abs(rate - trouble) < trouble * 0.2 ? Math.min(patience * 2, 240) : 10; // the same limit again: wait longer before trying it, up to 2 minutes
      held = limit = cause; quiet = 0; rest = stuck ? 1 : 2;
      trouble = rate;
      return setRate(stuck ? Math.min(rate, Math.max(landed, rate * 0.4)) * 0.85 : rate * 0.85);
    }
    if (above >= 3 && !(cuts && rate <= cuts.used * 0.8)) { // a little late, and staying late: ease down
      cuts ||= { from: rate, used: Math.min(rate, used), before: extra(), after: [] };
      cuts.after = [];
      if (quiet > 3) patience = Math.min(patience * 2, 240);
      held = limit = slower(); trouble = rate; quiet = 0; rest = 1; above = 0;
      return setRate(Math.min(rate, Math.max(used * 1.05, rate * 0.8)) * 0.93);
    }
    quiet++;
    if (rate > trouble * 1.15) { trouble = Infinity; patience = 10; } // the old limit is gone
    if (extra() > allowed - 3) { held = slower(); return; } // close to the edge: stay here
    if (rate < ENOUGH && used < rate * 0.7) { // a calm scene says nothing about what fits, so ease back up after a while, or the picture would stay small for good
      held = null;
      if (quiet >= patience && quiet % 2 === 0) setRate(Math.min(rate * 1.15, ENOUGH));
      return;
    }
    if (short) { held = "computer"; return; } // more bitrate would only slow the encoder down
    if (rate >= CEILING) { held = null; return; }
    if (used < rate * 0.7) { held = null; return; } // the picture doesn't need more than this
    if (quiet % 2) return;
    held = rate >= trouble * 0.85 && quiet < patience ? limit : null;
    if (rate < trouble * 0.85) setRate(Math.min(rate * 1.15, trouble * 0.9));
    else if (quiet >= patience) setRate(rate + Math.max(1, rate * (extra() < 2 ? 0.05 : 0.02)));
  }, 500);

  // Once a second: collect the numbers, and when the computer or a very slow network can't keep up, ask for 72 Hz first, then draw smaller. The usual refresh rate is tried again after 20 calm seconds, waiting longer each time it fails.
  // If smaller doesn't help, the time goes into the game's own code, so go back to the sharper size. Full size is tried again later.
  let slow = 0, askedLower = 0, calm = 0, calmWait = 20, trial = null, leaveIt = 0, retry = 0, wait = 45, stats = null, delays = [], blocked = 0, encodes = [], draws = [], bytes = 0, timing = null;
  setInterval(() => {
    const n = made, asked = poses, stuck = blocked > fps * 0.1, tidy = v => +(v ?? 0).toFixed(1), tight = cfg.adaptive && rate < LOW;
    timing = { drawn: n, draw: tidy(middle(draws)), encode: tidy(middle(encodes)), network: tidy(middle(delays)), networkExtra: tidy(network.extra), decodeExtra: tidy(decoder.extra), mbps: tidy(bytes * 8 / 1e6) };
    made = poses = blocked = bytes = 0; delays = []; encodes = []; draws = [];
    if (session && stats && asked) say({ type: "telemetry", ...window.webxrStream.stats });
    if (!cfg.adaptive || !session) return slow = 0;
    if (leaveIt > 0) leaveIt--;
    if (trial && ++trial.age > 1) trial.after.push(n);
    if (trial?.after.length === 3) {
      const { before, from, after } = trial;
      trial = null;
      if (!tight && middle(after) < before * 1.08) { leaveIt = wait; wait = Math.min(wait * 2, 600); slow = 0; return resize(from); }
    }
    if (!tight && (stuck || asked < fps * 0.95)) return slow = 0; // not this computer's fault
    slow = tight || n < fps * 0.875 ? slow + 1 : 0;
    calm = askedLower && fps < 73 && !slow && scale === 1 && extra() < allowed ? calm + 1 : 0;
    if (calm >= calmWait) { say({ type: "settings", fps: askedLower }); askedLower = 0; calm = 0; calmWait = Math.min(calmWait * 3, 600); }
    if (slow >= 3 && !trial) {
      slow = 0;
      if (fps > 73 && !tight && !askedLower) { askedLower = fps; calm = 0; say({ type: "settings", fps: 72 }); }
      else if (scale > 0.75 && (tight || !leaveIt)) { trial = { before: n, from: scale, after: [], age: 0 }; resize(+(scale - 0.1).toFixed(1)); if (tight) retry = 20; else { retry = wait; wait = Math.min(wait * 2, 600); } }
    } else if (scale < 1 && !tight && --retry <= 0) { resize(1); slow = 0; }
  }, 1000);
  let poses = 0;

  function connect() {
    ws = cfg.open ? cfg.open() : new WebSocket(`${cfg.ws}host?k=${cfg.token}`); // a published game has its own way to reach the headset
    ws.binaryType = "arraybuffer";
    ws.onopen = () => card();
    ws.onclose = e => { leave(); if (e.code !== 4000) setTimeout(connect, 1000); };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.type === "pose") {
        const now = performance.now();
        clock = clock === null ? now - m.t : Math.min(clock + 0.002, now - m.t); // the headset's frame times, on this computer's clock
        m.now = m.t + clock; pose = m; poses++;
        for (const [id, at] of m.landed || []) { const f = sent.find(f => f.id === id); if (f) { network.add(at - f.at); delays.push(now - f.at); windowLanded += f.size; } } // two clocks, but only changes matter
        for (const ms of m.decoded || []) decoder.add(ms);
        windowPoses++;
        sent = sent.filter(f => f.id > m.done);
        if (sent.length > 6) { blocked++; windowStuck++; }
        draw();
      } else if (m.type === "start") enter(m);
      else if (m.type === "stop" || (m.type === "peer" && !m.up)) leave();
      else if (m.type === "key") { forceKey = true; sent = []; }
      else if (m.type === "rate") { fps = m.fps; if (encoder?.state === "configured") encoder.configure(encoderConfig(codec)); session?.dispatchEvent(event("frameratechange", { session })); }
      else if (m.type === "stats") { stats = m; card(); }
      else if (m.type === "visibility" && session) { session.visibilityState = m.state; session.dispatchEvent(event("visibilitychange", { session })); }
    };
  }

  // Outside VR this window only idles, so draw it slowly to keep the computer cool.
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), slowed = new Map();
  let slowId = -1;
  window.requestAnimationFrame = f => { if (inVR || document.readyState !== "complete") return raf(f); const id = slowId--; slowed.set(id, setTimeout(() => { slowed.delete(id); f(performance.now()); }, 66)); return id; };
  window.cancelAnimationFrame = id => { if (id < 0) { clearTimeout(slowed.get(id)); slowed.delete(id); } else caf(id); };

  let box = null, style = null;
  function card(text) {
    if (!document.body) return;
    if (!box) {
      box = document.createElement("div");
      box.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:10px 14px;border-radius:10px;background:#15181ae6;color:#fff;font:14px system-ui;pointer-events:none";
      style = document.createElement("style");
      document.head.append(style);
    }
    if (!box.isConnected) document.body.append(box);
    if (session && canvas) canvas.setAttribute("data-webxr-stream", "");
    style.textContent = session ? "canvas[data-webxr-stream]{display:none!important}" : ""; // showing the huge picture here too would cost speed
    box.hidden = !!cfg.open && ws?.readyState !== 1; // the code is on the screen instead
    box.textContent = text || (session ? `Playing on the headset${stats ? ` · ${stats.shown} pictures/s · ${stats.lag} ms lag · ${Math.round(rate)} Mbps${scale < 1 ? ` · ${scale * 100}% size` : ""}` : ""}` : inVR ? "Starting VR…" : "Ready. Put on the headset and press Enter VR.");
  }
  addEventListener("DOMContentLoaded", () => card());

  // ---- sound: everything bound for the speakers goes to the headset instead ----
  if (cfg.sound && window.AudioContext) {
    const worklet = URL.createObjectURL(new Blob([`registerProcessor("stream-tap", class extends AudioWorkletProcessor {
      constructor(o) { super(); this.id = o.processorOptions.id; this.n = 0; this.quiet = 0; this.b = new Int16Array(768); this.port.onmessage = e => { this.out = e.data; }; }
      process([i]) {
        const l = i[0], r = i[1] || l;
        for (let k = 0; k < 128; k++) { const a = l ? l[k] : 0, c = r ? r[k] : 0; if (a || c) this.quiet = 0; else this.quiet++;
          this.b[this.n++] = Math.max(-1, Math.min(1, a)) * 32767; this.b[this.n++] = Math.max(-1, Math.min(1, c)) * 32767; }
        if (this.n >= 768) { this.n = 0; const stop = this.quiet > sampleRate / 2;
          if (this.out && !(stop && this.stopped)) { const m = new ArrayBuffer(8 + (stop ? 0 : 1536)), d = new DataView(m); d.setUint32(0, this.id, true); d.setUint32(4, sampleRate, true); if (!stop) new Int16Array(m, 8).set(this.b); this.out.postMessage(m, [m]); }
          this.stopped = stop; }
        return true;
      } });`], { type: "text/javascript" }));
    const worker = cfg.open ? { postMessage(port) { port.onmessage = m => ws?.sound?.(m.data); } } : new Worker(URL.createObjectURL(new Blob([`let ws; const go = () => { ws = new WebSocket(${JSON.stringify(`${cfg.ws}host-audio?k=${cfg.token}`)}); ws.onclose = e => { if (e.code !== 4000) setTimeout(go, 1000); }; }; go();
      onmessage = e => { e.data.onmessage = m => { if (ws.readyState === 1 && ws.bufferedAmount < 100000) ws.send(m.data); }; };`], { type: "text/javascript" })));
    const connectNode = AudioNode.prototype.connect, disconnectNode = AudioNode.prototype.disconnect, taps = new WeakMap();
    let nextId = (Math.random() * 1e6 | 0) * 1000; // unique across page reloads
    const tap = ctx => {
      let t = taps.get(ctx);
      if (!t) {
        t = new GainNode(ctx, { channelCount: 2, channelCountMode: "explicit" });
        taps.set(ctx, t);
        ctx.audioWorklet.addModule(worklet).then(() => {
          const w = new AudioWorkletNode(ctx, "stream-tap", { outputChannelCount: [2], processorOptions: { id: nextId++ } }), ch = new MessageChannel();
          w.port.postMessage(ch.port1, [ch.port1]); worker.postMessage(ch.port2, [ch.port2]);
          connectNode.call(t, w); connectNode.call(w, ctx.destination); // its output is silent; this only keeps it running
        }).catch(e => { console.error("[webxr-stream] sound stays on this computer:", e); connectNode.call(t, ctx.destination); });
      }
      return t;
    };
    const speakers = d => d instanceof AudioDestinationNode && d.context instanceof AudioContext;
    AudioNode.prototype.connect = function (d, output, input) { if (!speakers(d)) return connectNode.apply(this, arguments); connectNode.call(this, tap(d.context), output || 0); return d; };
    AudioNode.prototype.disconnect = function (d, ...rest) { return speakers(d) ? disconnectNode.call(this, tap(d.context), ...rest) : disconnectNode.apply(this, arguments); };

    // <audio>, <video> and new Audio() that play without Web Audio
    const makeSource = AudioContext.prototype.createMediaElementSource, own = new WeakMap(), theirs = new WeakSet();
    let media = null;
    AudioContext.prototype.createMediaElementSource = function (el) {
      const s = own.get(el);
      if (!s) { theirs.add(el); return makeSource.call(this, el); }
      const out = s.context.createMediaStreamDestination(); // already routed by us: hand the game a copy
      s.disconnect(); connectNode.call(s, out);
      return this.createMediaStreamSource(out.stream);
    };
    const route = el => {
      if (own.has(el) || theirs.has(el)) return;
      const src = el.currentSrc || el.src, safe = !src || /^(blob|data):/.test(src) || new URL(src, location.href).origin === location.origin || el.crossOrigin !== null;
      if (!safe || el.srcObject) return; // the browser would silence it
      media ||= new AudioContext({ latencyHint: "interactive" });
      const s = makeSource.call(media, el);
      own.set(el, s); s.connect(media.destination);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { try { route(this); } catch (e) { console.warn("[webxr-stream] sound:", e); } return play.call(this); };
    document.addEventListener("play", e => { try { route(e.target); } catch {} }, true);
  }

  // For games that want to show how the stream is doing. Times are in milliseconds, for the last second.
  window.webxrStream = { get stats() {
    if (!session || !stats || !timing) return null;
    const { shown, lag, lagWorst, freeze, decode } = stats;
    return { shown, fps: Math.round(fps), lag, lagWorst, freeze, decode, ...timing, targetMbps: Math.round(rate), maxMbps: CEILING, heldBy: held, width: eyeW(), height: eyeH(), sentWidth: sendW, sentHeight: sendH, scale, codec };
  } };
  window.__webxrStream = { get state() { return { inVR, session: !!session, codec, scale, fps, mbps: rate, encoding: encoding.size, unacknowledged: sent.length, stats }; } };
  connect();
}
