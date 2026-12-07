// Cat Timer — a cat hugs the disc countdown timer, and every focus session brings another cat.
// Timing uses wall-clock end times, so it stays right in background tabs and across reloads.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { CATS, REST } from './cats.js';

const $ = (s) => document.querySelector(s);
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pad = (n) => String(n).padStart(2, '0');
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const THEMES = [
  { id: 'cheese',   name: 'Cheese', ko: '치즈',   body: '#ffb45c', lip: '#ffcf94', wedge: '#f0702a', bg1: '#fffaf1', bg2: '#ffe3bd', tint: [1.06, 1.26, 1.14] },
  { id: 'calico',   name: 'Calico', ko: '삼색이',   body: '#ff9f93', lip: '#ffc1b8', wedge: '#e8503f', bg1: '#fff8f5', bg2: '#ffdcd3' },
  { id: 'mackerel', name: 'Mackerel', ko: '고등어', body: '#8fb9a5', lip: '#b4d3c4', wedge: '#2f9468', bg1: '#f5faf7', bg2: '#d3e6dc' },
  { id: 'tuxedo',   name: 'Tuxedo', ko: '턱시도',   body: '#f2cf4a', lip: '#f8e08a', wedge: '#d99a00', bg1: '#fffdf2', bg2: '#f6eab8' },
  { id: 'black',    name: 'Midnight', ko: '까망이', body: '#8574c9', lip: '#a597dd', wedge: '#f2b01e', bg1: '#5a5388', bg2: '#2b2748', dark: true },
];
const SCALES = [60, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 432000];
const PRESETS = { focus: 1500, short: 300, long: 900 };
const L = (ko, en) => (S.lang === 'en' ? en : ko); // 화면 문구: 기본은 한국어
const PHASE = { focus: ['집중', 'Focus'], short: ['짧은 휴식', 'Short break'], long: ['긴 휴식', 'Long break'], custom: ['타이머', 'Timer'] };
const phaseName = (p) => L(...(PHASE[p] || PHASE.custom));
const appName = () => L('고양이 타이머', 'Cat Timer');
const MAX = 99 * 3600 + 59 * 60 + 59;

/* ------------------------------------------------------------------ storage */
// localStorage first; a cookie keeps a compact copy in case storage is blocked or wiped.
const KEY = 'cat-timer-v1';
const store = {
  mode: 'none',
  read() {
    try {
      const v = localStorage.getItem(KEY);
      if (v) { this.mode = 'local'; return JSON.parse(v); }
    } catch (e) { /* fall through */ }
    try {
      const m = document.cookie.match(new RegExp('(?:^|; )' + KEY + '=([^;]*)'));
      if (m) { this.mode = 'cookie'; return JSON.parse(decodeURIComponent(m[1])); }
    } catch (e) { /* ignore */ }
    return null;
  },
  write(obj) {
    const json = JSON.stringify(obj);
    let ok = false;
    try { localStorage.setItem(KEY, json); ok = true; this.mode = 'local'; } catch (e) { /* ignore */ }
    try {
      // Cookies cap near 4 KB, so the cookie copy keeps only the newest history entries.
      const slim = { ...obj, history: obj.history.slice(-25) };
      let c = encodeURIComponent(JSON.stringify(slim));
      if (c.length > 3800) c = encodeURIComponent(JSON.stringify({ ...obj, history: obj.history.slice(-5) }));
      document.cookie = `${KEY}=${c}; max-age=31536000; path=/; SameSite=Lax`;
      if (!ok) this.mode = 'cookie';
    } catch (e) { /* ignore */ }
  },
  clear() {
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    document.cookie = `${KEY}=; max-age=0; path=/`;
  },
};

const S = {
  lang: 'ko', zoom: 1, theme: 0, sound: true, tick: false, auto: false, seenHint: false,
  scale: 3600, total: 1500, remaining: 1500, running: false, endAt: 0, startedAt: 0,
  phase: 'focus', focusInCycle: 0,
  history: [], // {t: end time ms, p: phase, d: seconds}
};
const OG = new URLSearchParams(location.search).has('og'); // thumbnail mode: demo state, nothing saved
const saved = OG ? null : store.read();
if (saved) Object.assign(S, saved);
if (!Array.isArray(S.history)) S.history = [];
if (!SCALES.includes(S.scale)) S.scale = 3600;
if (!(S.zoom >= 0.35 && S.zoom <= 2)) S.zoom = 1;
let saveTimer = 0;
function save(now = false) {
  if (OG) return;
  clearTimeout(saveTimer);
  const doit = () => store.write({
    lang: S.lang, zoom: S.zoom, theme: S.theme, sound: S.sound, tick: S.tick, auto: S.auto, seenHint: S.seenHint,
    scale: M.spinT >= 0 ? M.spinTo : S.scale, total: S.total, remaining: S.remaining, running: S.running, endAt: S.endAt, startedAt: S.startedAt,
    phase: S.phase, focusInCycle: S.focusInCycle, history: S.history.slice(-500),
  });
  if (now) doit(); else saveTimer = setTimeout(doit, 250);
}

const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const todayFocus = () => S.history.filter((h) => h.p === 'focus' && dayKey(h.t) === dayKey(Date.now()));

/* ------------------------------------------------------------------ audio */
let AC = null, noiseBuf = null, alarmBus = null;
function ac() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  if (AC.state === 'suspended') AC.resume();
  return AC;
}
function tone({ f = 440, f2 = 0, type = 'sine', dur = 0.15, vol = 0.2, delay = 0, attack = 0.005, dest = null }) {
  if (!S.sound) return;
  const a = ac(); if (!a) return;
  const t = a.currentTime + delay;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(dest || a.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
function noise({ dur = 0.02, vol = 0.2, freq = 3000, q = 2, delay = 0 }) {
  if (!S.sound) return;
  const a = ac(); if (!a) return;
  if (!noiseBuf) {
    noiseBuf = a.createBuffer(1, a.sampleRate * 0.5, a.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = a.currentTime + delay;
  const src = a.createBufferSource(), bp = a.createBiquadFilter(), g = a.createGain();
  src.buffer = noiseBuf; bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp).connect(g).connect(a.destination);
  src.start(t); src.stop(t + dur + 0.02);
}
const sfx = {
  click: () => { noise({ dur: 0.014, vol: 0.35, freq: 3800, q: 3 }); tone({ f: 2200, dur: 0.012, vol: 0.03, type: 'square' }); },
  thunk: () => tone({ f: 170, f2: 90, dur: 0.1, vol: 0.35 }),
  start: () => { tone({ f: 660, type: 'triangle', dur: 0.1, vol: 0.18 }); tone({ f: 990, type: 'triangle', dur: 0.14, vol: 0.18, delay: 0.08 }); },
  pause: () => { tone({ f: 880, type: 'triangle', dur: 0.1, vol: 0.16 }); tone({ f: 587, type: 'triangle', dur: 0.14, vol: 0.16, delay: 0.08 }); },
  mew: (pitch = 1) => { // two gliding voices: "mi-yaow"
    tone({ f: 620 * pitch, f2: 980 * pitch, type: 'triangle', dur: 0.14, vol: 0.16, attack: 0.03 });
    tone({ f: 980 * pitch, f2: 520 * pitch, type: 'triangle', dur: 0.3, vol: 0.18, delay: 0.11, attack: 0.02 });
    tone({ f: 1960 * pitch, f2: 1040 * pitch, dur: 0.28, vol: 0.05, delay: 0.11, attack: 0.02 });
  },
  boing: () => { tone({ f: 440, f2: 130, dur: 0.38, vol: 0.25 }); tone({ f: 660, f2: 200, type: 'triangle', dur: 0.3, vol: 0.06 }); },
  pop: () => tone({ f: 480, f2: 1200, dur: 0.09, vol: 0.25 }),
  tick: (hi) => noise({ dur: 0.01, vol: 0.12, freq: hi ? 5200 : 3600, q: 4 }),
  whoosh: () => noise({ dur: 0.35, vol: 0.12, freq: 900, q: 0.7 }),
  alarm: () => {
    if (!S.sound) return;
    const a = ac(); if (!a) return;
    alarmBus = a.createGain(); alarmBus.gain.value = 1; alarmBus.connect(a.destination);
    const notes = [1047, 1319, 1568];
    for (let r = 0; r < 4; r++) for (let k = 0; k < 3; k++) {
      const f = notes[k], d = r * 1.1 + k * 0.17;
      tone({ f, dur: 1.0, vol: 0.22, attack: 0.002, delay: d, dest: alarmBus });
      tone({ f: f * 2.76, dur: 0.35, vol: 0.05, attack: 0.002, delay: d, dest: alarmBus });
    }
  },
  stopAlarm: () => {
    if (alarmBus && AC) { alarmBus.gain.setTargetAtTime(0, AC.currentTime, 0.03); alarmBus = null; }
  },
};

/* ------------------------------------------------------------------ three.js scene */
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap; // blurred, soft-edged shadows

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
const camTarget = new THREE.Vector3(0, 0.62, 0.4);

const key = new THREE.DirectionalLight(0xffffff, 1.9);
key.position.set(-2.6, 10, 4.5); // high and a little to the front-left: short shadow falling back-right
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -9; key.shadow.camera.right = 9;
key.shadow.camera.top = 9; key.shadow.camera.bottom = -9;
key.shadow.camera.near = 2; key.shadow.camera.far = 26;
key.shadow.radius = 12; key.shadow.blurSamples = 20; key.shadow.bias = -0.0004;
scene.add(key);
scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c8c0, 0.35));

const DESK_Y = -1.8;
const desk = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.2 }));
desk.rotation.x = -Math.PI / 2; desk.position.y = DESK_Y; desk.receiveShadow = true;
scene.add(desk);

// contact shadows: a dark blur right where things touch the desk, so nothing looks like it floats
function blurTex(w, h, r, blur) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d'), sx = 256 / (w + blur * 4), sy = 256 / (h + blur * 4);
  g.translate(128, 128); g.scale(sx, sy);
  g.filter = `blur(${blur * Math.min(sx, sy)}px)`;
  g.fillStyle = '#000'; g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, r); g.fill();
  const t = new THREE.CanvasTexture(c); return { t, w: w + blur * 4, h: h + blur * 4 };
}
const bodyBlur = blurTex(3.3, 2.5, 1.2, 0.22);
const contact = new THREE.Mesh(new THREE.PlaneGeometry(bodyBlur.w, bodyBlur.h),
  new THREE.MeshBasicMaterial({ map: bodyBlur.t, color: '#000', transparent: true, opacity: 0.42, depthWrite: false }));
contact.rotation.order = 'YXZ'; contact.rotation.x = -Math.PI / 2; contact.position.y = DESK_Y + 0.004; contact.renderOrder = 1;
scene.add(contact);
const kittyBlur = blurTex(1.15, 1.0, 0.5, 0.14);
const kittyShadowGeo = new THREE.PlaneGeometry(kittyBlur.w, kittyBlur.h);

// root: position/hop + spin; tilt: drag tilt + wobble; dial: the face
const root = new THREE.Group(); scene.add(root);
const tilt = new THREE.Group(); root.add(tilt);
const REST_Y = -0.12;

