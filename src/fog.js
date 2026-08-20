const SCENE_COUNT = 3

// The Night scene (index 0) has its own bubble mechanic instead of fog —
// see nightClearSky.js. getActiveLayer() below returns null whenever this
// scene is active, which makes every fog interaction (growFog via mouth-
// breath or the B-key fallback, wipeFog via mouse/touch drag or the
// Shift-finger-draw / Ctrl-palm-erase hand gestures, and clearFog via the
// spacebar) a structural, guaranteed no-op for Night — every one of those
// functions already starts with `if (!layer) return`, so gating it here
// once, in the single shared source of "which layer is active," is enough
// to disable all of them at once without touching handTracking.js or any
// of the input-handler wiring below.
const FOG_DISABLED_SCENE_INDEX = 0

// The Snowy scene previously had its own branching frost-crack fog renderer
// (two passes' worth of work) — that approach was abandoned in favor of
// this much simpler one: Snowy now uses the EXACT SAME cloud-stamp fog as
// every other scene (growFog/drawCloudStamp below have no scene-specific
// branching at all anymore), plus one small decorative touch layered on
// top — see ICE_CRACK_* below and its hook in startBreathing.

// Ceiling on how opaque a fogged area can ever read, even at full
// accumulated coverage. Real condensation is translucent, not a flat white
// fill — 60-75% keeps a sense of depth/texture through it. displayOpacity
// (the value actually applied when compositing a layer) is derived as
// `MAX_OPACITY * totalGrowth` and totalGrowth is itself clamped to [0,1],
// so this is already a hard ceiling mathematically — the explicit
// Math.min(...) where it's used is a belt-and-suspenders clamp so that
// invariant stays true even if totalGrowth's bounds ever change.
const MAX_OPACITY = 0.68

// Each growFog() call stamps one large, heavily-overlapping soft-edged
// circle rather than recalculating one big growing gradient (that caused
// ring banding) or many tiny sparse dabs (that read as stipple/dots). Big
// stamps + small jitter + high per-tick frequency is what makes repeated
// draws blend into one smooth cloud instead of either extreme.
const STAMP_RADIUS_MIN = 70
const STAMP_RADIUS_MAX = 100
// Gradient keeps a soft "body" through the middle of the stamp and only
// fades out in the outer portion, rather than fading immediately from the
// center — reads as a cloud, not a faint dot. Kept fairly low so the
// buffer's own pixel alpha climbs slowly even under heavy overlap — the
// dense core stays visibly textured rather than slamming to solid white
// within a few seconds (displayOpacity's cap above bounds the final look
// regardless, but a slow-climbing buffer is what keeps depth visible
// *within* the fogged area, not just at its edges).
const STAMP_ALPHA_MIN = 0.05
const STAMP_ALPHA_MAX = 0.08
const STAMP_JITTER_PX = 14 // small relative to stamp radius, so consecutive stamps heavily overlap

// Drives the per-layer opacity cap (0..MAX_OPACITY), independent of the
// stamps' own alpha/size. Tuned so one sustained breath (~1.5s, ~90 calls at
// 60fps) fogs a proper breath-sized patch, and ~4 such breaths read as
// noticeable coverage — nowhere near the cap.
const GROWTH_PER_CALL = 0.0013

const IDLE_BEFORE_EVAPORATE_MS = 400 // grace period after breath stops before fog starts clearing
// Single shared duration for every scene's fade-back-to-clarity — Rainy and
// Snowy both go through the exact same startEvaporation()/composeVisible()
// path (see growFog above), so there's nothing scene-specific to keep in
// sync here. Raised 18000 -> 30000 (~1.67x) so fog lingers noticeably
// longer after breath stops. This also stretches the Snowy-only ice-crack
// accent's fade for free — it's just pixels on the same layer canvas as the
// cloud stamps, faded by the same layer.displayOpacity timer, not tracked
// separately. Wipe (mouse-drag/finger-draw) and the spacebar clear are
// still instant regardless of this value — they were never part of the
// decay timeline, only breath-stop fade is.
const EVAPORATION_MS = 30000 // ~25-35s smooth fade back to clarity

