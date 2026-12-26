// A small stress test for lag and picture quality. It is an ordinary three.js game, except that the
// panel reads window.webxrStream, the live numbers the plugin offers to any game.
import * as THREE from "three";
import { VRButton } from "three/addons/webxr/VRButton.js";

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.xr.enabled = true;
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement, VRButton.createButton(renderer, { optionalFeatures: ["hand-tracking"] }));
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 60);
camera.position.set(0, 1.6, 0.6);
scene.background = new THREE.Color(0x20262b);
scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 3), new THREE.GridHelper(20, 40, 0x6b7a85, 0x3a444c));

function board(w, h, x, y, z, turn, draw) { // a flat sign with a canvas on it, 1000 pixels per metre
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d");
  canvas.width = w * 1000; canvas.height = h * 1000;
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map }));
  mesh.position.set(x, y, z); mesh.rotation.y = turn;
  scene.add(mesh);
  const redraw = () => { g.fillStyle = "#12171a"; g.fillRect(0, 0, canvas.width, canvas.height); g.fillStyle = "#fff"; g.textBaseline = "top"; draw(g, canvas.width, canvas.height); map.needsUpdate = true; };
  redraw();
  return redraw;
}

// Left: a still quality chart. Look for the smallest readable line, blurred stripes and steps in the ramps.
board(0.9, 1, -1.05, 1.5, -1.2, 0.6, (g, w) => {
  let y = 30;
  for (const size of [48, 36, 28, 22, 17, 13]) { g.font = `${size}px system-ui`; g.fillText(`${size} px  Can you read this line?`, 30, y); y += size * 1.45; }
  [1, 2, 4, 8].forEach((n, i) => { for (let x = 0; x < 190; x += n * 2) g.fillRect(30 + i * 215 + x, 310, n, 150); });
  ["#fff", "#f33", "#3f6", "#48f"].forEach((color, i) => { const ramp = g.createLinearGradient(30, 0, w - 30, 0); ramp.addColorStop(0, "#000"); ramp.addColorStop(1, color); g.fillStyle = ramp; g.fillRect(30, 500 + i * 115, w - 60, 100); });
});

// Right: moving shapes. The hand should sweep evenly, with no jumps or doubled edges.
const dial = new THREE.Group();
dial.position.set(1.05, 1.5, -1.2); dial.rotation.y = -0.6;
dial.add(new THREE.Mesh(new THREE.RingGeometry(0.4, 0.42, 96), new THREE.MeshBasicMaterial({ color: 0xffffff })));
const hand = new THREE.Mesh(new THREE.PlaneGeometry(0.02, 0.38).translate(0, 0.19, 0.001), new THREE.MeshBasicMaterial({ color: 0xffc53d }));
dial.add(hand);
scene.add(dial);

// Behind: noisy spinning cubes, the hardest thing for video to compress. Triggers change how many.
const LEVELS = [0, 50, 200, 800, 2000, 5000];
const noise = new THREE.DataTexture(Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.random() * 256), 128, 128);
noise.colorSpace = THREE.SRGBColorSpace; noise.needsUpdate = true;
const cubes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.25, 0.25, 0.25), new THREE.MeshStandardMaterial({ map: noise }), LEVELS.at(-1));
cubes.frustumCulled = false;
scene.add(cubes);
const places = Array.from({ length: LEVELS.at(-1) }, () => { const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 6; return [Math.cos(a) * r, Math.random() * 5, Math.sin(a) * r, 0.5 + Math.random() * 2]; });
let level = 1;

// Your hands: a white cube follows each one and turns yellow while you press. Shake it to feel the lag.
for (const i of [0, 1]) {
  const grip = renderer.xr.getController(i), cube = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.12), new THREE.MeshBasicMaterial());
  let source;
  grip.add(cube);
  scene.add(grip);
  grip.addEventListener("connected", e => { source = e.data; });
  grip.addEventListener("selectstart", () => {
    cube.material.color.set(0xffc53d);
    source?.gamepad?.hapticActuators?.[0]?.pulse(0.8, 40);
    level = Math.max(0, Math.min(LEVELS.length - 1, level + (source?.handedness === "left" ? -1 : 1)));
    refresh();
  });
  grip.addEventListener("selectend", () => cube.material.color.set(0xffffff));
}