// ---- the cat. Generated meshes are static, so head tilt and tail wag are bent in the vertex shader.
const gltf = new GLTFLoader(); gltf.setMeshoptDecoder(MeshoptDecoder);
const glbCache = new Map();
const loadGlb = (id) => {
  if (!glbCache.has(id)) glbCache.set(id, gltf.loadAsync(`models/${id}.glb`).then((g) => g.scene).catch((e) => { glbCache.delete(id); throw e; }));
  return glbCache.get(id);
};
const DISC_Z = 0.27; // how far the disc sits in front of the modelled plate
const DIAL_R = 1.5;             // rim radius; the plate in the model is scaled to sit just inside it
const bend = { head: { value: new THREE.Vector3() }, tail: { value: 0 } };
function toyMaterial(m, cfg) {
  m.roughness = 0.62; m.metalness = 0; m.metalnessMap = null; m.roughnessMap = null; m.envMapIntensity = 0.6; m.side = THREE.FrontSide;
  if (!cfg) return;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uHead = bend.head; sh.uniforms.uTail = bend.tail;
    sh.uniforms.uNeck = { value: cfg.neck }; sh.uniforms.uPlate = { value: cfg.z - 0.35 }; sh.uniforms.uBack = { value: cfg.back };
    sh.uniforms.uM = { value: cfg.matrix }; sh.uniforms.uMi = { value: cfg.matrix.clone().invert() };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      uniform vec3 uHead; uniform float uTail, uNeck, uPlate, uBack; uniform mat4 uM, uMi;
      mat3 rotXYZ(vec3 a) {
        vec3 c = cos(a), s = sin(a);
        return mat3(c.z, s.z, 0., -s.z, c.z, 0., 0., 0., 1.) * mat3(c.y, 0., -s.y, 0., 1., 0., s.y, 0., c.y) * mat3(1., 0., 0., 0., c.x, s.x, 0., -s.x, c.x);
      }`).replace('#include <begin_vertex>', `
      vec3 q = (uM * vec4(position, 1.)).xyz;
      float w = smoothstep(uNeck - .35, uNeck + .45, q.y) * (1. - smoothstep(uPlate - .05, uPlate + .1, q.z) * (1. - smoothstep(uNeck + .3, uNeck + .6, q.y)));
      vec3 piv = vec3(0., uNeck, 0.);
      q = piv + rotXYZ(uHead * w) * (q - piv);
      float tl = max(0., uBack - q.z) * (1. - smoothstep(uNeck - .6, uNeck, q.y));
      q.x += uTail * tl * tl;
      vec3 transformed = (uMi * vec4(q, 1.)).xyz;`);
  };
}
const catHolder = new THREE.Group(); tilt.add(catHolder);
let catId = '', catH = 6;
async function setCat(id) {
  catId = id;
  const c = CATS[id];
  const k = (DIAL_R * 0.97) / c.r;
  catH = (c.top - c.minY) * k; camTarget.y = DESK_Y + catH * 0.49; resize();
  dial.position.set(0, DESK_Y + (c.cy - c.minY) * k, (c.z - c.midZ) * k - FRONT + DISC_Z);
  dial.rotation.x = -c.tilt; // the plate leans back a little
  // the rim grows backwards until it covers this cat's modelled plate; its front edge stays put
  const deep = Math.max(1, (RIM_FRONT + DISC_Z - FRONT + c.deep * k + 0.04) / (RIM_FRONT + 0.46));
  rim.scale.z = deep; rim.rotation.copy(dial.rotation);
  rim.position.set(0, 0, RIM_FRONT * (1 - deep)).applyEuler(dial.rotation).add(dial.position);
  let g;
  try { g = await loadGlb(`big_${id}`); } catch (e) { toast(L('고양이를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.', 'The cat could not load. Check your connection.')); return; }
  if (catId !== id) return; // picked another one meanwhile
  if (!g.userData.ready) {
    g.userData.ready = true;
    // the generated cats face -z: turn them round, put the plate centre on x = 0 and the feet on the desk
    g.rotation.y = Math.PI; g.scale.setScalar(k); g.position.set(-c.cx * k, DESK_Y - c.minY * k, -c.midZ * k);
    g.updateMatrixWorld(true);
    g.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.userData.kind = 'body';
      const tint = THEMES.find((t) => t.id === id).tint; // the generated texture came out redder than the drawing
      if (tint) o.material.color.setRGB(...tint);
      toyMaterial(o.material, { matrix: o.matrixWorld.clone(), neck: DESK_Y + (c.cy + c.r * 0.8 - c.minY) * k, z: (c.z - c.midZ) * k + 0.2, back: (c.backZ - c.midZ) * k });
    });
  }
  catHolder.clear(); catHolder.add(g);
  document.body.classList.add('cat-ready');
}

// the disc it hugs: a thick rounded rim around the face
const FRONT = 0.16, RIM_FRONT = 0.215;
const bodyMat = new THREE.MeshPhysicalMaterial({ color: THEMES[0].body, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.4, envMapIntensity: 0.55 });
const lipMat = new THREE.MeshPhysicalMaterial({ color: THEMES[0].lip, roughness: 0.4, clearcoat: 0.4, envMapIntensity: 0.55 });
const rim = new THREE.Group(); tilt.add(rim);
// deep enough at the back to swallow the modelled plate, so nothing gapes when you turn the cat
const rimPts = [[1.36, -0.46], [1.46, -0.45], [1.52, -0.4], [1.54, -0.3], [1.54, -0.1], [1.54, 0.06], [1.53, 0.14], [1.49, 0.2], [1.44, 0.215], [1.4, 0.2], [1.385, 0.15]].map(([x, y]) => new THREE.Vector2(x, y));
const rimCurve = new THREE.SplineCurve(rimPts).getPoints(60);
const back = new THREE.Mesh(new THREE.CircleGeometry(1.37, 96), bodyMat); back.rotation.y = Math.PI; back.position.z = -0.46; back.userData.kind = 'body'; rim.add(back);
const body = new THREE.Mesh(new THREE.LatheGeometry(rimCurve, 128), bodyMat);
body.geometry.rotateX(Math.PI / 2); body.castShadow = true; body.userData.kind = 'body'; rim.add(body);

const dial = new THREE.Group(); tilt.add(dial);
const FACE = 2.8;

function makeCanvasTex(size) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { c, ctx: c.getContext('2d'), t };
}
const faceTex = makeCanvasTex(2048);
const tickTex = makeCanvasTex(2048);
const face = new THREE.Mesh(new THREE.PlaneGeometry(FACE, FACE),
  new THREE.MeshStandardMaterial({ map: faceTex.t, roughness: 0.65, transparent: true, alphaTest: 0.5 }));
face.position.z = FRONT + 0.005; face.receiveShadow = true; face.userData.kind = 'face';
dial.add(face);

const wedgeMat = new THREE.MeshStandardMaterial({ color: THEMES[0].wedge, roughness: 0.5 });
const wedge = new THREE.Mesh(new THREE.BufferGeometry(), wedgeMat);
wedge.position.z = FRONT + 0.01; wedge.receiveShadow = true;
wedge.raycast = () => {};
dial.add(wedge);

const ticks = new THREE.Mesh(new THREE.PlaneGeometry(FACE, FACE),
  new THREE.MeshStandardMaterial({ map: tickTex.t, roughness: 0.6, transparent: true, depthWrite: false }));
ticks.position.z = FRONT + 0.015; ticks.raycast = () => {};
dial.add(ticks);

// knurled knob (lathe profile, ridges pushed out around the rim)
const knobPts = [[0, 0], [0.36, 0], [0.375, 0.03], [0.375, 0.2], [0.355, 0.25], [0.3, 0.275], [0.15, 0.288], [0, 0.29]]
  .map(([x, y]) => new THREE.Vector2(x, y));
let knobGeo = new THREE.LatheGeometry(knobPts, 192);
{
  const p = knobGeo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const r = Math.hypot(v.x, v.z);
    if (r > 0.36 && v.y > 0.015 && v.y < 0.215) {
      const phi = Math.atan2(v.z, v.x);
      const k = r + 0.014 * Math.max(0, Math.cos(phi * 64));
      v.x *= k / r; v.z *= k / r; p.setXYZ(i, v.x, v.y, v.z);
    }
  }
  knobGeo.rotateX(Math.PI / 2);
  knobGeo.computeVertexNormals();
}
const knobMat = new THREE.MeshPhysicalMaterial({ color: THEMES[0].lip, roughness: 0.45, clearcoat: 0.4, envMapIntensity: 0.55 });
const knob = new THREE.Mesh(knobGeo, knobMat);
knob.position.z = FRONT + 0.012; knob.castShadow = true; knob.userData.kind = 'knob';
dial.add(knob);

// toe beans on the knob
const beanMat = new THREE.MeshPhysicalMaterial({ color: '#ff8fa6', roughness: 0.4, clearcoat: 0.5, envMapIntensity: 0.5 });
const beans = new THREE.Group(); dial.add(beans); // not on the knob itself: the paw stays upright while the knob turns
const beanGeo = new THREE.SphereGeometry(1, 24, 16);
for (const [x, y, rx, ry, rot] of [[0, -0.075, 0.135, 0.105, 0], [-0.175, 0.05, 0.05, 0.066, 0.45], [-0.066, 0.145, 0.052, 0.07, 0.12], [0.066, 0.145, 0.052, 0.07, -0.12], [0.175, 0.05, 0.05, 0.066, -0.45]]) {
  const b = new THREE.Mesh(beanGeo, beanMat);
  b.scale.set(rx, ry, 0.035); b.position.set(x, y, 0.283); b.rotation.z = rot; b.userData.kind = 'knob'; beans.add(b);
}

// status light + glow sprite
const LED_POS = new THREE.Vector3(0, -1.46, FRONT + 0.06);
const ledMat = new THREE.MeshStandardMaterial({ color: '#2b2b2b', emissive: '#22ff66', emissiveIntensity: 0, roughness: 0.2 });
const led = new THREE.Mesh(new THREE.SphereGeometry(0.075, 24, 16), ledMat);
led.scale.z = 0.5; led.position.copy(LED_POS); led.userData.kind = 'led';
dial.add(led);
const glowCanvas = document.createElement('canvas'); glowCanvas.width = glowCanvas.height = 128;
{
  const g = glowCanvas.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
}
const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(glowCanvas), color: '#22ff66', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0 }));
glow.scale.set(0.6, 0.6, 1); glow.position.copy(LED_POS).setZ(FRONT + 0.12);
dial.add(glow);

/* ------------------------------------------------------------------ face drawing */
const FONT = 'Inter, "Pretendard Variable", "Helvetica Neue", Helvetica, Arial, sans-serif';
function scaleBadge(sc) {
  if (sc === 60) return L('60초', '60 SEC');
  if (sc === 3600) return L('60분', '60 MIN');
  return L(`${sc / 3600}시간`, `${sc / 3600} HR`);
}
function scaleOption(sc) {
  if (sc === 60) return L('다이얼 60초', 'Dial: 60 sec');
  if (sc === 3600) return L('다이얼 60분', 'Dial: 60 min');
  return L(`다이얼 ${sc / 3600}시간`, `Dial: ${sc / 3600} hours`);
}
function labelFor(i, sc) {
  const v = (i * sc) / 12;
  if (sc === 60) return String(v);
  if (sc <= 3600) return String(v / 60);
  const mins = v / 60, h = Math.floor(mins / 60), m = Math.round(mins % 60);
  if (h === 0) return String(m);
  return m === 0 ? `${h}h` : `${h}:${pad(m)}`;
}
const BADGE = { x: 0, y: -0.58, w: 0.46, h: 0.18 };

let faceVer = 0;
function drawFace(sc) {
  faceVer++;
  const { c, ctx } = faceTex, S2 = c.width, u = S2 / FACE;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, S2, S2);
  ctx.setTransform(u, 0, 0, -u, S2 / 2, S2 / 2); // unit coords, y up, origin in the middle
  ctx.beginPath(); ctx.arc(0, 0, FACE / 2, 0, TAU);
  const gr = ctx.createRadialGradient(0, 0.3, 0.2, 0, 0, 2);
  gr.addColorStop(0, '#fbfbfa'); gr.addColorStop(1, '#e9ebea');
  ctx.fillStyle = gr; ctx.fill();

  ctx.save(); ctx.scale(1, -1); // text upright
  ctx.fillStyle = '#1b1b1b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = 0; i < 12; i++) {
    const t = labelFor(i, sc), a = (i / 12) * TAU, R = 1.14;
    const size = t.length >= 4 ? 0.17 : t.length === 3 ? 0.2 : 0.25;
    ctx.font = `500 ${size}px ${FONT}`;
    let x = Math.sin(a) * R; const y = -Math.cos(a) * R;
    if (i === 0) x += 0.12;
    ctx.fillText(t, x, y);
  }
  // direction arrow from 0 towards the next label
  ctx.strokeStyle = '#1b1b1b'; ctx.lineWidth = 0.014; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(0, 0, 1.17, -Math.PI / 2 + 0.2, -Math.PI / 2 + 0.36); ctx.stroke();
  const ae = -Math.PI / 2 + 0.38, ax = Math.cos(ae) * 1.17, ay = Math.sin(ae) * 1.17;
  ctx.beginPath(); ctx.moveTo(ax - 0.055, ay - 0.035); ctx.lineTo(ax, ay); ctx.lineTo(ax - 0.05, ay + 0.04); ctx.stroke();
  ctx.restore();
  faceTex.t.needsUpdate = true;
  drawTicks(sc);
}

function drawTicks(sc) {
  const { c, ctx } = tickTex, S2 = c.width, u = S2 / FACE;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, S2, S2);
  ctx.setTransform(u, 0, 0, -u, S2 / 2, S2 / 2);
  ctx.strokeStyle = '#151515'; ctx.lineCap = 'butt';
  const R = 0.96;
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * TAU, major = i % 5 === 0, quarter = i % 15 === 0;
    const len = quarter ? 0.2 : major ? 0.15 : 0.08;
    ctx.lineWidth = major ? 0.02 : 0.011;
    const s = Math.sin(a), co = Math.cos(a);
    ctx.beginPath(); ctx.moveTo(s * (R - len), co * (R - len)); ctx.lineTo(s * R, co * R); ctx.stroke();
  }
  ctx.lineWidth = 0.012; // zero line up to the rim
  ctx.beginPath(); ctx.moveTo(0, R); ctx.lineTo(0, FACE / 2); ctx.stroke();
  // range badge, above the wedge so it can always be read
  ctx.save(); ctx.scale(1, -1);
  ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.beginPath(); ctx.roundRect(BADGE.x - BADGE.w / 2, -BADGE.y - BADGE.h / 2, BADGE.w, BADGE.h, 0.09); ctx.fill();
  ctx.fillStyle = '#1b1b1b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `700 0.092px ${FONT}`; ctx.fillText(scaleBadge(sc), BADGE.x, -BADGE.y + 0.005);
  ctx.restore();
  tickTex.t.needsUpdate = true;
}

let wedgeFrac = -1;
function setWedge(frac) {
  frac = clamp(frac, 0, 1);
  if (Math.abs(frac - wedgeFrac) < 0.0004) return;
  wedgeFrac = frac;
  wedge.geometry.dispose();
  if (frac <= 0) { wedge.geometry = new THREE.BufferGeometry(); return; }
  const len = frac * TAU, seg = Math.max(3, Math.ceil(256 * frac));
  // CircleGeometry runs counter-clockwise from +x; start at 12 o'clock minus the length so it ends at the top.
  wedge.geometry = new THREE.CircleGeometry(0.965, seg, Math.PI / 2 - len, len);
}

/* ------------------------------------------------------------------ kitties + confetti */
// One small cat per finished focus session today. The order is shuffled by date, so each day brings a different crowd.
const KITTIES = ['curl', 'loaf', 'stretch', 'flop', 'wave', 'box', 'fish', 'sit', 'tomato', 'bread', 'stand'];
const KITTY_H = { curl: 0.72, loaf: 0.78, stretch: 1.05, flop: 0.72, wave: 1.0, box: 1.1, fish: 1.0, sit: 1.1, tomato: 1.0, bread: 1.0, stand: 1.0 };
const MAX_KITTIES = 16;
const kitties = [];
function kittyOrder() {
  let seed = [...dayKey(Date.now())].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const a = KITTIES.slice();
  for (let i = a.length - 1; i > 0; i--) { seed = (seed * 1664525 + 1013904223) >>> 0; const j = seed % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
let wideLayout = true;
// wide screens: crowd on both sides; narrow screens: rows on the desk in front
const WIDE = [[-3.0, 1.1], [3.0, 1.1], [-4.6, 0.6], [4.7, 0.6], [-6.2, 1.1], [6.3, 1.1], [-3.8, -1.0], [4.9, -1.4], [-5.4, -1.1], [6.5, -1.1],
  [-7.6, 0.2], [7.8, 0.2], [-7.0, -1.5], [8.0, -1.6], [-9.0, 1.0], [9.2, 1.0]];
const TALL = [[0, 2.7], [-1.0, 2.6], [1.0, 2.6], [-2.0, 2.3], [2.0, 2.3]];
const kittySlot = (i) => { const t = wideLayout ? WIDE : TALL, q = t[i % t.length]; return new THREE.Vector3(q[0], DESK_Y, q[1]); };
function placeKitties() {
  kitties.forEach((g, i) => {
    g.userData.home.copy(kittySlot(i)); g.visible = wideLayout || i < TALL.length; g.userData.shadow.visible = g.visible && g.userData.ready;
    g.userData.size = wideLayout ? 1 : 0.6; g.userData.shadow.scale.setScalar(g.userData.size);
    g.userData.face = -g.userData.home.x * 0.1 + ((i * 37) % 10 - 5) * 0.04;
    g.userData.shadow.position.set(g.userData.home.x, DESK_Y + 0.005, g.userData.home.z);
  });
}
function addKitty(dropIn) {
  if (kitties.length >= MAX_KITTIES) return;
  const i = kitties.length, order = kittyOrder(), id = order[i % order.length];
  const g = new THREE.Group();
  g.userData = { kind: 'kitty', id, home: new THREE.Vector3(), vy: 0, y: dropIn ? 6 : 0, sq: 0, sqv: 0, spin: 0, face: 0, turn: 0, ph: i * 1.7, ready: false };
  const sh = new THREE.Mesh(kittyShadowGeo, new THREE.MeshBasicMaterial({ map: kittyBlur.t, color: '#000', transparent: true, opacity: 0.4, depthWrite: false }));
  sh.rotation.x = -Math.PI / 2; sh.renderOrder = 1; g.userData.shadow = sh;
  scene.add(sh); scene.add(g); kitties.push(g); placeKitties();
  loadGlb(id).then((src) => {
    const m = new THREE.Group(), turned = src.clone(true);
    turned.rotation.y = Math.PI; m.add(turned);
    m.quaternion.fromArray(REST[id] || [0, 0, 0, 1]); m.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(m, true), k = KITTY_H[id] * 1.45 / (b.max.y - b.min.y);
    m.scale.setScalar(k); m.position.set(-(b.min.x + b.max.x) / 2 * k, -b.min.y * k, -(b.min.z + b.max.z) / 2 * k);
    m.traverse((o) => { o.userData = { kind: 'kitty', ref: g }; if (o.isMesh) { toyMaterial(o.material); o.castShadow = true; } });
    g.add(m); g.userData.ready = true; placeKitties();
  }).catch(() => {});
}
function syncKitties() {
  const n = Math.min(MAX_KITTIES, todayFocus().length);
  while (kitties.length > n) { const t = kitties.pop(); scene.remove(t); scene.remove(t.userData.shadow); }
  while (kitties.length < n) addKitty(false);
}

const CONF = 180;
const confetti = new THREE.InstancedMesh(new THREE.BoxGeometry(0.13, 0.07, 0.01), new THREE.MeshStandardMaterial({ roughness: 0.5, side: THREE.DoubleSide }), CONF);
confetti.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
confetti.castShadow = true; confetti.frustumCulled = false;
scene.add(confetti);
const parts = Array.from({ length: CONF }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), life: 0 }));
const dummy = new THREE.Object3D();
const confColors = ['#ff6b6b', '#ffd43b', '#51cf66', '#339af0', '#cc5de8', '#ff922b'].map((c) => new THREE.Color(c));
function hideConfetti() {
  dummy.scale.setScalar(0); dummy.updateMatrix();
  for (let i = 0; i < CONF; i++) confetti.setMatrixAt(i, dummy.matrix);
  confetti.instanceMatrix.needsUpdate = true;
}
function burst() {
  const top = new THREE.Vector3(0, DESK_Y + catH, 0.6);
  root.localToWorld(top);
  parts.forEach((q, i) => {
    q.p.copy(top).add(new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 0.3, (Math.random() - 0.5) * 0.6));
    const a = Math.random() * TAU, s = 1.5 + Math.random() * 3.5;
    q.v.set(Math.cos(a) * s * 0.7, 2.5 + Math.random() * 3.5, Math.sin(a) * s * 0.4 + 1.4);
    q.r.set(Math.random() * TAU, Math.random() * TAU, 0);
    q.w.set((Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20);
    q.life = 4 + Math.random() * 1.5;
    confetti.setColorAt(i, confColors[i % confColors.length]);
  });
  confetti.instanceColor.needsUpdate = true;
}
hideConfetti();

/* ------------------------------------------------------------------ motion state */
const EL_REST = 0.158, EL_MIN = 0.02, EL_MAX = 1.35;
const faceFront = () => { M.front = true; M.yawV = 0; setZoom(1); };
const ZOOM_MIN = 0.35, ZOOM_MAX = 2;
function setZoom(z) { S.zoom = clamp(z, ZOOM_MIN, ZOOM_MAX); save(); }
const M = {
  zoom: S.zoom, ty: 0, yawV: 0, el: EL_REST, front: false,     // free turn: yaw, its speed, camera height angle
  tx: 0, tvx: 0, rz: 0, rvz: 0, // tilt springs
  hop: 0, hopV: 0, sq: 0, sqv: 0,              // hop + squash
  spinT: -1, spinTo: 0, spinSwapped: false,
  press: 0, pressV: 0,                          // knob press depth
  nod: 0, nodV: 0, lookX: 0, lookY: 0,           // head
  knobAngle: 0, ringT: -1, pulse: 0,
};
function spring(x, v, k, c, dt) { const a = -k * x - c * v; v += a * dt; x += v * dt; return [x, v]; }

/* ------------------------------------------------------------------ timer logic */
const remainingNow = () => (S.running ? Math.max(0, (S.endAt - Date.now()) / 1000) : S.remaining);
const pickScale = (sec) => SCALES.find((s) => s >= sec) || SCALES[SCALES.length - 1];

function changeScale(sc, animate = true) {
  if (sc === S.scale && M.spinT < 0) return;
  if (!animate) { S.scale = sc; drawFace(sc); syncScaleSelect(); return; }
  M.spinT = 0; M.spinTo = sc; M.spinSwapped = false; sfx.whoosh();
}
function ensureScaleFits(sec) {
  const target = M.spinT >= 0 ? M.spinTo : S.scale;
  if (sec > target) changeScale(pickScale(sec));
}

function setDuration(sec, phase) {
  sec = clamp(Math.round(sec), 0, MAX);
  stopRinging();
  S.running = false; S.total = sec; S.remaining = sec;
  S.phase = phase || (Object.keys(PRESETS).find((k) => PRESETS[k] === sec) || 'custom');
  const fit = pickScale(sec);
  if (fit !== S.scale) changeScale(fit);
  syncInputs(); syncUI(); save();
}
function start() {
  stopRinging();
  if (S.remaining <= 0) S.remaining = S.total;
  if (S.remaining <= 0) { toast(L('시간을 먼저 정해 주세요', 'Set a time first')); poke(0.3); return; }
  ac();
  S.running = true; S.endAt = Date.now() + S.remaining * 1000;
  if (!S.startedAt) S.startedAt = Date.now();
  sfx.start(); M.pressV -= 3; M.hopV = 1.6;
  syncUI(); save(true);
}
function pause() {
  S.remaining = remainingNow(); S.running = false;
  sfx.pause(); M.pressV -= 2;
  syncUI(); save(true);
}
function toggle() { if (M.ringT >= 0) { stopRinging(); return; } S.running ? pause() : start(); }
function reset() {
  stopRinging();
  S.running = false; S.remaining = S.total; S.startedAt = 0;
  sfx.thunk(); M.rvz += 2.5;
  syncUI(); save();
}
function addTime(sec) {
  const r = clamp(remainingNow() + sec, 0, MAX);
  if (S.running) S.endAt = Date.now() + r * 1000; else S.remaining = r;
  if (r > S.total) { S.total = r; syncInputs(); }
  ensureScaleFits(r); sfx.click(); syncUI(); save();
}

let nextPhaseTimer = 0;
function finish() {
  const done = S.phase;
  S.running = false; S.remaining = 0;
  S.history.push({ t: Date.now(), p: done, d: S.total });
  S.startedAt = 0;
  save(true);
  M.ringT = 0; sfx.alarm(); burst();
  if (navigator.vibrate) try { navigator.vibrate([200, 100, 200, 100, 300]); } catch (e) { /* ignore */ }
  document.title = L('시간이 다 됐어요! · 고양이 타이머', 'Time is up! · Cat Timer');
  let next = null;
  if (done === 'focus') {
    S.focusInCycle = (S.focusInCycle || 0) + 1;
    next = S.focusInCycle % 4 === 0 ? 'long' : 'short';
    setTimeout(() => { addKitty(true); bumpTally(); }, 600);
    toast(next === 'long' ? L('네 번 연속 집중! 길게 쉬어요.', 'Four in a row. Take a long break.') : L('집중 끝! 잠깐 쉬어요.', 'Focus done. Short break next.'));
  } else if (done === 'short' || done === 'long') {
    next = 'focus'; toast(L('휴식 끝! 다시 집중해요.', 'Break over. Back to focus.'));
  } else toast(L('시간이 다 됐어요!', 'Time is up!'));
  syncUI(); renderRecord();
  clearTimeout(nextPhaseTimer);
  if (next) {
    nextPhaseTimer = setTimeout(() => {
      if (S.running || S.remaining > 0) return; // user already moved on
      setDuration(PRESETS[next], next);
      if (S.auto) start();
    }, S.auto ? 4200 : 2600);
  }
}
function stopRinging() {
  if (M.ringT < 0) return;
  M.ringT = -1; sfx.stopAlarm();
  $('#digits').classList.remove('done');
}

/* ------------------------------------------------------------------ UI */
const inH = $('#inH'), inM = $('#inM'), inS = $('#inS');
const fmt = (sec, forceH) => {
  sec = Math.ceil(sec - 1e-6);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 || forceH ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
};
function syncInputs() {
  const t = S.total;
  inH.value = pad(Math.floor(t / 3600)); inM.value = pad(Math.floor((t % 3600) / 60)); inS.value = pad(t % 60);
}
function readInputs() {
  const n = (el, max) => clamp(parseInt(el.value.replace(/\D/g, ''), 10) || 0, 0, max);
  return n(inH, 99) * 3600 + n(inM, 59) * 60 + n(inS, 59);
}
for (const el of [inH, inM, inS]) {
  el.addEventListener('focus', () => el.select());
  el.addEventListener('input', () => {
    el.value = el.value.replace(/\D/g, '').slice(0, 2);
    if (el.value.length === 2) { const nx = el === inH ? inM : el === inM ? inS : null; if (nx) nx.focus(); }
  });
  el.addEventListener('change', () => setDuration(readInputs()));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { setDuration(readInputs()); el.blur(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const max = el === inH ? 99 : 59;
      const v = ((parseInt(el.value, 10) || 0) + (e.key === 'ArrowUp' ? 1 : -1) + max + 1) % (max + 1);
      el.value = pad(v); setDuration(readInputs()); sfx.click();
    }
  });
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const max = el === inH ? 99 : 59;
    const v = ((parseInt(el.value, 10) || 0) + (e.deltaY < 0 ? 1 : -1) + max + 1) % (max + 1);
    el.value = pad(v); setDuration(readInputs()); sfx.click();
  }, { passive: false });
}

const sel = $('#selScale');
SCALES.forEach((sc) => { const o = document.createElement('option'); o.value = sc; o.textContent = scaleOption(sc); sel.appendChild(o); });
function syncScaleSelect() { sel.value = String(M.spinT >= 0 ? M.spinTo : S.scale); }
sel.addEventListener('change', () => {
  const sc = +sel.value;
  if (S.total > sc) { setDuration(sc); }
  if (remainingNow() > sc) { S.remaining = sc; if (S.running) S.endAt = Date.now() + sc * 1000; }
  changeScale(sc); save();
});

$('#btnStart').addEventListener('click', toggle);
$('#btnReset').addEventListener('click', reset);
$('#btnPlus').addEventListener('click', () => addTime(60));
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
  const p = b.dataset.preset; setDuration(PRESETS[p], p); sfx.click(); M.rvz += 1.5;
}));

const sw = $('#swatches');
THEMES.forEach((t, i) => {
  const b = document.createElement('button');
  b.className = 'swatch'; b.style.background = `url(faces/${t.id}.webp) center / cover, ${t.lip}`; 
  b.addEventListener('click', () => setTheme(i, true));
  sw.appendChild(b);
});
const chkTick = $('#chkTick'), chkAuto = $('#chkAuto');
chkTick.checked = S.tick; chkAuto.checked = S.auto;
chkTick.addEventListener('change', () => { S.tick = chkTick.checked; save(); });
chkAuto.addEventListener('change', () => { S.auto = chkAuto.checked; save(); });
const btnSound = $('#btnSound');
function syncSound() { btnSound.classList.toggle('off', !S.sound); }
btnSound.addEventListener('click', () => { S.sound = !S.sound; syncSound(); save(); if (S.sound) sfx.pop(); else sfx.stopAlarm(); });

const help = $('#help');
$('#btnHelp').addEventListener('click', () => help.showModal());
const supportDlg = $('#support');
$('#btnSupport').addEventListener('click', () => { supportDlg.showModal(); M.sqv += 4; sfx.pop(); });
$('#helpSupport').addEventListener('click', (e) => { e.preventDefault(); help.close(); supportDlg.showModal(); });
document.querySelectorAll('a.toss').forEach((a) => a.addEventListener('click', (e) => { // 토스 앱은 휴대폰에만 있다. PC에서는 계좌를 복사해 준다
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return;
  e.preventDefault();
  const no = new URLSearchParams(a.getAttribute('href').split('?')[1]).get('accountNo'), msg = L(`토스뱅크 ${no}`, `Toss Bank ${no}`);
  const p = navigator.clipboard ? navigator.clipboard.writeText(no) : Promise.reject(new Error('no clipboard'));
  p.then(() => note(L(`${msg} 계좌번호를 복사했어요`, `${msg} copied`)), () => note(msg));
  function note(t) { a.textContent = t; clearTimeout(a._t); a._t = setTimeout(() => { a.textContent = L(KO.get(a), a.dataset.en); }, 6000); }
}));
document.querySelectorAll('[data-support]:not(.toss)').forEach((a) => a.addEventListener('click', () => {
  setTimeout(() => toast(L('고마워요!', 'Thank you!')), 300); M.hopV = 2.4; burst();
}));

function setTheme(i, bounce) {
  S.theme = (i + THEMES.length) % THEMES.length;
  const t = THEMES[S.theme];
  if (catId !== t.id) setCat(t.id);
  bodyMat.color.set(t.body); lipMat.color.set(t.lip); knobMat.color.set(t.lip); wedgeMat.color.set(t.wedge);
  const r = document.documentElement.style;
  r.setProperty('--bg1', t.bg1); r.setProperty('--bg2', t.bg2); r.setProperty('--accent', t.wedge); r.setProperty('--body', t.body);
  document.body.classList.toggle('dark', !!t.dark);
  const icon = $('link[rel=icon]'); icon.href = icon.href.replace(/fill='%23\w+'/, `fill='%23${t.body.slice(1)}'`); // the tab icon follows the cat
  document.querySelectorAll('.swatch').forEach((b, k) => b.classList.toggle('on', k === S.theme));
  if (bounce) { M.sqv += 6; M.hopV = 2.2; sfx.mew(0.85 + S.theme * 0.07); }
  save();
}

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  const hint = $('#hint'); if (!hint.hidden) hint.classList.add('fade');
}
function bumpTally() {
  const el = $('#tally'); el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
}

let lastDigits = '', lastSec = -1;
function syncUI() {
  const r = remainingNow();
  const txt = fmt(r, S.total >= 3600);
  if (txt !== lastDigits) { $('#digits').textContent = txt; lastDigits = txt; }
  $('#phase').textContent = phaseName(S.phase);
  $('#btnStart').textContent = M.ringT >= 0 ? L('그만', 'Stop') : S.running ? L('멈춤', 'Pause') : (r > 0 && r < S.total ? L('이어서', 'Resume') : L('시작', 'Start'));
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === S.phase));
  $('#tallyN').textContent = todayFocus().length;
  $('#digits').classList.toggle('done', M.ringT >= 0);
  if (M.ringT < 0) document.title = S.running ? `${fmt(r)} · ${phaseName(S.phase)}` : appName();
}

/* ------------------------------------------------------------------ record drawer */
const drawer = $('#record');
function openRecord(open) {
  if (open) { drawer.hidden = false; renderRecord(); requestAnimationFrame(() => drawer.classList.add('open')); }
  else { drawer.classList.remove('open'); setTimeout(() => { if (!drawer.classList.contains('open')) drawer.hidden = true; }, 380); }
}
$('#btnRecord').addEventListener('click', () => openRecord(drawer.hidden));
$('#btnCloseRecord').addEventListener('click', () => openRecord(false));
const human = (sec) => {
  const m = Math.round(sec / 60);
  if (m < 60) return L(`${m}분`, `${m}m`);
  const h = Math.floor(m / 60), mm = m % 60;
  return L(mm ? `${h}시간 ${mm}분` : `${h}시간`, mm ? `${h}h ${mm}m` : `${h}h`);
};
function renderRecord() {
  if (drawer.hidden) return;
  const focus = S.history.filter((h) => h.p === 'focus');
  const byDay = {};
  focus.forEach((h) => { const k = dayKey(h.t); byDay[k] = (byDay[k] || 0) + h.d; });
  const today = dayKey(Date.now());
  const tf = todayFocus();
  $('#stToday').textContent = human(tf.reduce((a, h) => a + h.d, 0));
  $('#stSessions').textContent = tf.length;
  $('#stTotal').textContent = human(focus.reduce((a, h) => a + h.d, 0));
  let streak = 0; const d = new Date();
  if (!byDay[today]) d.setDate(d.getDate() - 1); // today not done yet does not break the streak
  while (byDay[dayKey(d)]) { streak++; d.setDate(d.getDate() - 1); }
  $('#stStreak').textContent = streak;

  const bars = $('#bars'); bars.innerHTML = '';
  const days = [];
  for (let i = 6; i >= 0; i--) { const x = new Date(); x.setDate(x.getDate() - i); days.push(x); }
  const max = Math.max(1500, ...days.map((x) => byDay[dayKey(x)] || 0));
  days.forEach((x) => {
    const k = dayKey(x), v = byDay[k] || 0;
    const el = document.createElement('div'); el.className = 'bar' + (k === today ? ' today' : '');
    el.title = `${k}: ${human(v)}`;
    el.innerHTML = `<i style="height:${Math.max(3, (v / max) * 100)}%"></i><span>${v ? human(v) : ''}</span><span>${x.toLocaleDateString(L('ko-KR', 'en-US'), { weekday: 'narrow' })}</span>`;
    bars.appendChild(el);
  });

  const log = $('#log'); log.innerHTML = '';
  const recent = S.history.slice(-40).reverse();
  if (!recent.length) log.innerHTML = `<li class="empty">${L('아직 없어요. 타이머를 끝내면 여기에 쌓여요.', 'Nothing yet. Finish a timer and it shows up here.')}</li>`;
  recent.forEach((h) => {
    const li = document.createElement('li'); li.className = h.p;
    const when = new Date(h.t);
    const dstr = dayKey(h.t) === today ? when.toLocaleTimeString(L('ko-KR', 'en-US'), { hour: '2-digit', minute: '2-digit' })
      : when.toLocaleDateString(L('ko-KR', 'en-US'), { month: 'short', day: 'numeric' }) + ' ' + when.toLocaleTimeString(L('ko-KR', 'en-US'), { hour: '2-digit', minute: '2-digit' });
    li.innerHTML = `<span class="k">${phaseName(h.p)} · ${fmt(h.d)}</span><span class="t">${dstr}</span>`;
    log.appendChild(li);
  });
  $('#storeNote').textContent = store.mode === 'cookie' ? L('쿠키에 저장됨 (저장소 막힘)', 'Saved in a cookie (storage blocked)') : L('이 브라우저에 저장됨', 'Saved in this browser');
}
$('#btnClear').addEventListener('click', () => {
  if (!confirm(L('저장된 기록과 고양이를 모두 지울까요?', 'Clear all saved sessions and cats?'))) return;
  S.history = []; S.focusInCycle = 0; save(true); syncKitties(); syncUI(); renderRecord();
  toast(L('기록을 지웠어요', 'Record cleared'));
});
$('#btnExport').addEventListener('click', () => {
  const rows = ['ended_at,phase,seconds', ...S.history.map((h) => `${new Date(h.t).toISOString()},${h.p},${h.d}`)];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  a.download = 'cat-timer-record.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

/* ------------------------------------------------------------------ pointer interaction */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const pickables = [body, back, face, knob, beans, led, catHolder];
let drag = null;

function setNdc(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
function hitTest(e) {
  setNdc(e);
  const hits = ray.intersectObjects([...pickables, ...kitties], true);
  return hits.length ? hits[0] : null;
}
const facePlane = new THREE.Plane(), tmpV = new THREE.Vector3(), tmpN = new THREE.Vector3();
function dialPoint(e) {
  setNdc(e);
  face.updateMatrixWorld();
  tmpN.set(0, 0, 1).transformDirection(face.matrixWorld);
  facePlane.setFromNormalAndCoplanarPoint(tmpN, face.getWorldPosition(tmpV));
  const p = new THREE.Vector3();
  if (!ray.ray.intersectPlane(facePlane, p)) return null;
  return face.worldToLocal(p);
}
const angleOf = (p) => { let a = Math.atan2(p.x, p.y); if (a < 0) a += TAU; return a; };
const wrapPi = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

function stepFor(e) { return e.shiftKey ? Math.max(1, S.scale / 3600) : S.scale / 60; }
function dialSet(sec, e, d = drag) {
  const st = stepFor(e);
  const v = clamp(Math.round(sec / st) * st, 0, S.scale);
  if (v !== d.lastVal) {
    sfx.click(); d.lastVal = v;
    if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) try { navigator.vibrate(4); } catch (err) { /* ignore */ }
  }
  S.remaining = v; S.total = v;
  S.phase = Object.keys(PRESETS).find((k) => PRESETS[k] === v) || 'custom';
  syncInputs(); syncUI();
}

canvas.addEventListener('pointerdown', (e) => {
  if (pinch || (e.button !== 0 && e.pointerType === 'mouse')) return;
  ac();
  canvas.setPointerCapture(e.pointerId);
  const h = hitTest(e);
  const kind = h ? (h.object.userData.kind || 'none') : 'none';
  drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, kind, hit: h, lastVal: -1 };
  if (S.seenHint === false) { S.seenHint = true; save(); $('#hint').classList.add('fade'); }

  if (kind === 'face') {
    const p = face.worldToLocal(h.point.clone());
    if (Math.abs(p.x - BADGE.x) < BADGE.w / 2 + 0.05 && Math.abs(p.y - BADGE.y) < BADGE.h / 2 + 0.05) { drag.kind = 'badge'; return; }
    if (Math.hypot(p.x, p.y) < 1.3) {
      drag.kind = 'dial'; startDial(e, p);
    } else drag.kind = 'body';
  }
  M.yawV = 0; M.front = false; // a touch catches a spinning cat
  if (drag.kind === 'knob') { M.pressV -= 4; sfx.thunk(); }
  if (drag.kind === 'body' || drag.kind === 'none') {
    drag.kind = drag.kind === 'none' ? 'tilt' : 'body';
    drag.el0 = M.el; drag.ty0 = M.ty;
  }
  canvas.classList.add('dragging');
});

function startDial(e, p, d = drag) {
  stopRinging(); clearTimeout(nextPhaseTimer);
  d.wasRunning = S.running;
  if (S.running) { S.remaining = remainingNow(); S.running = false; }
  d.acc = angleOf(p);
  // grabbing near the top of a full dial means "keep it full", not "drop to zero"
  if (S.remaining >= S.scale * 0.95 && d.acc < 0.35) d.acc = TAU;
  d.prevA = angleOf(p);
  dialSet((d.acc / TAU) * S.scale, e, d);
}
function moveDial(e, p, d = drag) {
  const a = angleOf(p);
  d.acc = clamp(d.acc + wrapPi(a - d.prevA), 0, TAU);
  d.prevA = a;
  dialSet((d.acc / TAU) * S.scale, e, d);
}
function endDial(d) {
  if (S.remaining > 0 && d.wasRunning) start(); else syncUI();
  save();
}

canvas.addEventListener('pointermove', (e) => {
  if (!drag) {
    if (e.pointerType === 'mouse') {
      const h = hitTest(e), k = h && h.object.userData.kind;
      canvas.classList.toggle('pointer', k === 'knob' || k === 'led' || k === 'kitty' || k === 'face');
    }
    return;
  }
  if (e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) > 6) {
    drag.moved = true;
    if (drag.kind === 'knob') { // turning the knob works like turning the dial
      const p = dialPoint(e);
      if (p) { drag.kind = 'dial'; startDial(e, p); }
    }
    if (drag.kind === 'kitty' || drag.kind === 'led' || drag.kind === 'badge') { drag.kind = 'tilt'; drag.el0 = M.el; drag.ty0 = M.ty; }
  }
  if (drag.kind === 'dial') {
    const p = dialPoint(e); if (!p) return;
    moveDial(e, p);
  } else if ((drag.kind === 'tilt' || drag.kind === 'body') && drag.moved) {
    // free turn: any angle sideways, from desk level to nearly straight down; it stays where you leave it
    const ny = drag.ty0 + dx * 0.009, ne = clamp(drag.el0 + dy * 0.006, EL_MIN, EL_MAX);
    const now = performance.now(), gap = Math.max(8, now - (drag.t || now - 16)) / 1000; drag.t = now;
    M.yawV = M.yawV * 0.5 + ((ny - M.ty) / gap) * 0.5; M.front = false;
    M.ty = ny; M.el = ne;
  }
});

function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  if (performance.now() - (d.t || 0) > 80) M.yawV = 0; // held still before letting go: no spin
  canvas.classList.remove('dragging');
  if (d.kind === 'dial') endDial(d);
  else if (!d.moved) {
    if (d.kind === 'knob') toggle();
    else if (d.kind === 'led') setTheme(S.theme + 1, true);
    else if (d.kind === 'badge') cycleScale();
    else if (d.kind === 'kitty') squishKitty(d.hit.object.userData.ref);
    else if (d.kind === 'body') poke(d.hit ? d.hit.point.x : 0);
    else if (M.ringT >= 0) stopRinging();
  }
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('dblclick', (e) => { if (!hitTest(e)) faceFront(); });
canvas.addEventListener('pointercancel', endDrag);

function wheelDial(e) {
  e.preventDefault();
  if (S.running && M.ringT < 0) { addTime(e.deltaY < 0 ? S.scale / 60 : -S.scale / 60); return; }
  const st = S.scale / 60;
  const v = clamp(Math.round((S.remaining + (e.deltaY < 0 ? st : -st)) / st) * st, 0, S.scale);
  stopRinging();
  S.remaining = v; S.total = v; S.phase = Object.keys(PRESETS).find((k) => PRESETS[k] === v) || 'custom';
  sfx.click(); syncInputs(); syncUI(); save();
}
// over the dial the wheel sets time; anywhere else, and for a trackpad pinch, it zooms
let wheelAt = 0, wheelZooms = false;
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const now = performance.now();
  if (now - wheelAt > 250) { const h = hitTest(e), k = h && h.object.userData.kind; wheelZooms = k !== 'face' && k !== 'knob'; } // one scroll keeps one meaning
  wheelAt = now;
  if (!e.ctrlKey && !wheelZooms) { wheelDial(e); return; }
  const px = clamp(e.deltaY * (e.deltaMode === 1 ? 16 : 1), -60, 60);
  setZoom(S.zoom * Math.exp(-px * (e.ctrlKey ? 0.012 : 0.0025)));
}, { passive: false });

// two fingers: pinch to zoom
const fingers = new Map();
let pinch = null;
const span = () => { const [a, b] = [...fingers.values()]; return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)); };
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  if (e.isPrimary) { fingers.clear(); pinch = null; before = { remaining: S.remaining, total: S.total, phase: S.phase, running: S.running, endAt: S.endAt }; }
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (fingers.size !== 2) return;
  if (drag) { // the first finger may already have moved the dial: put the time back
    if (drag.kind === 'dial') { Object.assign(S, before); syncInputs(); syncUI(); save(); }
    drag = null; M.yawV = 0; canvas.classList.remove('dragging');
  }
  pinch = { d: span(), z: S.zoom };
}, true);
let before = null;
canvas.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && fingers.size === 2) setZoom(pinch.z * span() / pinch.d);
});
['pointerup', 'pointercancel'].forEach((t) => canvas.addEventListener(t, (e) => { fingers.delete(e.pointerId); if (fingers.size < 2) pinch = null; }));

const look = { x: 0, y: 0 };
window.addEventListener('pointermove', (e) => {
  look.x = clamp((e.clientX / innerWidth) * 2 - 1, -1, 1); look.y = clamp(1 - (e.clientY / innerHeight) * 2, -1, 1);
});

function poke(x) {
  M.hopV = 3.2; M.rvz += (x >= 0 ? -1 : 1) * 3.5; M.sqv -= 4; M.nodV += 5; sfx.mew();
}
function squishKitty(t) {
  if (!t) return;
  const u = t.userData; u.vy = 3.4 + Math.random(); u.sqv -= 6; u.spin = (Math.random() - 0.5) * 14; sfx.mew(1.25 + Math.random() * 0.4);
}
function cycleScale() {
  const minSc = pickScale(remainingNow());
  const cur = SCALES.indexOf(M.spinT >= 0 ? M.spinTo : S.scale);
  let next = SCALES[(cur + 1) % SCALES.length];
  if (next < minSc) next = minSc;
  if (next === S.scale) next = SCALES[(SCALES.indexOf(next) + 1) % SCALES.length];
  changeScale(next); toast(scaleOption(next)); save();
}

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea') || document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (k === 'r') reset();
  else if (k === 'c') setTheme(S.theme + 1, true);
  else if (k === 'f') faceFront();
  else if (!e.metaKey && !e.ctrlKey && (k === '+' || k === '=')) setZoom(S.zoom * 1.2);
  else if (!e.metaKey && !e.ctrlKey && k === '-') setZoom(S.zoom / 1.2);
  else if (k === 'm') btnSound.click();
  else if (k === 'h') openRecord(drawer.hidden);
  
  else if (k === '?' || k === '/') help.showModal();
  else if (e.key === 'ArrowUp') { e.preventDefault(); addTime(60); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); addTime(-60); }
  else if (k === 'escape') openRecord(false);
});

/* ------------------------------------------------------------------ layout + loop */
let camD = 12;
function aimCamera() {
  const c = Math.cos(M.el);
  camera.position.set(Math.sin(0.11) * c, Math.sin(M.el), Math.cos(0.11) * c).multiplyScalar(camD / M.zoom).add(camTarget);
  camera.lookAt(camTarget);
}
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // free area for the timer: below the top bar and beside or above the panel
  const pr = OG ? { left: w - 600, top: h } : document.getElementById('panel').getBoundingClientRect();
  const side = OG || pr.left > w * 0.45;
  const top = OG ? 0 : 60, bottom = side ? h - 8 : pr.top - 8;
  const left = 0, right = side ? pr.left - 8 : w;
  const aw = right - left, ah = Math.max(120, bottom - top);
  const worldH = catH * 1.1 + (aw > ah * 1.15 ? 0 : 0.9), worldW = 5.2, tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  if ((aw > ah * 1.15) !== wideLayout) { wideLayout = !wideLayout; placeKitties(); }
  const dH = (worldH * h / ah) / (2 * tanH);
  const dW = (worldW * w / aw) / (2 * tanH * camera.aspect);
  const d = Math.max(dH, dW, 10);
  camD = d; aimCamera();
  // move the picture so the timer sits in the middle of the free area
  const offX = w / 2 - (left + right) / 2, offY = h / 2 - (top + bottom) / 2;
  camera.setViewOffset(w, h, offX, offY, w, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

function checkFinish() {
  if (S.running && Date.now() >= S.endAt) finish();
}
setInterval(() => { checkFinish(); if (document.hidden) syncUI(); }, 500);

const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 1 / 20), t = clock.elapsedTime;
  checkFinish();
  const rem = remainingNow();

  // per-second effects
  const secNow = Math.ceil(rem);
  if (S.running && secNow !== lastSec) {
    if (S.tick && lastSec >= 0) sfx.tick(secNow % 2 === 0);
    if (secNow <= 10 && secNow > 0) { M.pulse = 1; if (!S.tick) sfx.tick(true); }
    lastSec = secNow;
  }
  M.pulse = Math.max(0, M.pulse - dt * 3.5);

  M.zoom += (S.zoom - M.zoom) * Math.min(1, dt * 12);

  // springs
  if (!drag || (drag.kind !== 'tilt' && drag.kind !== 'body') || !drag.moved) {
    [M.tx, M.tvx] = spring(M.tx, M.tvx, 55, 4.5, dt);
    if (M.front) { // back to the front the short way round
      const e = Math.min(1, dt * 6); M.ty += (Math.round(M.ty / TAU) * TAU - M.ty) * e; M.el += (EL_REST - M.el) * e;
    } else { M.ty += M.yawV * dt; M.yawV *= Math.pow(0.03, dt); }
  }
  [M.rz, M.rvz] = spring(M.rz, M.rvz, 90, 5, dt);
  [M.sq, M.sqv] = spring(M.sq, M.sqv, 160, 9, dt);
  [M.press, M.pressV] = spring(M.press, M.pressV, 260, 18, dt);
  M.hopV -= 22 * dt; M.hop += M.hopV * dt;
  if (M.hop < 0) {
    if (M.hopV < -1.5) M.sqv -= Math.min(6, -M.hopV * 0.8);
    M.hop = 0; M.hopV = Math.abs(M.hopV) > 1.2 ? -M.hopV * 0.3 : 0;
  }

  // ringing: an alarm-clock dance
  let ring = 0;
  if (M.ringT >= 0) {
    M.ringT += dt;
    const fade = Math.max(0, 1 - M.ringT / 4.5);
    ring = Math.sin(t * 48) * 0.07 * fade;
    if (M.hop === 0 && fade > 0 && Math.random() < 0.25) M.hopV = 1.3;
    const blink = Math.sin(t * 18) > 0;
    ledMat.emissive.set('#ff3b30'); ledMat.emissiveIntensity = blink ? 3 : 0.2;
    glow.material.color.set('#ff3b30'); glow.material.opacity = blink ? 0.9 : 0;
    if (M.ringT > 4.5) stopRinging(), syncUI();
  } else if (S.running) {
    const ph = (Date.now() - S.endAt) / 1000;
    const beat = Math.pow(Math.max(0, Math.cos((ph % 1) * Math.PI)), 6);
    ledMat.emissive.set('#22ff66'); ledMat.emissiveIntensity = 0.8 + beat * 2.2;
    glow.material.color.set('#22ff66'); glow.material.opacity = 0.35 + beat * 0.5;
  } else {
    ledMat.emissiveIntensity = Math.max(0, ledMat.emissiveIntensity - dt * 4);
    glow.material.opacity = Math.max(0, glow.material.opacity - dt * 3);
  }

  // scale-change spin
  let spin = 0;
  if (M.spinT >= 0) {
    M.spinT += dt / 0.85;
    if (!M.spinSwapped && M.spinT >= 0.5) { M.spinSwapped = true; S.scale = M.spinTo; drawFace(S.scale); syncScaleSelect(); save(); }
    if (M.spinT >= 1) { M.spinT = -1; } else spin = ease(M.spinT) * TAU;
  }

  // idle float
  const idle = drag ? 0 : Math.sin(t * 0.8) * 0.025;
  root.position.y = M.hop;
  root.rotation.set(0, REST_Y + spin, 0);
  contact.rotation.y = REST_Y + spin + M.ty;
  contact.material.opacity = 0.42 * clamp(1 - M.hop / 1.2 - Math.abs(M.tx) * 0.8, 0.15, 1);
  const cs = 1 + M.hop * 0.25; contact.scale.set(cs, cs, 1);
  tilt.rotation.set(M.tx + idle, M.ty, M.rz + ring);
  const sq = M.sq * 0.05 + Math.sin(t * (S.running ? 1.4 : 2)) * 0.006, pul = M.pulse * 0.025;
  tilt.scale.set(1 - sq * 0.5 + pul, 1 + sq + pul, 1 - sq * 0.5 + pul);
  tilt.position.y = (tilt.scale.y - 1) * 1.8; // squash about the desk, not the middle

  // wedge + knob
  const frac = rem / S.scale;
  setWedge(frac);
  const targetKnob = -clamp(frac, 0, 1) * TAU;
  M.knobAngle += (targetKnob - M.knobAngle) * Math.min(1, dt * 18);
  knob.rotation.z = M.knobAngle;
  knob.position.z = beans.position.z = FRONT + 0.012 + M.press * 0.02;

  // head: follows the pointer a little, tips to the side on a break, nods slowly while focusing
  [M.nod, M.nodV] = spring(M.nod, M.nodV, 120, 7, dt);
  const rest = S.phase === 'short' || S.phase === 'long', calm = Math.min(1, dt * 3);
  const facing = Math.max(0, Math.cos(M.ty)); // only look at the pointer when it is in front
  M.lookX += ((S.running && !rest ? look.x * 0.35 : look.x) * facing - M.lookX) * calm;
  M.lookY += ((S.running && !rest ? -0.35 + look.y * 0.2 : look.y) - M.lookY) * calm;
  const danceZ = M.ringT >= 0 ? Math.sin(t * 9) * 0.16 * Math.max(0, 1 - M.ringT / 4.5) : 0;
  bend.head.value.set(-M.lookY * 0.1 + M.nod * 0.05 + Math.sin(t * 1.3) * 0.012, M.lookX * 0.26,
    danceZ + (rest ? Math.sin(t * 1.6) * 0.09 : Math.sin(t * 0.55) * 0.035));
  bend.tail.value = Math.sin(t * (M.ringT >= 0 ? 11 : rest ? 3.4 : 1.5)) * (M.ringT >= 0 ? 0.5 : rest ? 0.32 : 0.2);

  // kitties
  for (const g of kitties) {
    const u = g.userData;
    if (!u.ready) continue;
    u.vy -= 20 * dt; u.y += u.vy * dt;
    if (u.y < 0) {
      if (u.vy < -2) { u.sqv -= Math.min(10, -u.vy * 0.9); if (u.vy < -5) { sfx.tick(false); sfx.mew(1.45); } }
      u.y = 0; u.vy = Math.abs(u.vy) > 1.5 ? -u.vy * 0.38 : 0;
    }
    [u.sq, u.sqv] = spring(u.sq, u.sqv, 220, 10, dt);
    u.spin *= Math.pow(0.1, dt); u.turn += u.spin * dt;
    if (Math.abs(u.spin) < 1) u.turn *= Math.pow(0.15, dt); // turn back to face the front
    g.rotation.y = u.face + u.turn;
    g.position.set(u.home.x, u.home.y + u.y, u.home.z);
    u.shadow.material.opacity = 0.4 * clamp(1 - u.y / 1.5, 0.1, 1);
    u.shadow.scale.setScalar(u.size * (1 + u.y * 0.15));
    const s = u.sq * 0.12 + Math.sin(t * 1.9 + u.ph) * 0.012; // breathing
    g.scale.set(1 - s * 0.6, 1 + s, 1 - s * 0.6).multiplyScalar(u.size);
  }

  // confetti
  let anyLive = false;
  for (let i = 0; i < CONF; i++) {
    const q = parts[i];
    if (q.life <= 0) continue;
    anyLive = true;
    q.life -= dt;
    q.v.y -= 9 * dt; q.v.multiplyScalar(Math.pow(0.55, dt));
    q.p.addScaledVector(q.v, dt);
    if (q.p.y < DESK_Y + 0.02) { q.p.y = DESK_Y + 0.02; q.v.set(0, 0, 0); q.w.multiplyScalar(0.9); q.r.x = Math.PI / 2; }
    q.r.x += q.w.x * dt; q.r.y += q.w.y * dt; q.r.z += q.w.z * dt;
    dummy.position.copy(q.p); dummy.rotation.copy(q.r);
    dummy.scale.setScalar(q.life > 0.6 ? 1 : Math.max(0, q.life / 0.6));
    dummy.updateMatrix(); confetti.setMatrixAt(i, dummy.matrix);
  }
  if (anyLive) confetti.instanceMatrix.needsUpdate = true;

  if (S.running || M.ringT >= 0 || (drag && drag.kind === 'dial')) syncUI();
  aimCamera();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ brag card */
const SITE = 'https://smash-univ.app/CAT-TIMER/';
const RANKS = [ // minutes of focus in one day
  [0, ['기지개 켜는 중', 'Just stretching']], [25, ['아기 고양이', 'Kitten']], [50, ['식빵 굽는 고양이', 'Loaf Cat']], [100, ['집중 고양이', 'Focus Cat']],
  [200, ['사냥꾼 고양이', 'Hunter Cat']], [300, ['대장 고양이', 'Boss Cat']], [480, ['전설의 고양이', 'Legendary Cat']],
];
const PERIODS = {
  today: { label: ['오늘', 'today'], days: 1, rankScale: 1 },
  week: { label: ['지난 7일 동안', 'in the last 7 days'], days: 7, rankScale: 5 },
  all: { label: ['지금까지', 'all time'], days: 0, rankScale: 30 },
};
function focusByDay() {
  const byDay = {};
  S.history.forEach((h) => { if (h.p === 'focus') { const k = dayKey(h.t); byDay[k] = (byDay[k] || 0) + h.d; } });
  return byDay;
}
function streakDays(byDay) {
  let n = 0; const d = new Date();
  if (!byDay[dayKey(d)]) d.setDate(d.getDate() - 1);
  while (byDay[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function periodStats(pk) {
  const P = PERIODS[pk], byDay = focusByDay();
  let since = 0;
  if (P.days) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (P.days - 1)); since = d.getTime(); }
  const items = S.history.filter((h) => h.p === 'focus' && h.t >= since);
  const sec = items.reduce((a, h) => a + h.d, 0);
  const days = Object.entries(byDay).filter(([k]) => !P.days || new Date(k + 'T00:00').getTime() >= since);
  const best = days.reduce((a, [, v]) => Math.max(a, v), 0);
  const mins = sec / 60 / P.rankScale;
  const rank = L(...RANKS.filter(([m]) => mins >= m).pop()[1]);
  return { sec, n: items.length, streak: streakDays(byDay), best, rank, byDay, label: L(...P.label) };
}

// Render the live 3D timer into an image, framed for the card.
function snapshot(w, h) {
  const prevW = renderer.domElement.width, prevH = renderer.domElement.height;
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.clearViewOffset();
  const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const d = Math.max(catH * 1.15 / (2 * tanH), 6.4 / (2 * tanH * camera.aspect));
  camera.position.copy(camTarget).addScaledVector(new THREE.Vector3(1.4, 2.0, 12.5).normalize(), d);
  camera.lookAt(camTarget); camera.updateProjectionMatrix();
  const ry = tilt.rotation.y, cy = contact.rotation.y; tilt.rotation.y = 0; contact.rotation.y = cy - ry; // the card always shows the front
  const show = (v) => kitties.forEach((k) => { k.visible = v; k.userData.shadow.visible = v; }); show(false); // the paw row already counts them
  renderer.render(scene, camera);
  tilt.rotation.y = ry; contact.rotation.y = cy; show(true);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(renderer.domElement, 0, 0, w, h);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  resize();
  void prevW; void prevH;
  return c;
}

function drawPaw(g, x, y, r, color) {
  g.fillStyle = color;
  [[0, 0.35, 0.56, 0.46], [-0.72, -0.14, 0.2, 0.28], [-0.27, -0.6, 0.22, 0.31], [0.27, -0.6, 0.22, 0.31], [0.72, -0.14, 0.2, 0.28]]
    .forEach(([a, b, w, v]) => { g.beginPath(); g.ellipse(x + a * r, y + b * r, w * r, v * r, 0, 0, TAU); g.fill(); });
}

// the paw in the corner of the page, drawn from the same shapes
function drawLogo(g, x, y, size, color) {
  const svg = $('.logo'), d = (q) => new Path2D(svg.querySelector(q).getAttribute('d'));
  g.save(); g.translate(x, y); g.scale(size / 64, size / 64);
  g.fillStyle = color; g.fill(d('.fur'));
  g.fillStyle = '#fff4ee'; g.fill(d('.beans path'));
  svg.querySelectorAll('ellipse').forEach((e) => {
    const n = (a) => +e.getAttribute(a), rot = parseFloat(e.getAttribute('transform').slice(7));
    g.beginPath(); g.ellipse(n('cx'), n('cy'), n('rx'), n('ry'), rot * Math.PI / 180, 0, TAU); g.fill();
  });
  g.restore();
}

function makeCard(pk) {
  const st = periodStats(pk), t = THEMES[S.theme];
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const ink = t.dark ? '#f2f4f6' : '#1b211e', muted = t.dark ? 'rgba(242,244,246,0.6)' : 'rgba(27,33,30,0.55)';
  const tile = t.dark ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.6)';
  const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, t.bg1); bg.addColorStop(1, t.bg2);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const F = (w, s) => `${w} ${s}px Inter, "Pretendard Variable", "Helvetica Neue", Arial, sans-serif`;

  // header
  drawLogo(g, 62, 56, 52, t.body);
  g.fillStyle = ink; g.font = F(700, 34); g.textBaseline = 'middle'; g.fillText(appName(), 124, 84);
  g.textAlign = 'right'; g.fillStyle = muted; g.font = F(600, 28);
  const now = new Date();
  g.fillText(pk === 'today' ? now.toLocaleDateString(L('ko-KR', 'en-US'), { weekday: 'short', month: 'short', day: 'numeric' })
    : pk === 'week' ? L('지난 7일', 'Last 7 days') : L('전체', 'All time'), W - 64, 84);
  g.textAlign = 'left';

  // the 3D timer
  const shot = snapshot(900, 640);
  g.drawImage(shot, (W - 810) / 2, 118, 810, 576);

  // headline number
  let y = 820;
  g.fillStyle = ink; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
  g.font = F(800, st.sec >= 36000 ? 132 : 150); g.fillText(human(st.sec), W / 2, y);
  g.fillStyle = muted; g.font = F(600, 34); g.fillText(L(`${st.label} 집중했어요`, `of deep focus ${st.label}`), W / 2, y + 56);

  // rank pill
  g.font = F(800, 34);
  const rw = g.measureText(st.rank.toUpperCase()).width + 64;
  g.fillStyle = t.wedge; g.beginPath(); g.roundRect((W - rw) / 2, y + 92, rw, 64, 32); g.fill();
  g.fillStyle = '#fff'; g.fillText(st.rank.toUpperCase(), W / 2, y + 136);

  // paw row
  y = 1050;
  const shown = Math.min(st.n, 12), r = 24, gap = 60;
  const x0 = W / 2 - ((shown - 1) * gap) / 2 - (st.n > 12 ? 40 : 0);
  for (let i = 0; i < shown; i++) drawPaw(g, x0 + i * gap, y, r, t.wedge);
  g.textAlign = 'left'; g.fillStyle = ink; g.font = F(800, 34);
  if (st.n > 12) g.fillText(`+${st.n - 12}`, x0 + shown * gap - 20, y + 12);
  if (!st.n) { g.textAlign = 'center'; g.fillStyle = muted; g.font = F(600, 28); g.fillText(L('아직 고양이가 없어요. 곧 올 거예요.', 'No cats yet. Watch this space.'), W / 2, y + 10); }

  // stat tiles
  y = 1110;
  const tiles = [[String(st.n), L('집중 횟수', st.n === 1 ? 'session' : 'sessions')], [String(st.streak), L('연속 일수', 'day streak')],
    pk === 'today' ? [String(Math.round(st.sec / 60)), L('분', 'minutes')] : [human(st.best), L('최고 기록', 'best day')]];
  const tw = (W - 128 - 32) / 3;
  tiles.forEach(([v, k], i) => {
    const x = 64 + i * (tw + 16);
    g.fillStyle = tile; g.beginPath(); g.roundRect(x, y, tw, 120, 24); g.fill();
    g.textAlign = 'center'; g.fillStyle = ink; g.font = F(800, 46); g.fillText(v, x + tw / 2, y + 62);
    g.fillStyle = muted; g.font = F(600, 24); g.fillText(k, x + tw / 2, y + 98);
  });

  // footer
  g.fillStyle = muted; g.font = F(600, 26); g.textAlign = 'center';
  g.fillText(L('나도 해보기  ', 'Beat me at  ') + SITE.replace('https://', '').replace(/\/$/, ''), W / 2, H - 52);
  return { canvas: c, st };
}

function bragText(pk, st) {
  if (S.lang !== 'en') return `${st.label} ${human(st.sec)} 집중하고 고양이 ${st.n}마리를 모았어요 🐾${st.streak > 1 ? ` ${st.streak}일 연속!` : ''} 등급은 ${st.rank}.`;
  const what = pk === 'today' ? 'today' : pk === 'week' ? 'in the last 7 days' : 'so far';
  const streak = st.streak > 1 ? `, ${st.streak}-day streak` : '';
  return `I focused ${human(st.sec)} ${what} and met ${st.n} ${st.n === 1 ? 'cat' : 'cats'} 🐾${streak}. Rank: ${st.rank}. Beat that:`;
}

const shareDlg = $('#share');
let card = null, cardPeriod = 'today';
function buildCard() {
  card = makeCard(cardPeriod);
  $('#cardImg').src = card.canvas.toDataURL('image/png');
  document.querySelectorAll('[data-period]').forEach((b) => b.classList.toggle('on', b.dataset.period === cardPeriod));
  const txt = bragText(cardPeriod, card.st);
  $('#btnX').href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(txt)}&url=${encodeURIComponent(SITE)}`;
}
function openShare() {
  // default to the period with something to brag about
  if (!todayFocus().length) cardPeriod = S.history.some((h) => h.p === 'focus') ? 'all' : 'today';
  buildCard(); shareDlg.showModal();
}
document.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { cardPeriod = b.dataset.period; buildCard(); }));
$('#btnBrag').addEventListener('click', openShare);
const cardBlob = () => new Promise((res) => card.canvas.toBlob(res, 'image/png'));
$('#btnShareNative').addEventListener('click', async () => {
  const txt = bragText(cardPeriod, card.st);
  try {
    const file = new File([await cardBlob()], 'visual-timer-brag.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: `${txt} ${SITE}` });
    } else if (navigator.share) {
      await navigator.share({ text: txt, url: SITE });
    } else {
      $('#btnSave').click(); toast(L('이미지를 저장했어요.', 'Image saved. Attach it anywhere.'));
    }
  } catch (e) { if (e && e.name !== 'AbortError') toast(L('공유하지 못했어요. 이미지로 저장해 보세요.', 'Sharing failed. Try saving the image.')); }
});
$('#btnSave').addEventListener('click', async () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await cardBlob());
  a.download = `visual-timer-${cardPeriod}-${dayKey(Date.now())}.png`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#btnCopy').addEventListener('click', async () => {
  const txt = `${bragText(cardPeriod, card.st)} ${SITE}`;
  try {
    if (window.ClipboardItem && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardBlob(), 'text/plain': new Blob([txt], { type: 'text/plain' }) })]);
      toast(L('카드와 글을 복사했어요', 'Card and text copied'));
    } else { await navigator.clipboard.writeText(txt); toast(L('글을 복사했어요', 'Text copied')); }
  } catch (e) {
    try { await navigator.clipboard.writeText(txt); toast(L('글을 복사했어요', 'Text copied')); } catch (e2) { toast(L('브라우저가 복사를 막았어요', 'Copy blocked by the browser')); }
  }
});