const FOG_COLOR = '235, 238, 240'

// Growth/evaporation math and stamp values above are shared and untouched
// across all 3 scenes on purpose. But scenes.js's Rainy scene (index 1) now
// sits on a deliberately darkened, detail-heavy background photo (plus a
// glass tint/vignette layer above fog), so the same near-white fog color
// that reads clearly against Night/Snowy's plainer, brighter backdrops has
// less contrast there. Rather than change FOG_COLOR/MAX_OPACITY for every
// scene, only the RENDERED opacity is boosted per scene at composite time
// (see composeVisible) — the underlying growth/evaporation values this
// multiplies are identical everywhere, so Night/Snowy are unaffected.
const SCENE_OPACITY_BOOST = [1, 1.4, 1] // [Night, Rainy, Snowy] — matches scenes.js's SCENES order

// One small, thin, static ice-crack accent drawn ONCE at the exact moment a
// new breath session starts (see the firstTick hook in startBreathing) — a
// few short jagged line segments radiating a short distance from the
// breath's origin, with maybe one small fork. It does NOT grow, does NOT
// reveal progressively, and carries no state of its own: it's just a
// handful of thin strokes drawn directly onto the layer's canvas, so it
// rides along with that layer's normal cloud-stamp growth/evaporation/wipe
// behavior automatically (same pixels, same canvas, same fade timing) —
// no separate tracking needed for "point 5: fades along with its
// associated fog patch."
const ICE_CRACK_ARM_COUNT_RANGE = [2, 3]
const ICE_CRACK_ARM_LENGTH_RANGE = [14, 26] // short — a small decorative mark, not the main fog shape
const ICE_CRACK_SEGMENTS_PER_ARM = 2
const ICE_CRACK_JAGGEDNESS_RAD = 0.32 // random angle variance per segment, radians
const ICE_CRACK_SUBFORK_CHANCE = 0.6 // roughly one small fork off one of the arms
const ICE_CRACK_SUBFORK_LENGTH_FACTOR = 0.5
const ICE_CRACK_COLOR = '225, 240, 250' // same pale silvery-blue an ice crack would read as
const ICE_CRACK_ALPHA = 0.4 // subtle — reads as "a small crack formed here," not a bold mark
const ICE_CRACK_LINE_WIDTH = 1.3 // thin, like an actual fine crack, not a thick shape

// Real mouth tracking has natural micro-movement even when the user tries
// to hold still, which is part of why breath-driven fog reads as organic —
// the origin isn't perfectly fixed tick to tick. The B-key fallback has no
// such source, so without this its origin sits at one exact point every
// single tick; with jitter (above) small relative to stamp radius, that
// saturates to a small, static-looking, roughly circular patch instead of
// visibly spreading the longer it's held. This bounded random walk gives
// the fallback origin the same kind of gentle wander, purely as the DEFAULT
// used when startBreathing() is called with no getOrigin — growFog() itself
// and the mouth-breath path are untouched.
const DRIFT_STEP_PX = 2 // max random nudge per tick
const DRIFT_MAX_PX = 70 // wander stays within this radius of true center

// Holding breath steady in ONE spot should visibly expand the fogged patch
// outward the longer it's held — not just densify a small tight cluster.
// breathRadius grows every tick while breathing continues; each tick places
// several stamps at random distances between 0 and the CURRENT breathRadius
// from the origin, so early stamps cluster tight near the mouth and later
// ones land progressively further out. Placing multiple stamps per tick
// (not just one) matters here — with only one stamp/tick, the growing outer
// ring gets sampled too sparsely to read as filled-in coverage; it just
// looks like noise at the edge of an otherwise-static core.
const MIN_BREATH_RADIUS = 20
const MAX_BREATH_RADIUS = 220
const BREATH_RADIUS_GROWTH_PER_TICK = 0.6 // px added per tick (~36px/sec at 60fps)
const STAMPS_PER_TICK = 3

