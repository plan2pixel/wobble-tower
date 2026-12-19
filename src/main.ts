import { World, Vec2, Box, Polygon, Edge, type Body } from "planck";
import { sfx, setMuted, isMuted, unlockAudio } from "./sound";
import { store } from "./store";

// ---------------------------------------------------------------------------
// Settings (world units are metres, y points up)
// ---------------------------------------------------------------------------

type Mode = "classic" | "calm";
type State = "menu" | "countdown" | "playing" | "settling" | "paused" | "over";

interface Piece { name: string; parts: { hw: number; hh: number; x: number; y: number }[] | null; poly?: [number, number][] }
interface Block { body: Body; color: string; dropped: number; landed: boolean; lost: boolean }

const PIECES: Piece[] = [
  { name: "brick", parts: [{ hw: 0.8, hh: 0.4, x: 0, y: 0 }] },
  { name: "cube", parts: [{ hw: 0.5, hh: 0.5, x: 0, y: 0 }] },
  { name: "plank", parts: [{ hw: 1.3, hh: 0.22, x: 0, y: 0 }] },
  { name: "pillar", parts: [{ hw: 0.3, hh: 0.8, x: 0, y: 0 }] },
  { name: "L", parts: [{ hw: 0.75, hh: 0.25, x: 0, y: -0.25 }, { hw: 0.25, hh: 0.5, x: -0.5, y: 0.5 }] },
  { name: "T", parts: [{ hw: 0.9, hh: 0.22, x: 0, y: 0.3 }, { hw: 0.25, hh: 0.45, x: 0, y: -0.37 }] },
  { name: "wedge", parts: null, poly: [[-0.8, -0.4], [0.8, -0.4], [0, 0.45]] },
];
const COLORS = ["#ff9f1c", "#4cc9f0", "#ff5f6d", "#7ae582", "#b388ff", "#ffd23f", "#f4f1ea"];
const BASE_HW = 2.6; // half-width of the platform
const VIEW_H = 14; // metres shown top to bottom
const MIN_VIEW_W = 8.5;
const LIVES = 3;
const CALM_BLOCKS = 25;
const STEP = 1 / 60;

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("game");
const ctx = canvas.getContext("2d")!;
const ui = {
  hud: $("hud"), height: $("hud-height"), blocks: $("hud-blocks"), best: $("hud-best"), lives: $("hud-lives"),
  mute: $("btn-mute"), toast: $("toast"), countdown: $("countdown"),
  start: $("screen-start"), pauseScreen: $("screen-pause"), over: $("screen-over"),
  startBest: $("start-best"), pauseStats: $("pause-stats"),
  overTitle: $("over-title"), overStars: $("over-stars"), overScore: $("over-score"), overNewBest: $("over-newbest"), overStats: $("over-stats"),
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let world = new World({ gravity: Vec2(0, -10) });
let mode: Mode = (store.get("mode") as Mode) || "classic";
let state: State = "menu";
let pausedFrom: State = "playing";

let blocks: Block[] = [];
let hanging: { piece: Piece; color: string; angle: number } | null = null;
let hangDelay = 0;
let craneT = 0, craneX = 0, craneVX = 0;
let towerH = 0, bestThisGame = 0, lost = 0, placed = 0, playTime = 0, nextMilestone = 5;
let camY = 0;
let countdownT = 0, countdownN = 0, settleT = 0, toastTimer = 0, accumulator = 0;
let last = performance.now();
let dpr = 1, ppm = 40, viewW = 10, viewH = VIEW_H;

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

function layout() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ppm = Math.min(h / VIEW_H, w / MIN_VIEW_W);
  viewW = w / ppm;
  viewH = h / ppm;
}

const toScreen = (x: number, y: number) => ({ x: window.innerWidth / 2 + x * ppm, y: window.innerHeight - (y - camY + 1.2) * ppm });

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

function resetWorld() {
  world = new World({ gravity: Vec2(0, -10) });
  const ground = world.createBody({ type: "static", position: Vec2(0, 0) });
  ground.createFixture(new Box(BASE_HW, 0.5, Vec2(0, -0.5)), { friction: 0.9 });
  // A floor far below catches lost blocks so they don't fall forever
  const floor = world.createBody({ type: "static", position: Vec2(0, -30) });
  floor.createFixture(new Edge(Vec2(-200, 0), Vec2(200, 0)));
  blocks = [];
  world.on("begin-contact", (c) => {
    for (const f of [c.getFixtureA(), c.getFixtureB()]) {
      const b = blocks.find((k) => k.body === f.getBody());
      if (b && !b.landed) {
        b.landed = true;
        sfx.land(Math.abs(b.body.getLinearVelocity().y));
      }
    }
  });
}