/* ------------------------------------------------------------------ picture-in-picture */
// A flat, head-on drawing of the timer's front for a small always-on-top window.
// Chrome/Edge desktop get Document PiP (real buttons); others get a video PiP of the same drawing.
const hasDocPip = 'documentPictureInPicture' in window;
const vidProbe = document.createElement('video');
const hasVidPip = !!(document.pictureInPictureEnabled || (vidProbe.webkitSupportsPresentationMode && vidProbe.webkitSupportsPresentationMode('picture-in-picture')))
  && typeof HTMLCanvasElement.prototype.captureStream === 'function';
const pipCache = { size: 0, ver: -1, face: null, ticks: null };
function scaledCopy(src, px) {
  const c = document.createElement('canvas'); c.width = c.height = px;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  // halve in steps so thin lines stay crisp
  let cur = src, s = src.width;
  while (s / 2 > px) {
    const t = document.createElement('canvas'); t.width = t.height = s / 2;
    const tg = t.getContext('2d'); tg.imageSmoothingQuality = 'high'; tg.drawImage(cur, 0, 0, s / 2, s / 2);
    cur = t; s /= 2;
  }
  g.drawImage(cur, 0, 0, px, px);
  return c;
}
function drawFront(g, W, H, time) {
  const N = Math.min(W, H), k = N / 3.8, cx = W / 2, cy = H / 2, t = THEMES[S.theme];
  const facePx = Math.round(2.76 * k);
  if (pipCache.size !== facePx || pipCache.ver !== faceVer) {
    pipCache.face = scaledCopy(faceTex.c, facePx); pipCache.ticks = scaledCopy(tickTex.c, facePx);
    pipCache.size = facePx; pipCache.ver = faceVer;
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = t.bg2; g.fillRect(0, 0, W, H);
  g.translate(cx, cy);
  if (M.ringT >= 0) g.rotate(Math.sin(time * 48) * 0.06 * Math.max(0, 1 - M.ringT / 4.5));
  const pul = 1 + M.pulse * 0.03; g.scale(pul, pul);

  // body with soft light from the top-left
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.22)'; g.shadowBlur = 0.25 * k; g.shadowOffsetY = 0.08 * k;
  g.fillStyle = t.body; g.beginPath(); g.roundRect(-1.8 * k, -1.8 * k, 3.6 * k, 3.6 * k, 1.0 * k); g.fill();
  g.restore();
  const sheen = g.createLinearGradient(-1.8 * k, -1.8 * k, 1.8 * k, 1.8 * k);
  sheen.addColorStop(0, 'rgba(255,255,255,0.28)'); sheen.addColorStop(0.5, 'rgba(255,255,255,0)'); sheen.addColorStop(1, 'rgba(0,0,0,0.12)');
  g.fillStyle = sheen; g.beginPath(); g.roundRect(-1.8 * k, -1.8 * k, 3.6 * k, 3.6 * k, 1.0 * k); g.fill();
  // bezel lip
  g.fillStyle = t.lip; g.beginPath(); g.roundRect(-1.55 * k, -1.55 * k, 3.1 * k, 3.1 * k, 0.73 * k); g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.1)'; g.lineWidth = Math.max(1, 0.015 * k); g.stroke();

  // face, wedge, ticks
  const half = facePx / 2;
  g.drawImage(pipCache.face, -half, -half, facePx, facePx);
  const frac = clamp(remainingNow() / S.scale, 0, 1);
  if (frac > 0) {
    g.fillStyle = t.wedge; g.beginPath(); g.moveTo(0, 0);
    g.arc(0, 0, 0.965 * k, -Math.PI / 2, -Math.PI / 2 + frac * TAU); g.closePath(); g.fill();
  }
  g.drawImage(pipCache.ticks, -half, -half, facePx, facePx);

  // knob: shadow, body, knurled rim turning with the wedge edge
  const r = 0.375 * k;
  g.save(); g.shadowColor = 'rgba(0,0,0,0.3)'; g.shadowBlur = 0.12 * k; g.shadowOffsetX = 0.03 * k; g.shadowOffsetY = 0.05 * k;
  g.fillStyle = t.lip; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); g.restore();
  const kg = g.createRadialGradient(-r * 0.35, -r * 0.35, r * 0.1, 0, 0, r);
  kg.addColorStop(0, 'rgba(255,255,255,0.35)'); kg.addColorStop(1, 'rgba(0,0,0,0.08)');
  g.fillStyle = kg; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
  g.save(); g.rotate(-M.knobAngle);
  g.strokeStyle = 'rgba(0,0,0,0.16)'; g.lineWidth = Math.max(0.6, 0.008 * k);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * TAU; g.beginPath();
    g.moveTo(Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86); g.lineTo(Math.cos(a) * r, Math.sin(a) * r); g.stroke();
  }
  g.restore();
  g.fillStyle = t.lip; g.beginPath(); g.arc(0, 0, r * 0.8, 0, TAU); g.fill();
  g.fillStyle = kg; g.fill();

  // status light: steady in the mini window (no pulse or blink)
  const lx = -1.02 * k, ly = -1.02 * k, lr = 0.075 * k;
  let on = 0, col = '#22ff66';
  if (M.ringT >= 0) { col = '#ff3b30'; on = 1; }
  else if (S.running) on = 0.8;
  if (on > 0.05) {
    const lg = g.createRadialGradient(lx, ly, 0, lx, ly, lr * 4);
    lg.addColorStop(0, col); lg.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = on * 0.7; g.fillStyle = lg; g.beginPath(); g.arc(lx, ly, lr * 4, 0, TAU); g.fill(); g.globalAlpha = 1;
  }
  g.fillStyle = on > 0.05 ? col : '#2b2b2b'; g.beginPath(); g.arc(lx, ly, lr, 0, TAU); g.fill();
}