// Real condensation doesn't grow as a perfect circle — it bulges further in
// some directions than others. The circle is divided into segments, each
// given its own random radius multiplier (once per breath session), and a
// stamp's effective max distance from origin is that multiplier applied to
// breathRadius, smoothly interpolated between adjacent segments so the
// boundary is wobbly rather than faceted/polygonal. Kept subtle (0.75-1.25x)
// so it still reads as "roughly round, just not geometrically perfect."
const RADIUS_NOISE_SEGMENTS = 10
const RADIUS_NOISE_MIN = 0.75
const RADIUS_NOISE_MAX = 1.25
// When breath stops, breathRadius decays back toward MIN_BREATH_RADIUS over
// roughly a second (not an instant reset) — this alone is what keeps brief
// natural pauses mid-breath from causing a visible stutter: a pause shorter
// than the decay just barely nudges it down before growth resumes.
const BREATH_RADIUS_DECAY_FACTOR = 0.95 // per-frame multiplier on the (radius - min) delta

// Wipe brush (mouse/touch drag AND MediaPipe index-finger draw mode share
// this). Sized to read as a fingertip tracing glass, not a marker stroke.
const BASE_BRUSH_RADIUS = 9
const MIN_BRUSH_RADIUS = 6
const MAX_BRUSH_RADIUS = 18
const SPEED_TO_RADIUS = 4 // px/ms of drag speed -> extra brush radius

let visibleCanvas = null
let visibleCtx = null
let width = 0
let height = 0

let layers = [] // one persistent offscreen buffer per scene, created once and kept alive
let activeLayerIndex = -1

let isCurrentlyBreathing = false
let breathRAF = null
let bKeyHeld = false
let driftX = 0
let driftY = 0
let breathRadius = MIN_BREATH_RADIUS
let breathDecayRAF = null
let radiusNoise = [] // per-segment radius multipliers for the current breath session

let dragging = false
let lastPointer = null

function createLayer() {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  return {
    canvas,
    ctx,
    totalGrowth: 0, // normalized 0..1, drives displayOpacity toward MAX_OPACITY
    displayOpacity: 0, // this layer's current fog visibility (0..MAX_OPACITY)
    elapsedEvaporationMs: 0, // progress into EVAPORATION_MS — frozen while paused/inactive
    evaporationStartOpacity: 0,
    idleTimeoutId: null,
    evaporationRAF: null,
    lastEvapFrameTime: 0,
  }
}

function sizeLayer(layer) {
  const dpr = window.devicePixelRatio || 1
  layer.canvas.width = width * dpr
  layer.canvas.height = height * dpr
  layer.ctx.setTransform(1, 0, 0, 1, 0, 0)
  layer.ctx.scale(dpr, dpr)
}

function composeVisible() {
  if (!visibleCtx || activeLayerIndex === -1) return
  const layer = layers[activeLayerIndex]
  const boost = SCENE_OPACITY_BOOST[activeLayerIndex] ?? 1
  visibleCtx.clearRect(0, 0, width, height)
  visibleCtx.save()
  visibleCtx.globalAlpha = Math.min(1, layer.displayOpacity * boost)
  visibleCtx.drawImage(layer.canvas, 0, 0, width, height)
  visibleCtx.restore()
}

/** Cancels a layer's evaporation animation but keeps its progress — used when pausing an inactive scene. */
function pauseEvaporation(layer) {
  if (layer.evaporationRAF !== null) {
    cancelAnimationFrame(layer.evaporationRAF)
    layer.evaporationRAF = null
  }
  clearTimeout(layer.idleTimeoutId)
  layer.idleTimeoutId = null
}

/** Cancels evaporation AND resets its progress — used when fresh growth interrupts a decaying layer. */
function interruptEvaporationForGrowth(layer) {
  pauseEvaporation(layer)
  layer.elapsedEvaporationMs = 0
  layer.evaporationStartOpacity = 0
}

