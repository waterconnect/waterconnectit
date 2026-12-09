/* The 3D sensors: the client's models (assets/models/*.glb: Poseidon, Echo, Hygea; same housing, the LED's colour
   differs) in the hero, the module cards and the roadmap.
   - One WebGL renderer, off the page, draws every view and copies the picture into the view's own 2D canvas
     (canvas.dev3d), so the page holds a single WebGL context however many sensors it shows, and each canvas keeps its
     place in the layout (the hero's valley still lies over its sensor).
   - Drawing is on demand: a view is drawn when it is resized, turned or easing back, and only while on screen.
     Nothing runs while the page is still, and the page's scroll is never touched (the wheel still scrolls).
   - A drag turns the sensor (on touch only sideways, the canvas is touch-action: pan-y); the arrow keys turn a
     focused one. Let go, it keeps a little of its spin, then eases back to its pose. Each sensor turns in once,
     the first time it shows (not under reduced motion).
   - The roadmap's picture is also copied into the rider (window.wcRider), the canvas that flies in from #fonte.
   - A model loads as its view nears the screen; the same file is fetched once for the hero and the roadmap.
   - The models are the only pictures of the device. They need the page served over http (python3 -m http.server,
     GitHub Pages): from file:// the browser blocks the module and the .glb files. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const html = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvases = [].slice.call(document.querySelectorAll('canvas.dev3d'));

// each pose: yaw (turn about the upright), pitch (tip towards you), roll (tilt on the screen's plane), fill (how much
// of the canvas the model's bounding sphere takes)
const POSES = {
  hero: { yaw: -0.55, pitch: 0.14, roll: 0, fill: 1.2 },   // upright, three-quarter on its face, in front of the hero's valley
  card: { yaw: -0.42, pitch: 0.14, roll: 0, fill: 1.45 },
  stage: { yaw: 0.5, pitch: 0.12, roll: 0, fill: 1.12 },
};

function off(e) { console.warn('Water Connect 3D:', e); }

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
} catch (e) { off(e); }

if (renderer && canvases.length) start();

function start() {
  const gl = renderer.domElement;
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setScissorTest(true);
  gl.addEventListener('webglcontextlost', off);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  // a soft key from the top left, and a cyan rim from behind that lifts the dark housing off the navy ground
  const key = new THREE.DirectionalLight(0xffffff, 1.1); key.position.set(-1, 2, 2.2); scene.add(key);
  const rim = new THREE.DirectionalLight(0x24aacc, 2.2); rim.position.set(2.2, 1.2, -1.5); scene.add(rim);

  const loader = new GLTFLoader(), files = {};
  function model(name) {
    if (!files[name]) files[name] = loader.loadAsync('assets/models/' + name + '.glb').then(function (g) {
      const box = new THREE.Box3().setFromObject(g.scene);
      let led = null;
      g.scene.traverse(function (o) { if (o.material && /^LED/.test(o.material.name || '')) led = o.material; });
      return { root: g.scene, led, centre: box.getCenter(new THREE.Vector3()), r: box.getBoundingSphere(new THREE.Sphere()).radius };
    });
    return files[name];
  }

  const views = canvases.map(function (el) {
    const pose = POSES[el.dataset.pose] || POSES.card;
    return { el, pose, name: el.dataset.model || 'poseidon', mirrors: [], w: 0, h: 0, dy: 0, dp: 0, vy: 0, sy: 0, sp: 0,
      since: Infinity, near: false, seen: false, shown: false, dirty: true, drawn: false, grab: null, obj: null };
  });

  // the rider: the roadmap view's picture is copied into it as well
  const stage = views.find(function (v) { return v.el.dataset.pose === 'stage'; });
  function addRider() {
    const r = window.wcRider;
    if (!stage || !r || r.tagName !== 'CANVAS' || stage.mirrors.indexOf(r) >= 0) return;
    stage.mirrors.push(r); size(stage); stage.dirty = true; kick();
  }
  addEventListener('wc-rider', addRider);

  // the scroll's own turn (the roadmap: index.html sets el.wcTurn = [yaw, pitch] from the pin and calls this). It adds
  // to the pose, under the drag's turn
  window.wcTurn = function (el) {
    const v = views.find(function (x) { return x.el === el; }), t = el.wcTurn;
    if (!v || !t || (t[0] === v.sy && t[1] === v.sp)) return;
    v.sy = t[0]; v.sp = t[1]; v.dirty = true; kick();
  };


  // points on the housing (the model's own coordinates, metres): the page pins its callouts to them (the roadmap)
  const ANCHOR = { led: [0, 0.006, 0.064], antenna: [-0.05, 0.11, 0], bracket: [0.116, -0.045, -0.042], base: [0, -0.1, 0.005] };
  const tmp = new THREE.Vector3();
  // where a point of the sensor is on its canvas (CSS px from the canvas's top left), and whether it faces the viewer
  window.wcProject = function (el, name) {
    const v = views.find(function (x) { return x.el === el; }), a = ANCHOR[name];
    if (!v || !v.obj || !v.cam || !a) return null;
    v.obj.roll.updateMatrixWorld(true);
    tmp.set(a[0], a[1], a[2]); v.obj.inner.localToWorld(tmp);
    const front = tmp.z > -0.045;   // the antenna sits on the housing's middle plane: a little slack keeps it from blinking out
    tmp.project(v.cam);
    return { x: (tmp.x + 1) / 2 * el.offsetWidth, y: (1 - tmp.y) / 2 * el.offsetHeight, front };
  };
  // redraw a view after the page changed something it reads (el.wcLed)
  window.wcRedraw = function (el) { const v = views.find(function (x) { return x.el === el; }); if (v) { v.dirty = true; kick(); } };

  // sizes: each canvas draws at its CSS size times the screen's density (at most 2)
  function size(v) {
    // layout size, not the box on screen: the hero's entrance scales its container
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(v.el.offsetWidth * dpr), h = Math.round(v.el.offsetHeight * dpr);
    if (!w || !h) return;
    if (w !== v.w || h !== v.h) { v.w = w; v.h = h; v.dirty = true; }
    [v.el].concat(v.mirrors).forEach(function (c) { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; v.dirty = true; } });
  }
  const ro = new ResizeObserver(function (list) {
    list.forEach(function (e) { const v = views.find(function (x) { return x.el === e.target; }); if (v) size(v); });
    kick();
  });

  // loading starts a screen and a half ahead; drawing and easing only run while the view is on screen
  const ioNear = new IntersectionObserver(function (list) {
    list.forEach(function (e) {
      const v = views.find(function (x) { return x.el === e.target; });
      if (e.isIntersecting && !v.near) { v.near = true; load(v); }
    });
  }, { rootMargin: '150% 0px' });
  const ioSeen = new IntersectionObserver(function (list) {
    list.forEach(function (e) {
      const v = views.find(function (x) { return x.el === e.target; });
      v.seen = e.isIntersecting;
      if (v.seen) kick();
    });
  });
  views.forEach(function (v) { ro.observe(v.el); ioNear.observe(v.el); ioSeen.observe(v.el); bind(v); });

  function load(v) {
    model(v.name).then(function (m) {
      const inner = m.root.clone(true);
      inner.position.copy(m.centre).multiplyScalar(-1);
      const yaw = new THREE.Group(), pitch = new THREE.Group(), roll = new THREE.Group();
      yaw.add(inner); pitch.add(yaw); roll.add(pitch);
      roll.visible = false; scene.add(roll);
      v.obj = { yaw, pitch, roll, inner };
      v.led = m.led;
      v.cam = new THREE.PerspectiveCamera(26, 1, 0.01, 10);
      v.r = m.r;
      if (!reduce && !v.el.wcTurn) { v.dy = 1.1; v.since = 1.2; }   // the turn-in, played once it shows (the roadmap's turns with the scroll instead)
      size(v); v.dirty = true; kick();
    }).catch(off);
  }

  // the camera stands back far enough for the bounding sphere to fill `fill` of the narrower side
  function draw(v) {
    const w = v.w, h = v.h;
    if (!w || !h || !v.obj) return;
    if (gl.width < w || gl.height < h) renderer.setSize(Math.max(gl.width, w), Math.max(gl.height, h), false);
    const cam = v.cam, half = THREE.MathUtils.degToRad(cam.fov / 2);
    cam.aspect = w / h;
    const fit = Math.min(half, Math.atan(Math.tan(half) * cam.aspect));
    cam.position.set(0, 0, v.r / Math.sin(fit) / v.pose.fill);
    cam.near = cam.position.z / 10; cam.far = cam.position.z * 10;
    cam.updateProjectionMatrix();
    v.obj.yaw.rotation.y = v.pose.yaw + v.sy + v.dy;
    v.obj.pitch.rotation.x = v.pose.pitch + v.sp + v.dp;
    v.obj.roll.rotation.z = v.pose.roll;
    views.forEach(function (x) { if (x.obj) x.obj.roll.visible = x === v; });
    // the LED's glow: the page can brighten one view's LED for a moment (el.wcLed, 1 = as modelled); the material is
    // shared by every copy of the model, so it is set for each view as it is drawn
    if (v.led) v.led.emissiveIntensity = v.el.wcLed || 1;
    renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h);
    renderer.render(scene, cam);
    const top = gl.height - h;   // WebGL draws from the bottom-left corner
    [v.el].concat(v.mirrors).forEach(function (c) {
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(gl, 0, top, w, h, 0, 0, c.width, c.height);
    });
    v.dirty = false;
    if (!v.drawn) { v.drawn = true; v.el.classList.add('is-ready'); }
    v.el.dispatchEvent(new Event('wc-drawn'));
  }

  // one frame loop that only runs while something moves
  let raf = 0, last = 0;
  function kick() { if (!raf) raf = requestAnimationFrame(tick); }
  function live(v) {
    // the hero's sensor waits behind the entrance; the roadmap's counts as shown while the rider carries its picture
    if (v.el.dataset.pose === 'hero' && html.classList.contains('intro-on')) return false;
    return v.seen || (v.mirrors.length && html.classList.contains('has-rider'));
  }
  function tick(t) {
    raf = 0;
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 1 / 60;
    let again = false;
    views.forEach(function (v) {
      if (!v.obj) return;
      const on = live(v);
      if (on && !v.grab) again = settle(v, dt) || again;
      if (v.dirty && (on || !v.drawn)) draw(v);
    });
    last = again ? t : 0;
    if (again) kick();
  }
  // after a release: the spin carries on and fades; after a moment the sensor eases back to its pose
  function settle(v, dt) {
    let moving = false;
    if (Math.abs(v.vy) > 0.02) {
      v.dy += v.vy * dt; v.vy *= Math.exp(-dt * 3.5); v.dirty = moving = true;
    } else v.vy = 0;
    v.since += dt;
    if (v.since > 1.2 && !v.vy && (Math.abs(v.dy) > 0.0005 || Math.abs(v.dp) > 0.0005)) {
      // wrap the turn first, so a sensor spun round three times comes back the short way
      v.dy = Math.atan2(Math.sin(v.dy), Math.cos(v.dy));
      const k = 1 - Math.exp(-dt * 2.6);
      v.dy -= v.dy * k; v.dp -= v.dp * k;
      if (Math.abs(v.dy) < 0.0005) v.dy = 0;
      if (Math.abs(v.dp) < 0.0005) v.dp = 0;
      v.dirty = moving = true;
    }
    // still waiting to ease back: keep the loop going (it draws nothing until then)
    return moving || (v.since <= 1.2 && (v.dy !== 0 || v.dp !== 0));
  }

  function bind(v) {
    const el = v.el;
    el.addEventListener('pointerdown', function (e) {
      if (e.button > 0) return;
      v.grab = { x: e.clientX, y: e.clientY, t: e.timeStamp, touch: e.pointerType === 'touch' };
      v.vy = 0;
      el.setPointerCapture(e.pointerId);
      el.classList.add('is-grabbing');
    });
    el.addEventListener('pointermove', function (e) {
      const g = v.grab; if (!g) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y, dt = Math.max(1, e.timeStamp - g.t) / 1000;
      const turn = dx * 0.011;
      v.dy += turn;
      if (!g.touch) v.dp = Math.max(-0.7, Math.min(0.7, v.dp + dy * 0.008));
      v.vy = v.vy * 0.5 + (turn / dt) * 0.5;
      g.x = e.clientX; g.y = e.clientY; g.t = e.timeStamp;
      v.dirty = true; kick();
    });
    function up(e) {
      if (!v.grab) return;
      if (e.timeStamp - v.grab.t > 80) v.vy = 0;   // held still before letting go: no spin
      v.vy = Math.max(-12, Math.min(12, v.vy));
      v.grab = null; v.since = 0;
      el.classList.remove('is-grabbing');
      kick();
    }
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    el.addEventListener('keydown', function (e) {
      const step = { ArrowLeft: [-0.35, 0], ArrowRight: [0.35, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[e.key];
      if (!step) return;
      e.preventDefault();
      v.dy += step[0]; v.dp = Math.max(-0.7, Math.min(0.7, v.dp + step[1]));
      v.vy = 0; v.since = 0; v.dirty = true; kick();
    });
  }

  // the hero waits for the entrance to hand over; the rider for its flight
  new MutationObserver(function () { kick(); }).observe(html, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', function () { views.forEach(size); kick(); });
  // a rider or a scroll turn set before this module ran (the frame loop's state above is ready by now)
  addRider();
  views.forEach(function (v) { if (v.el.wcTurn) window.wcTurn(v.el); });
}