const pip = { win: null, video: null, canvas: null, timer: 0, raf: 0 };
const btnPip = $('#btnPip');
// the mini window still draws the old square timer, so it stays hidden until it gets its cat

async function openPip() {
  if (pip.win) { pip.win.close(); return; }
  if (pip.video && document.pictureInPictureElement === pip.video) { document.exitPictureInPicture(); return; }
  ac();
  if (hasDocPip) {
    try { await openDocPip(); return; } catch (e) { if (!hasVidPip) { toast(L('작은 창을 열지 못했어요', 'Picture-in-picture was blocked')); return; } }
  }
  if (hasVidPip) openVideoPip();
  else toast(L('이 브라우저는 작은 창을 지원하지 않아요', 'This browser has no picture-in-picture'));
}

async function openDocPip() {
  const w = await window.documentPictureInPicture.requestWindow({ width: 280, height: 280 });
  pip.win = w;
  const d = w.document;
  d.title = appName();
  const st = d.createElement('style');
  st.textContent = `
    html,body{margin:0;height:100%;overflow:hidden;background:${THEMES[S.theme].bg2};font-family:Inter,system-ui,sans-serif}
    canvas{display:block;width:100vw;height:100vh;touch-action:none;user-select:none}
    canvas.dragging{cursor:grabbing!important}
    .bar{position:fixed;left:50%;bottom:8px;transform:translateX(-50%);display:flex;gap:6px;align-items:center;
      padding:5px 6px;border-radius:999px;background:rgba(20,22,24,.72);color:#fff;opacity:0;transition:opacity .2s;
      backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);white-space:nowrap}
    body:hover .bar,.bar:focus-within{opacity:1}
    .bar span{font:700 13px/1 Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;padding:0 6px}
    .bar button{border:0;background:rgba(255,255,255,.14);color:#fff;border-radius:999px;height:26px;min-width:26px;padding:0 9px;
      font:600 12px Inter,system-ui,sans-serif;cursor:pointer}
    .bar button:hover{background:rgba(255,255,255,.26)}`;
  d.head.appendChild(st);
  d.body.innerHTML = `<canvas></canvas><div class="bar"><span id="t"></span><button id="go">Start</button><button id="rs" title="Reset">↺</button><button id="pl" title="Add one minute">+1</button></div>`;
  const cv = d.querySelector('canvas'), g = cv.getContext('2d');
  d.getElementById('go').addEventListener('click', () => toggle());
  d.getElementById('rs').addEventListener('click', () => reset());
  d.getElementById('pl').addEventListener('click', () => addTime(60));
  // face coordinates in timer units, y up (same as the 3D dial)
  const facePt = (e) => {
    const r = cv.getBoundingClientRect(), k = Math.min(r.width, r.height) / 3.8;
    return { x: (e.clientX - r.left - r.width / 2) / k, y: -(e.clientY - r.top - r.height / 2) / k };
  };
  let pd = null;
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    ac(); try { cv.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    const p = facePt(e), r = Math.hypot(p.x, p.y);
    pd = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, lastVal: -1,
      kind: r < 0.45 ? 'knob' : r < 1.3 ? 'dial' : 'none' };
    if (pd.kind === 'dial' && M.ringT < 0) startDial(e, p, pd);
    else if (pd.kind === 'knob') { M.pressV -= 4; sfx.thunk(); }
    cv.classList.add('dragging');
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pd || e.pointerId !== pd.id) {
      const r = Math.hypot(facePt(e).x, facePt(e).y);
      cv.style.cursor = r < 0.45 ? 'pointer' : r < 1.3 ? 'grab' : 'default';
      return;
    }
    if (!pd.moved && Math.hypot(e.clientX - pd.x0, e.clientY - pd.y0) > 4) {
      pd.moved = true;
      if (pd.kind === 'knob' && M.ringT < 0) { pd.kind = 'dial'; startDial(e, facePt(e), pd); } // turning the knob turns the dial
    }
    if (pd.kind === 'dial' && pd.acc !== undefined) moveDial(e, facePt(e), pd);
  });
  const pipUp = (e) => {
    if (!pd || e.pointerId !== pd.id) return;
    const d = pd; pd = null; cv.classList.remove('dragging');
    if (M.ringT >= 0 && !d.moved) { stopRinging(); syncUI(); return; }
    if (d.kind === 'dial' && d.acc !== undefined) endDial(d);
    else if (d.kind === 'knob' && !d.moved) toggle();
  };
  cv.addEventListener('pointerup', pipUp);
  cv.addEventListener('pointercancel', pipUp);
  cv.addEventListener('wheel', wheelDial, { passive: false });
  w.addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); toggle(); } });
  const t0 = performance.now();
  const loop = () => {
    if (!pip.win) return;
    const dpr = w.devicePixelRatio || 1, W = Math.round(w.innerWidth * dpr), H = Math.round(w.innerHeight * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    drawFront(g, W, H, (performance.now() - t0) / 1000);
    d.body.style.background = THEMES[S.theme].bg2;
    d.getElementById('t').textContent = fmt(remainingNow(), S.total >= 3600);
    d.getElementById('go').textContent = M.ringT >= 0 ? L('그만', 'Stop') : S.running ? L('멈춤', 'Pause') : L('시작', 'Start');
    pip.raf = w.requestAnimationFrame(loop);
  };
  loop();
  w.addEventListener('pagehide', () => { pip.win = null; btnPip.classList.remove('on'); });
  btnPip.classList.add('on');
}