function scheduleEvaporationCheck(layer) {
  clearTimeout(layer.idleTimeoutId)
  layer.idleTimeoutId = setTimeout(() => startEvaporation(layer), IDLE_BEFORE_EVAPORATE_MS)
}

function startEvaporation(layer) {
  if (layer.evaporationRAF !== null || layer.displayOpacity <= 0) return

  if (layer.elapsedEvaporationMs === 0) {
    layer.evaporationStartOpacity = layer.displayOpacity
  }
  layer.lastEvapFrameTime = performance.now()

  function step(now) {
    const dt = now - layer.lastEvapFrameTime
    layer.lastEvapFrameTime = now
    layer.elapsedEvaporationMs += dt

    const t = Math.min(1, layer.elapsedEvaporationMs / EVAPORATION_MS)
    layer.displayOpacity = layer.evaporationStartOpacity * (1 - t)
    if (layer === layers[activeLayerIndex]) composeVisible()

    if (t < 1) {
      layer.evaporationRAF = requestAnimationFrame(step)
    } else {
      layer.evaporationRAF = null
      // Fully cleared — reset this layer's buffer so its next breath starts fresh.
      layer.ctx.clearRect(0, 0, width, height)
      layer.totalGrowth = 0
      layer.elapsedEvaporationMs = 0
      layer.evaporationStartOpacity = 0
      layer.displayOpacity = 0
      if (layer === layers[activeLayerIndex]) composeVisible()
    }
  }

  layer.evaporationRAF = requestAnimationFrame(step)
}