// Middle: the numbers. Green is good, yellow is noticeable, red is a problem.
const GREEN = "#5fd38a", YELLOW = "#ffc53d", RED = "#ff6b5e", GREY = "#9aa7af";
const under = (v, good, ok) => v <= good ? GREEN : v <= ok ? YELLOW : RED;
function verdict(s) {
  if (s.heldBy === "network") return ["Bitrate held by the network", YELLOW];
  if (s.heldBy === "headset") return ["Bitrate held by the headset's decoder", YELLOW];
  if (s.heldBy === "computer" || s.scale < 1) return ["Held back by this computer: too much to draw or encode", YELLOW];
  if (s.shown < s.fps * 0.95) return ["Pictures are arriving unevenly", YELLOW];
  return s.targetMbps >= s.maxMbps ? ["Running at the highest bitrate", GREEN] : ["Running well", GREEN];
}
const refresh = board(1.1, 1, 0, 1.5, -1.5, 0, (g, w) => {
  const s = window.webxrStream?.stats;
  g.font = "600 44px system-ui"; g.fillText("Stream test", 40, 30);
  g.font = "28px system-ui"; g.fillStyle = GREY; g.fillText(`Load ${level} of ${LEVELS.length - 1}: ${LEVELS[level]} cubes. Right trigger: more. Left: fewer.`, 40, 92);
  if (!s) return g.fillText("Waiting for numbers from the stream…", 40, 170);
  const [text, color] = verdict(s);
  g.font = "600 34px system-ui"; g.fillStyle = color; g.fillText(text, 40, 150);
  const rows = [
    ["Lag, hand to eye", `${s.lag} ms`, under(s.lag, 60, 90)],
    ["Lag, worst 5%", `${s.lagWorst} ms`, under(s.lagWorst, 80, 120)],
    ["Pictures shown", `${s.shown} of ${s.fps} per second`, under(s.fps - s.shown, s.fps * 0.05, s.fps * 0.2)],
    ["Longest freeze", `${s.freeze} ms`, under(s.freeze, 35, 80)],
    ["Draw", `${s.draw} ms`, GREY],
    ["Encode", `${s.encode} ms`, GREY],
    ["Network, there and back", `${s.network} ms (+${s.networkExtra})`, under(s.networkExtra, 6, 12)],
    ["Decode", `${s.decode} ms (+${s.decodeExtra})`, under(s.decodeExtra, 6, 12)],
    ["Bitrate, used / allowed", `${s.mbps} / ${s.targetMbps} Mbps`, GREY],
    ["Picture, per eye", `${s.width} × ${s.height}, ${s.codec.toUpperCase()}`, s.scale < 1 ? YELLOW : GREY],
  ];
  rows.forEach(([name, value, color], i) => {
    const y = 225 + i * 74;
    g.fillStyle = "#2a3338"; g.fillRect(40, y - 14, w - 80, 2);
    g.font = "34px system-ui"; g.fillStyle = "#dfe5e8"; g.fillText(name, 40, y + 6);
    g.textAlign = "right"; g.fillStyle = color; g.fillText(value, w - 40, y + 6); g.textAlign = "left";
  });
});
setInterval(refresh, 1000);

const dummy = new THREE.Object3D();
renderer.setAnimationLoop(now => {
  const t = now / 1000;
  hand.rotation.z = -t * Math.PI; // half a turn a second
  cubes.count = LEVELS[level];
  for (let i = 0; i < cubes.count; i++) { const [x, y, z, speed] = places[i]; dummy.position.set(x, y, z); dummy.rotation.set(t * speed, t * speed * 0.7, 0); dummy.updateMatrix(); cubes.setMatrixAt(i, dummy.matrix); }
  cubes.instanceMatrix.needsUpdate = true;
  renderer.render(scene, camera);
});

// A soft tick each time the dial's hand points up, to compare sound with picture.
const audio = new AudioContext();
let beat = 0;
setInterval(() => {
  const n = Math.floor(performance.now() / 2000);
  if (n === beat || !renderer.xr.isPresenting) return;
  beat = n;
  const o = audio.createOscillator(), v = audio.createGain();
  o.frequency.value = 880; v.gain.setValueAtTime(0.2, audio.currentTime); v.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.08);
  o.connect(v).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.08);
}, 5);
addEventListener("resize", () => { if (!renderer.xr.isPresenting) { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); } });