function openVideoPip() {
  if (!pip.video) {
    pip.canvas = document.createElement('canvas'); pip.canvas.width = pip.canvas.height = 480;
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.srcObject = pip.canvas.captureStream(30);
    v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;bottom:0;left:0';
    document.body.appendChild(v);
    v.addEventListener('leavepictureinpicture', () => { clearInterval(pip.timer); btnPip.classList.remove('on'); });
    pip.video = v;
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: appName(), artist: 'Hong-Iron' });
        // the PiP play/pause button runs the timer; the video itself keeps playing
        navigator.mediaSession.setActionHandler('play', () => { if (!S.running) start(); v.play(); });
        navigator.mediaSession.setActionHandler('pause', () => { if (S.running) pause(); else stopRinging(); v.play(); });
      } catch (e) { /* ignore */ }
    }
  }
  const g = pip.canvas.getContext('2d'), t0 = performance.now();
  const draw = () => drawFront(g, 480, 480, (performance.now() - t0) / 1000);
  draw();
  clearInterval(pip.timer);
  pip.timer = setInterval(draw, 1000 / 20); // timers keep running in a hidden tab (about once a second)
  const v = pip.video;
  v.play().then(() => {
    if (v.requestPictureInPicture) return v.requestPictureInPicture();
    v.webkitSetPresentationMode('picture-in-picture');
    return null;
  }).then(() => btnPip.classList.add('on'))
    .catch(() => toast(L('작은 창을 열지 못했어요', 'Picture-in-picture was blocked')));
}
btnPip.addEventListener('click', openPip);
window.__vt_pip = { drawFront, hasDocPip, hasVidPip };