/** Stamps one large soft dab of fog onto `layer` at (x, y). Call repeatedly while breathing continues. Identical for every scene — no scene-specific branching. */
export function growFog(layer, x, y, amount) {
  if (!layer) return

  layer.totalGrowth = Math.min(1, layer.totalGrowth + amount)
  interruptEvaporationForGrowth(layer)
  scheduleEvaporationCheck(layer)

  const radius = STAMP_RADIUS_MIN + Math.random() * (STAMP_RADIUS_MAX - STAMP_RADIUS_MIN)
  const alpha = STAMP_ALPHA_MIN + Math.random() * (STAMP_ALPHA_MAX - STAMP_ALPHA_MIN)
  const jitterX = (Math.random() - 0.5) * 2 * STAMP_JITTER_PX
  const jitterY = (Math.random() - 0.5) * 2 * STAMP_JITTER_PX
  const stampX = x + jitterX
  const stampY = y + jitterY

  const ctx = layer.ctx
  const gradient = ctx.createRadialGradient(stampX, stampY, 0, stampX, stampY, radius)
  gradient.addColorStop(0, `rgba(${FOG_COLOR}, ${alpha})`)
  gradient.addColorStop(0.45, `rgba(${FOG_COLOR}, ${alpha * 0.85})`)
  gradient.addColorStop(1, `rgba(${FOG_COLOR}, 0)`)

  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(stampX, stampY, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // Buffer pixel alpha can approach opaque near a heavily-breathed spot, but
  // this layer's own display opacity is what's capped at MAX_OPACITY, so the
  // final rendered opacity never exceeds it regardless of buffer saturation.
  // The Math.min is an explicit belt-and-suspenders clamp — totalGrowth is
  // already bounded to [0,1] so this can't mathematically exceed MAX_OPACITY
  // today, but the clamp keeps that guarantee explicit rather than implicit.
  layer.displayOpacity = Math.min(MAX_OPACITY, Math.max(layer.displayOpacity, MAX_OPACITY * layer.totalGrowth))

  if (layer === layers[activeLayerIndex]) composeVisible()
}

/** Draws one short jagged line (an ice-crack "arm") from (x0, y0) heading `angle` for `length`, split into a few small segments with random jitter so it reads as a natural crack rather than a straight ruled line. Returns the endpoint and final heading, so a caller can fork a sub-branch off of it. */
function drawIceCrackArm(ctx, x0, y0, angle, length, segments) {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  let cx = x0
  let cy = y0
  let a = angle
  const segLen = length / segments
  for (let i = 0; i < segments; i++) {
    a += (Math.random() - 0.5) * 2 * ICE_CRACK_JAGGEDNESS_RAD
    cx += Math.cos(a) * segLen
    cy += Math.sin(a) * segLen
    ctx.lineTo(cx, cy)
  }
  ctx.stroke()
  return { x: cx, y: cy, angle: a }
}

/**
 * Draws one small, static ice-crack accent at (x, y) — 2-3 short jagged
 * arms radiating out a short distance, with roughly even odds of one small
 * sub-fork off one of them. Drawn ONCE, directly onto `layer`'s canvas, with
 * no reveal/growth state of its own — it rides along with that layer's
 * normal fog growth/evaporation/wipe from here on, same as any other pixels
 * already on the canvas.
 */
function drawIceCrackAccent(layer, x, y) {
  const ctx = layer.ctx
  ctx.save()
  ctx.strokeStyle = `rgba(${ICE_CRACK_COLOR}, ${ICE_CRACK_ALPHA})`
  ctx.lineWidth = ICE_CRACK_LINE_WIDTH
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  const armCount = Math.round(ICE_CRACK_ARM_COUNT_RANGE[0] + Math.random() * (ICE_CRACK_ARM_COUNT_RANGE[1] - ICE_CRACK_ARM_COUNT_RANGE[0]))
  const baseAngle = Math.random() * Math.PI * 2
  for (let i = 0; i < armCount; i++) {
    const angle = baseAngle + (i / armCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.6
    const length = ICE_CRACK_ARM_LENGTH_RANGE[0] + Math.random() * (ICE_CRACK_ARM_LENGTH_RANGE[1] - ICE_CRACK_ARM_LENGTH_RANGE[0])
    const end = drawIceCrackArm(ctx, x, y, angle, length, ICE_CRACK_SEGMENTS_PER_ARM)

    if (Math.random() < ICE_CRACK_SUBFORK_CHANCE) {
      const forkSide = Math.random() < 0.5 ? -1 : 1
      const forkAngle = end.angle + forkSide * (0.44 + Math.random() * 0.35) // ~25-45 degrees off the parent arm's heading
      drawIceCrackArm(ctx, end.x, end.y, forkAngle, length * ICE_CRACK_SUBFORK_LENGTH_FACTOR, 1)
    }
  }

  ctx.restore()
}

/** Erases fog from `layer` at (x, y) with a soft round brush. Shared by mouse/touch drag and hand-tracking gestures. */
export function wipeFog(layer, x, y, brushRadius = BASE_BRUSH_RADIUS) {
  if (!layer) return
  const ctx = layer.ctx
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, brushRadius)
  gradient.addColorStop(0, 'rgba(0, 0, 0, 1)')
  gradient.addColorStop(0.7, 'rgba(0, 0, 0, 0.85)')
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(x, y, brushRadius, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  if (layer === layers[activeLayerIndex]) composeVisible()
}

/** Instantly clears `layer` to fully clear — no animation. Used by the spacebar full-clear shortcut. */
export function clearFog(layer) {
  if (!layer) return
  pauseEvaporation(layer)
  layer.ctx.clearRect(0, 0, width, height)
  layer.totalGrowth = 0
  layer.elapsedEvaporationMs = 0
  layer.evaporationStartOpacity = 0
  layer.displayOpacity = 0
  if (layer === layers[activeLayerIndex]) composeVisible()
}

/** Returns the currently active scene's fog buffer, or null if none is active yet or the active scene has fog disabled (Night). */
export function getActiveLayer() {
  if (activeLayerIndex === -1 || activeLayerIndex === FOG_DISABLED_SCENE_INDEX) return null
  return layers[activeLayerIndex]
}

function handlePointerDown(event) {
  dragging = true
  lastPointer = { x: event.clientX, y: event.clientY, t: performance.now() }
  wipeFog(getActiveLayer(), event.clientX, event.clientY, BASE_BRUSH_RADIUS)
}

function handlePointerMove(event) {
  if (!dragging || !lastPointer) return

  const layer = getActiveLayer()
  const now = performance.now()
  const dx = event.clientX - lastPointer.x
  const dy = event.clientY - lastPointer.y
  const dt = Math.max(1, now - lastPointer.t)
  const speed = Math.hypot(dx, dy) / dt // px/ms
  const brushRadius = Math.min(MAX_BRUSH_RADIUS, Math.max(MIN_BRUSH_RADIUS, BASE_BRUSH_RADIUS + speed * SPEED_TO_RADIUS))

  // Stamp along the segment so fast drags don't leave gaps between points.
  const distance = Math.hypot(dx, dy)
  const steps = Math.max(1, Math.ceil(distance / (brushRadius * 0.5)))
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    wipeFog(layer, lastPointer.x + dx * t, lastPointer.y + dy * t, brushRadius)
  }

  lastPointer = { x: event.clientX, y: event.clientY, t: now }
}

function handlePointerUp() {
  dragging = false
  lastPointer = null
}

function generateRadiusNoise() {
  radiusNoise = Array.from({ length: RADIUS_NOISE_SEGMENTS }, () => RADIUS_NOISE_MIN + Math.random() * (RADIUS_NOISE_MAX - RADIUS_NOISE_MIN))
}

function smoothstep(t) {
  return t * t * (3 - 2 * t)
}

/** Interpolated radius multiplier for a given angle (radians), smoothly blended between the nearest two noise segments. */
function radiusMultiplierAt(angle) {
  if (radiusNoise.length === 0) return 1
  const twoPi = Math.PI * 2
  const normalized = ((angle % twoPi) + twoPi) % twoPi
  const segmentSize = twoPi / RADIUS_NOISE_SEGMENTS
  const segmentIndex = Math.floor(normalized / segmentSize)
  const nextIndex = (segmentIndex + 1) % RADIUS_NOISE_SEGMENTS
  const localT = (normalized - segmentIndex * segmentSize) / segmentSize
  const a = radiusNoise[segmentIndex]
  const b = radiusNoise[nextIndex]
  return a + (b - a) * smoothstep(localT)
}

function stopBreathRadiusDecay() {
  if (breathDecayRAF !== null) {
    cancelAnimationFrame(breathDecayRAF)
    breathDecayRAF = null
  }
}

function startBreathRadiusDecay() {
  if (breathDecayRAF !== null) return

  function decayTick() {
    breathRadius = MIN_BREATH_RADIUS + (breathRadius - MIN_BREATH_RADIUS) * BREATH_RADIUS_DECAY_FACTOR
    if (breathRadius - MIN_BREATH_RADIUS > 0.5) {
      breathDecayRAF = requestAnimationFrame(decayTick)
    } else {
      breathRadius = MIN_BREATH_RADIUS
      breathDecayRAF = null
    }
  }
  breathDecayRAF = requestAnimationFrame(decayTick)
}

/**
 * Starts continuous fog growth on the currently active scene's buffer.
 * `getOrigin`, if provided, is called every tick and should return
 * `{x, y}` in canvas CSS-pixel coordinates (e.g. the tracked mouth
 * position) or null/undefined to fall back to screen center for that tick.
 * Omit it entirely for the B-key fallback, which always targets center.
 */
export function startBreathing(getOrigin) {
  isCurrentlyBreathing = true
  stopBreathRadiusDecay() // resume growing from wherever the radius currently is, no stutter

  if (breathRAF !== null) return

  driftX = 0
  driftY = 0
  generateRadiusNoise() // fresh directional bulge pattern for this breath session

  // Drawn once, on this session's very first tick, at whatever origin that
  // tick resolves to — this IS the session-boundary detection: startBreathing
  // itself only ever runs at the start of a new session (app.js only calls
  // it on the false->true breath-state transition), and the early `if
  // (breathRAF !== null) return` above guarantees this closure — and this
  // flag — is fresh every time, never reused across sessions.
  let firstTick = true

  function tick() {
    const layer = getActiveLayer()
    const liveOrigin = getOrigin && getOrigin()

    let origin = liveOrigin
    if (!origin) {
      // No live origin this tick (B-key fallback, or a momentary tracking
      // drop) — wander gently around center instead of stamping the exact
      // same point every time.
      driftX = Math.max(-DRIFT_MAX_PX, Math.min(DRIFT_MAX_PX, driftX + (Math.random() - 0.5) * DRIFT_STEP_PX * 2))
      driftY = Math.max(-DRIFT_MAX_PX, Math.min(DRIFT_MAX_PX, driftY + (Math.random() - 0.5) * DRIFT_STEP_PX * 2))
      origin = { x: width / 2 + driftX, y: height / 2 + driftY }
    }

    if (firstTick) {
      firstTick = false
      if (layer) drawIceCrackAccent(layer, origin.x, origin.y)
    }

    breathRadius = Math.min(MAX_BREATH_RADIUS, breathRadius + BREATH_RADIUS_GROWTH_PER_TICK)

    for (let i = 0; i < STAMPS_PER_TICK; i++) {
      const angle = Math.random() * Math.PI * 2
      const maxDistForAngle = breathRadius * radiusMultiplierAt(angle)
      const dist = Math.random() * maxDistForAngle
      growFog(layer, origin.x + Math.cos(angle) * dist, origin.y + Math.sin(angle) * dist, GROWTH_PER_CALL)
    }

    breathRAF = requestAnimationFrame(tick)
  }
  breathRAF = requestAnimationFrame(tick)
}

export function stopBreathing() {
  isCurrentlyBreathing = false
  startBreathRadiusDecay()
  if (breathRAF !== null) {
    cancelAnimationFrame(breathRAF)
    breathRAF = null
  }
}

function handleKeyDown(event) {
  if (event.key.toLowerCase() === 'b') {
    if (bKeyHeld) return
    bKeyHeld = true
    startBreathing()
    return
  }

  if (event.code === 'Space') {
    event.preventDefault()
    clearFog(getActiveLayer())
  }
}

function handleKeyUp(event) {
  if (event.key.toLowerCase() !== 'b') return
  bKeyHeld = false
  stopBreathing()
}

function activateLayer(index) {
  activeLayerIndex = index
  const layer = layers[index]
  composeVisible()

  if (layer.displayOpacity > 0 && !isCurrentlyBreathing) {
    if (layer.elapsedEvaporationMs > 0) {
      startEvaporation(layer) // resumes from stored elapsedEvaporationMs / evaporationStartOpacity
    } else {
      scheduleEvaporationCheck(layer)
    }
  }
}

function deactivateLayer(index) {
  pauseEvaporation(layers[index])
}

/** Switches which scene's fog buffer is displayed/targeted. Call on every scene change. */
export function setActiveScene(index) {
  if (index === activeLayerIndex) return
  if (activeLayerIndex !== -1) deactivateLayer(activeLayerIndex)
  activateLayer(index)
}

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1
  width = window.innerWidth
  height = window.innerHeight

  visibleCanvas.width = width * dpr
  visibleCanvas.height = height * dpr
  visibleCtx.setTransform(1, 0, 0, 1, 0, 0)
  visibleCtx.scale(dpr, dpr)

  for (const layer of layers) sizeLayer(layer)
  composeVisible()
}

export function initFog() {
  const root = document.getElementById('app')
  if (!root) return

  visibleCanvas = document.createElement('canvas')
  visibleCanvas.className = 'fixed inset-0 z-[5] h-screen w-screen touch-none'
  root.appendChild(visibleCanvas)
  visibleCtx = visibleCanvas.getContext('2d')

  layers = Array.from({ length: SCENE_COUNT }, createLayer)

  resizeCanvas()
  window.addEventListener('resize', resizeCanvas)

  visibleCanvas.addEventListener('pointerdown', handlePointerDown)
  visibleCanvas.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', handlePointerUp)
  window.addEventListener('pointercancel', handlePointerUp)

  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleKeyUp)
}