function newHanging() {
  const piece = PIECES[(Math.random() * PIECES.length) | 0];
  hanging = { piece, color: COLORS[(Math.random() * COLORS.length) | 0], angle: 0 };
}

function craneY() { return camY + viewH - 1.2 - 2.6; } // rail sits below the HUD

function swing() {
  const amp = Math.min(viewW / 2 - 1.4, 4.2);
  const speed = mode === "calm" ? 0.9 : Math.min(2.1, 1.05 + placed * 0.035);
  return { amp, speed };
}

function drop() {
  if (state !== "playing" || !hanging) return;
  const y = craneY() - 1.3;
  const body = world.createBody({ type: "dynamic", position: Vec2(craneX, y), angle: hanging.angle, bullet: false });
  const opts = { density: 1, friction: 0.85, restitution: 0.02 };
  if (hanging.piece.parts) for (const p of hanging.piece.parts) body.createFixture(new Box(p.hw, p.hh, Vec2(p.x, p.y)), opts);
  else body.createFixture(new Polygon(hanging.piece.poly!.map(([x, yy]) => Vec2(x, yy))), opts);
  body.setLinearVelocity(Vec2(craneVX * 0.08, -1));
  body.setAngularDamping(0.4);
  blocks.push({ body, color: hanging.color, dropped: playTime, landed: false, lost: false });
  placed++;
  hanging = null;
  hangDelay = 0.75;
  sfx.drop();
  renderHud();
  if (mode === "calm" && placed >= CALM_BLOCKS) { state = "settling"; settleT = 2.5; }
}

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------

const show = (el: HTMLElement, on: boolean) => { el.hidden = !on; };

function goMenu() {
  state = "menu";
  resetWorld();
  hanging = null;
  camY = 0; towerH = 0; placed = 0;
  newHanging();
  show(ui.start, true); show(ui.pauseScreen, false); show(ui.over, false); show(ui.hud, false); show(ui.countdown, false);
  renderStart();
}

function startGame() {
  unlockAudio();
  resetWorld();
  camY = 0; towerH = 0; bestThisGame = 0; lost = 0; placed = 0; playTime = 0; craneT = 0; nextMilestone = 5;
  newHanging();
  show(ui.start, false); show(ui.over, false); show(ui.pauseScreen, false); show(ui.hud, true);
  renderHud();
  beginCountdown();
}

function beginCountdown() {
  state = "countdown";
  countdownN = 3;
  countdownT = 0.7;
  show(ui.countdown, true);
  ui.countdown.innerHTML = `<span>3</span>`;
  sfx.tick();
}

function pause() {
  if (state !== "playing" && state !== "countdown" && state !== "settling") return;
  pausedFrom = state === "countdown" ? "playing" : state;
  state = "paused";
  show(ui.countdown, false);
  ui.pauseStats.textContent = `Height ${bestThisGame.toFixed(1)} m · ${placed} blocks${mode === "classic" ? ` · ${LIVES - lost} left to lose` : ""}`;
  show(ui.pauseScreen, true);
  $<HTMLButtonElement>("btn-resume").focus({ preventScroll: true });
}

function resume() {
  if (state !== "paused") return;
  show(ui.pauseScreen, false);
  last = performance.now();
  if (pausedFrom === "settling") state = "settling";
  else beginCountdown();
}