/* ------------------------------------------------------------------ boot */
drawFace(S.scale); drawTicks();
if (document.fonts) document.fonts.ready.then(() => drawFace(S.scale));
const KO = new Map(); // 한국어 원문은 HTML에, 영어는 data-en 에 있다
function applyLang() {
  const en = S.lang === 'en';
  document.documentElement.lang = S.lang;
  document.querySelectorAll('[data-en]').forEach((el) => { if (!KO.has(el)) KO.set(el, el.innerHTML); el.innerHTML = en ? el.dataset.en : KO.get(el); });
  ['title', 'aria-label', 'alt'].forEach((a) => document.querySelectorAll(`[data-en-${a}]`).forEach((el) => {
    if (!el.hasAttribute(`data-ko-${a}`)) el.setAttribute(`data-ko-${a}`, el.getAttribute(a));
    el.setAttribute(a, el.getAttribute(`data-${en ? 'en' : 'ko'}-${a}`));
  }));
  const b = $('#btnLang'); b.textContent = en ? '한' : 'EN'; b.title = en ? '한국어로 바꾸기' : 'Switch to English'; b.setAttribute('aria-label', b.title);
  [...sel.options].forEach((o) => { o.textContent = scaleOption(+o.value); });
  document.querySelectorAll('.swatch').forEach((w, i) => { w.title = L(THEMES[i].ko, THEMES[i].name); w.setAttribute('aria-label', L(`${THEMES[i].ko} 고양이`, `${THEMES[i].name} cat`)); });
  drawFace(S.scale); syncUI(); renderRecord();
}
$('#btnLang').addEventListener('click', () => { S.lang = S.lang === 'en' ? 'ko' : 'en'; save(true); applyLang(); });
applyLang();
setTheme(S.theme, false);
syncSound(); syncInputs(); syncScaleSelect(); syncKitties();
// a timer that ran out while the page was closed still counts
if (S.running && Date.now() >= S.endAt) {
  S.running = false; S.remaining = 0;
  S.history.push({ t: S.endAt, p: S.phase, d: S.total });
  if (S.phase === 'focus') S.focusInCycle = (S.focusInCycle || 0) + 1;
  save(true); syncKitties();
  setTimeout(() => toast(L(`자리를 비운 사이 ${phaseName(S.phase)} 시간이 끝났어요`, `${phaseName(S.phase)} finished while you were away`)), 600);
}
syncUI(); resize();
if (OG) {
  document.body.classList.add('og');
  S.total = 1500; S.remaining = 1100; S.phase = 'focus'; S.zoom = M.zoom = 0.86;
  for (let i = 0; i < 4; i++) addKitty(false);
  syncUI(); resize();
} else if (!S.seenHint) {
  const hint = $('#hint'); hint.hidden = false;
  setTimeout(() => hint.classList.add('fade'), 9000);
}
window.addEventListener('beforeunload', () => {
  if (S.running) S.remaining = remainingNow();
  save(true);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
requestAnimationFrame(frame);
window.__ct = { M, kitties, addKitty, setTheme, bend, S, start, pause, reset, setDuration, finish: () => { S.endAt = Date.now(); S.running = true; }, camera, root };
