// Fondo 3D: un cristal facetado que gira despacio, rodeado de un anillo de partículas.
// Reacciona al estado de la app: analizar (acelera), limpiar (absorbe partículas), listo (tono verde).
import * as THREE from '../../node_modules/three/build/three.module.js';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x070a14, 1);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x070a14, 0.06);
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
camera.position.set(0, 0, 9);

const group = new THREE.Group();
scene.add(group);

const COLORS = { idle: new THREE.Color(0x6ee7ff), scan: new THREE.Color(0xa78bfa), clean: new THREE.Color(0xff3b4e), done: new THREE.Color(0x5eead4), cleaned: new THREE.Color(0x22e06b) };

// Cristal
const crystalGeo = new THREE.IcosahedronGeometry(1.55, 1);
const crystalMat = new THREE.MeshPhysicalMaterial({
  color: 0x1b2340, metalness: 0.35, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.12,
  flatShading: true, emissive: 0x0d1430, transparent: true, opacity: 0.8,
});
const crystal = new THREE.Mesh(crystalGeo, crystalMat);
group.add(crystal);

const wire = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.95, 1)),
  new THREE.LineBasicMaterial({ color: COLORS.idle, transparent: true, opacity: 0.35 })
);
group.add(wire);

const core = new THREE.Mesh(new THREE.SphereGeometry(0.55, 32, 32),
  new THREE.MeshBasicMaterial({ color: COLORS.idle, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }));
group.add(core);

// Anillo de partículas
const N = 1600;
const base = new Float32Array(N * 3);
const pos = new Float32Array(N * 3);
for (let i = 0; i < N; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = 2.8 + Math.pow(Math.random(), 1.6) * 2.2;
  base[i * 3] = Math.cos(a) * r;
  base[i * 3 + 1] = (Math.random() - 0.5) * 0.5 * (r - 2.2);
  base[i * 3 + 2] = Math.sin(a) * r;
}
pos.set(base);
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
const pMat = new THREE.PointsMaterial({ color: COLORS.idle, size: 0.035, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
const ring = new THREE.Points(pGeo, pMat);
ring.rotation.x = 0.42;
group.add(ring);

// Estrellas lejanas
const sGeo = new THREE.BufferGeometry();
const stars = new Float32Array(500 * 3);
for (let i = 0; i < stars.length; i++) stars[i] = (Math.random() - 0.5) * 40;
sGeo.setAttribute('position', new THREE.BufferAttribute(stars, 3));
scene.add(new THREE.Points(sGeo, new THREE.PointsMaterial({ color: 0x8d97b8, size: 0.03, transparent: true, opacity: 0.5 })));

// Luces
scene.add(new THREE.AmbientLight(0x404a70, 1.2));
const l1 = new THREE.PointLight(0x6ee7ff, 60, 30); scene.add(l1);
const l2 = new THREE.PointLight(0xa78bfa, 60, 30); scene.add(l2);

// Estado animado
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let mode = 'idle';
const target = { speed: 1, radius: 1, glow: 0.08, color: COLORS.idle.clone() };
const cur = { speed: 1, radius: 1, glow: 0.08, color: COLORS.idle.clone() };
const LIGHT = { l1: new THREE.Color(0x6ee7ff), l2: new THREE.Color(0xa78bfa) };
window.addEventListener('scene', (e) => {
  mode = e.detail;
  target.speed = { idle: 1, scan: 4, clean: 7, done: 1.4, cleaned: 1.4 }[mode] ?? 1;
  target.radius = mode === 'clean' ? 0.35 : 1;
  target.glow = mode === 'clean' || mode === 'cleaned' ? 0.45 : 0.08; // limpiando: el cristal entero en rojo; al terminar, en verde
  target.color = (COLORS[mode] || COLORS.idle).clone();
});

const mouse = { x: 0, y: 0 };
window.addEventListener('pointermove', (e) => {
  mouse.x = e.clientX / window.innerWidth - 0.5;
  mouse.y = e.clientY / window.innerHeight - 0.5;
});

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  group.position.x = w > 1100 ? 2.3 : 1.6;
}
window.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
let t = 0;
function frame() {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  const dt = Math.min(clock.getDelta(), 0.05) * (reduced ? 0.3 : 1);
  cur.speed += (target.speed - cur.speed) * 0.04;
  cur.radius += (target.radius - cur.radius) * (mode === 'clean' ? 0.03 : 0.02);
  cur.color.lerp(target.color, 0.04);
  cur.glow += (target.glow - cur.glow) * 0.04;
  t += dt * cur.speed;

  crystal.rotation.set(t * 0.25, t * 0.35, 0);
  wire.rotation.set(-t * 0.18, t * 0.22, t * 0.05);
  ring.rotation.y = t * 0.12;
  const pulse = 1 + Math.sin(t * 2) * 0.06;
  core.scale.setScalar(pulse * (mode === 'scan' ? 1.25 : 1));

  for (let i = 0; i < N; i++) {
    const k = i * 3;
    const wob = Math.sin(t * 1.5 + i) * 0.03;
    pos[k] = base[k] * cur.radius + wob;
    pos[k + 1] = base[k + 1] * cur.radius;
    pos[k + 2] = base[k + 2] * cur.radius + wob;
  }
  pGeo.attributes.position.needsUpdate = true;

  pMat.color.copy(cur.color);
  wire.material.color.copy(cur.color);
  core.material.color.copy(cur.color);
  crystalMat.emissive.copy(cur.color).multiplyScalar(cur.glow);
  const tint = (cur.glow - 0.08) / 0.37;
  l1.color.copy(LIGHT.l1).lerp(cur.color, tint);
  l2.color.copy(LIGHT.l2).lerp(cur.color, tint);

  l1.position.set(Math.cos(t * 0.6) * 5, 2, Math.sin(t * 0.6) * 5);
  l2.position.set(Math.cos(t * 0.6 + Math.PI) * 5, -2, Math.sin(t * 0.6 + Math.PI) * 5);

  camera.position.x += (mouse.x * 1.2 - camera.position.x) * 0.03;
  camera.position.y += (-mouse.y * 0.8 - camera.position.y) * 0.03;
  camera.lookAt(group.position.x * 0.35, 0, 0);
  renderer.render(scene, camera);
}
frame();