function endGame(title: string) {
  if (state === "over") return;
  state = "over";
  show(ui.pauseScreen, false); show(ui.countdown, false); show(ui.hud, false);

  const h = Math.round(bestThisGame * 10) / 10;
  const key = `best-${mode}`;
  const prev = Number(store.get(key) || 0);
  const isBest = h > prev;
  if (isBest) store.set(key, String(h));
  if (isBest) sfx.best(); else sfx.over();

  const standing = blocks.filter((b) => !b.lost && b.body.getPosition().y > -0.5).length;
  const stars = h >= 15 ? 3 : h >= 10 ? 2 : h >= 5 ? 1 : 0;
  ui.overTitle.textContent = title;
  ui.overScore.textContent = `${h.toFixed(1)} m`;
  ui.overNewBest.hidden = !isBest;
  ui.overStars.innerHTML = [0, 1, 2].map(() => `<span>⭐</span>`).join("");
  ui.overStars.querySelectorAll("span").forEach((s, i) => { if (i < stars) setTimeout(() => s.classList.add("on"), 250 + i * 280); });
  const tiles: [string, string][] = [
    ["Blocks dropped", String(placed)],
    ["Still standing", String(standing)],
    ["Fell off", String(lost)],
    ["Tallest point", `${h.toFixed(1)} m`],
    ["Time", fmtTime(playTime)],
    ["Best", `${Math.max(prev, h).toFixed(1)} m`],
  ];
  ui.overStats.innerHTML = tiles.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  show(ui.over, true);
  $<HTMLButtonElement>("btn-again").focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

function measureTower() {
  // Highest point of any block that has landed and is resting on the tower
  let top = 0;
  for (const b of blocks) {
    if (b.lost || !b.landed) continue;
    const v = b.body.getLinearVelocity();
    if (Math.hypot(v.x, v.y) > 0.6) continue;
    for (let f = b.body.getFixtureList(); f; f = f.getNext()) {
      const shape = f.getShape() as unknown as { m_vertices: { x: number; y: number }[] };
      for (const vtx of shape.m_vertices) {
        const p = b.body.getWorldPoint(vtx);
        if (p.y > top && Math.abs(p.x) < BASE_HW + 3) top = p.y;
      }
    }
  }
  return top;
}

function update(dt: number) {
  if (toastTimer > 0 && (toastTimer -= dt) <= 0) ui.toast.classList.remove("show");

  // Crane swing runs in menu and play
  if (state === "menu" || state === "playing" || state === "countdown") {
    const { amp, speed } = swing();
    if (state !== "countdown") craneT += dt * speed;
    const nx = Math.sin(craneT) * amp;
    craneVX = (nx - craneX) / Math.max(dt, 0.001);
    craneX = nx;
    if (hanging) hanging.angle = Math.sin(craneT * 2.1) * 0.06;
  }

  if (state === "countdown") {
    countdownT -= dt;
    if (countdownT <= 0) {
      countdownN--;
      if (countdownN > 0) { ui.countdown.innerHTML = `<span>${countdownN}</span>`; countdownT = 0.7; sfx.tick(); }
      else if (countdownN === 0) { ui.countdown.innerHTML = `<span>Go!</span>`; countdownT = 0.4; sfx.go(); }
      else { show(ui.countdown, false); state = "playing"; }
    }
    return;
  }
  if (state !== "playing" && state !== "settling") return;

  playTime += dt;
  accumulator += dt;
  let n = 0;
  while (accumulator >= STEP && n++ < 4) { world.step(STEP, 8, 3); accumulator -= STEP; }
  if (n >= 4) accumulator = 0;

  // Lost blocks
  for (const b of blocks) {
    if (!b.lost && b.body.getPosition().y < -3) {
      b.lost = true;
      if (b.body.getPosition().y < -3) {
        lost++;
        sfx.lost();
        showToast(mode === "classic" ? `Whoops! ${Math.max(0, LIVES - lost)} left` : "Whoops!", 1.2);
        renderHud();
        if (mode === "classic" && lost >= LIVES) { state = "settling"; settleT = 1.2; }
      }
    }
  }

  towerH = measureTower();
  if (towerH > bestThisGame) bestThisGame = towerH;
  if (bestThisGame >= nextMilestone) { showToast(`${nextMilestone} metres!`, 1.3); sfx.height(); nextMilestone += 5; }
  ui.height.textContent = `${towerH.toFixed(1)} m`;

  // Camera keeps the top of the tower in the lower half of the view
  const want = Math.max(0, towerH - viewH * 0.4);
  camY += (want - camY) * Math.min(1, dt * 2);

  if (state === "settling") {
    settleT -= dt;
    if (settleT <= 0) endGame(mode === "calm" ? "All built!" : "Timber!");
    return;
  }
  if (!hanging && (hangDelay -= dt) <= 0) newHanging();
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

function skyAt(h: number) {
  // Blue near the ground, deeper blue higher up, space after 30 m
  const t = Math.min(1, h / 32);
  return [mix("#8fd3fe", "#1b2a5a", t), mix("#d8f1ff", "#3b5ba5", t)];
}

function draw() {
  const w = window.innerWidth, h = window.innerHeight;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const [top, bottom] = skyAt(camY + viewH * 0.6);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, top); g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Stars appear high up
  if (camY > 18) {
    ctx.fillStyle = `rgba(255,255,255,${Math.min(1, (camY - 18) / 10)})`;
    for (let i = 0; i < 60; i++) ctx.fillRect((i * 137) % w, (i * 71 + camY * 10) % h, 2, 2);
  }
  // Clouds drift past as the camera rises
  ctx.fillStyle = "rgba(255,255,255,.7)";
  for (let i = 0; i < 6; i++) {
    const cy = 6 + i * 7;
    const p = toScreen(((i * 3.7) % 8) - 4 + Math.sin(performance.now() / 4000 + i) * 0.5, cy);
    if (p.y < -40 || p.y > h + 40) continue;
    cloud(p.x, p.y, ppm * 0.5);
  }

  // Height marks
  ctx.strokeStyle = "rgba(255,255,255,.25)";
  ctx.fillStyle = "rgba(255,255,255,.7)";
  ctx.font = "800 12px Nunito, system-ui, sans-serif";
  ctx.lineWidth = 1;
  for (let m = 5; m < camY + viewH; m += 5) {
    const p = toScreen(0, m);
    ctx.setLineDash([6, 8]);
    ctx.beginPath(); ctx.moveTo(0, p.y); ctx.lineTo(w, p.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillText(`${m} m`, 10, p.y - 5);
  }
  // Best line
  const best = Number(store.get(`best-${mode}`) || 0);
  if (best > 0 && state !== "menu") {
    const p = toScreen(0, best);
    ctx.strokeStyle = "#ffd23f"; ctx.lineWidth = 2; ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.moveTo(0, p.y); ctx.lineTo(w, p.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#ffd23f"; ctx.textAlign = "right"; ctx.fillText(`Best ${best.toFixed(1)} m`, w - 10, p.y - 5); ctx.textAlign = "left";
  }

  // Ground and platform
  const gp = toScreen(0, 0);
  ctx.fillStyle = "#3d7a55";
  ctx.fillRect(0, gp.y + ppm * 1.0, w, h);
  ctx.fillStyle = "#2d5a3f";
  ctx.beginPath(); ctx.ellipse(gp.x, gp.y + ppm * 1.0, BASE_HW * ppm * 1.6, ppm * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#6b4a2f";
  ctx.fillRect(gp.x - BASE_HW * ppm, gp.y, BASE_HW * 2 * ppm, ppm * 1.0);
  ctx.fillStyle = "#8a6240";
  ctx.fillRect(gp.x - BASE_HW * ppm, gp.y, BASE_HW * 2 * ppm, ppm * 0.18);

  for (const b of blocks) drawBody(b.body, b.color);

  // Crane
  const cy = craneY();
  const rail = toScreen(0, cy + 0.4);
  ctx.fillStyle = "#3d5a80";
  ctx.fillRect(0, rail.y - 6, w, 8);
  const hook = toScreen(craneX, cy);
  ctx.fillStyle = "#ffd23f";
  roundRect(hook.x - 18, rail.y - 12, 36, 18, 5); ctx.fill();
  ctx.strokeStyle = "#2b3a52"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(hook.x, rail.y + 6); ctx.lineTo(hook.x, hook.y + ppm * 0.6); ctx.stroke();
  if (hanging && (state === "playing" || state === "menu" || state === "countdown")) {
    ctx.save();
    const hp = toScreen(craneX, cy - 1.3);
    ctx.translate(hp.x, hp.y);
    ctx.rotate(-hanging.angle);
    drawPiece(hanging.piece, hanging.color);
    ctx.restore();
    // drop guide
    ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.setLineDash([4, 8]); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hp.x, hp.y + ppm); ctx.lineTo(hp.x, gp.y); ctx.stroke(); ctx.setLineDash([]);
  }
}

function drawPiece(p: Piece, color: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,.25)";
  ctx.lineWidth = 2;
  if (p.parts) {
    for (const r of p.parts) { roundRect((r.x - r.hw) * ppm, (-r.y - r.hh) * ppm, r.hw * 2 * ppm, r.hh * 2 * ppm, 3); ctx.fill(); ctx.stroke(); }
  } else {
    ctx.beginPath();
    p.poly!.forEach(([x, y], i) => (i ? ctx.lineTo(x * ppm, -y * ppm) : ctx.moveTo(x * ppm, -y * ppm)));
    ctx.closePath(); ctx.fill(); ctx.stroke();
  }
}

function drawBody(body: Body, color: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,.25)";
  ctx.lineWidth = 2;
  for (let f = body.getFixtureList(); f; f = f.getNext()) {
    const shape = f.getShape() as unknown as { m_vertices: { x: number; y: number }[] };
    ctx.beginPath();
    shape.m_vertices.forEach((v, i) => {
      const wp = body.getWorldPoint(v);
      const s = toScreen(wp.x, wp.y);
      if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  // A little shine on each block
  const c = toScreen(body.getPosition().x, body.getPosition().y);
  ctx.fillStyle = "rgba(255,255,255,.35)";
  ctx.beginPath(); ctx.arc(c.x - ppm * 0.15, c.y - ppm * 0.1, ppm * 0.07, 0, Math.PI * 2); ctx.fill();
}

function cloud(x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2); ctx.arc(x + r, y - r * 0.4, r * 1.2, 0, Math.PI * 2); ctx.arc(x + r * 2.1, y, r * 0.9, 0, Math.PI * 2);
  ctx.fill();
}
function roundRect(x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function mix(a: string, b: string, f: number) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - f) + ((pb >> s) & 255) * f);
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}
function fmtTime(s: number) { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`; }

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------

function renderHud() {
  ui.blocks.textContent = mode === "calm" ? `${placed}/${CALM_BLOCKS} blocks` : `${placed} ${placed === 1 ? "block" : "blocks"}`;
  const best = Number(store.get(`best-${mode}`) || 0);
  ui.best.textContent = best ? `Best ${best.toFixed(1)} m` : "";
  ui.lives.innerHTML = mode === "classic" ? Array.from({ length: LIVES }, (_, i) => `<span class="${i < LIVES - lost ? "" : "lost"}">🧱</span>`).join("") : "";
  ui.mute.textContent = isMuted() ? "🔇" : "🔊";
}

function renderStart() {
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on); b.setAttribute("aria-checked", String(on));
  });
  const best = Number(store.get(`best-${mode}`) || 0);
  ui.startBest.textContent = best ? `Your best${mode === "calm" ? " in Calm" : ""}: ${best.toFixed(1)} m` : "";
}

function showToast(text: string, secs = 1.2) {
  ui.toast.textContent = text;
  ui.toast.classList.add("show");
  toastTimer = secs;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

canvas.addEventListener("pointerdown", drop);
window.addEventListener("keydown", (e) => {
  if ((e.key === " " || e.key === "ArrowDown" || e.key === "Enter") && (state === "playing" || state === "countdown")) {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (!e.repeat) drop();
  }
  if (e.key === "p" || e.key === "P" || e.key === "Escape") {
    if (state === "paused") resume(); else pause();
  }
});
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
window.addEventListener("blur", pause);
window.addEventListener("resize", layout);

document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => { mode = b.dataset.mode as Mode; store.set("mode", mode); renderStart(); }),
);
$("btn-start").addEventListener("click", startGame);
$("btn-pause").addEventListener("click", pause);
$("btn-resume").addEventListener("click", resume);
$("btn-restart").addEventListener("click", startGame);
$("btn-end").addEventListener("click", () => endGame("Nice tower!"));
$("btn-pause-menu").addEventListener("click", goMenu);
$("btn-again").addEventListener("click", startGame);
$("btn-menu").addEventListener("click", goMenu);
ui.mute.addEventListener("click", () => { unlockAudio(); setMuted(!isMuted()); renderHud(); });

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

layout();
goMenu();
requestAnimationFrame(frame);

// Handy for automated checks
(window as unknown as { __game: object }).__game = {
  get state() { return state; },
  get height() { return towerH; },
  get crane() { return craneX; },
  get ready() { return !!hanging && state === "playing"; },
  drop,
  get blocks() { return blocks.map((b) => { const p = b.body.getPosition(); return [p.x.toFixed(2), p.y.toFixed(2), b.lost]; }); },
};
