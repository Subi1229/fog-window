import { requestWebcam, onFrame } from './webcam.js'
import { getActiveLayer, wipeFog } from './fog.js'

// MediaPipe Hands landmark indices (21-point model) — just enough to locate
// the index fingertip and a palm-center reference point.
const WRIST = 0
const INDEX_MCP = 5
const INDEX_TIP = 8
const MIDDLE_MCP = 9
const RING_MCP = 13
const PINKY_MCP = 17

const MODEL_BASE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/hands/'
// Process every captured frame — sparse sampling is what turns a smooth
// finger path into visibly straight, jagged segments, since consecutive
// draw points would otherwise end up far apart. Currently unthrottled: 1
// means every frame MediaPipe delivers gets used, no skipping.
const PROCESS_EVERY_N_FRAMES = 1

// Palm "duster" dabs — noticeably larger than the fingertip wipe brush, and
// deliberately discrete/intermittent rather than a continuous stroke.
const PALM_DAUB_RADIUS = 65
const PALM_DAUB_INTERVAL_MS = 120

const STAMP_STEP_PX = 4 // spacing between wipeFog stamps along a drawn path

// Fingertip cursor dot — a small always-visible indicator of where drawing
// WOULD happen, shown whenever a hand is detected (not gated on Shift being
// held) so the user can find their fingertip before committing to draw.
const CURSOR_DOT_SIZE_PX = 10
const CURSOR_DOT_ACTIVE_SIZE_PX = 14 // slightly larger while Shift is held (actively drawing)
const CURSOR_DOT_COLOR = 'rgba(255, 45, 45, 0.9)'
const CURSOR_DOT_ACTIVE_GLOW = '0 0 8px 2px rgba(255, 45, 45, 0.7)'

// Short simple moving average over the last few RAW fingertip positions,
// applied BEFORE the curve logic below. This is a separate concern from the
// curve technique: MediaPipe's per-frame landmark estimate has small noise
// even when the finger is held/moving steadily, and connecting raw points
// directly (even with curve smoothing) lets that noise show through as tiny
// zigzag kinks. A short window smooths that out without the lag/overshoot a
// single heavy EMA caused — 3-5 frames is only ~50-85ms at a steady frame
// rate, short enough to stay responsive to real direction changes.
const POSITION_AVERAGE_WINDOW = 4

let hands = null
let frameCounter = 0
let shiftHeld = false
let ctrlHeld = false
let lastPalmDaubTime = 0

let rawPositionHistory = [] // last few RAW (pre-average) fingertip positions — draw path only
let cursorPositionHistory = [] // separate history for the cursor dot — see updateCursorDot

let cursorDotEl = null

// Standard "smooth freehand line" technique: only ever draws through
// already-recorded (averaged) points, never a projected/future one. For
// each new point P, draw a quadratic curve from the previous midpoint to
// the new midpoint(prevPoint, P), using prevPoint itself as the control
// point. This is the only smoothing applied to the CURVE SHAPE itself — the
// moving average above is a separate pass that only cleans the input
// positions before they ever reach this.
let prevPoint = null
let prevMidpoint = null

function computeHandPoints(landmarks) {
  // indexTip is landmark 8 alone — no averaging with any other landmark,
  // regardless of what the other fingers are doing. The averaging below
  // (palmCenter) is a separate value used only by the Ctrl/palm-erase path,
  // built from actual palm-region landmarks (wrist + the four finger MCPs),
  // never a fingertip.
  const indexTip = landmarks[INDEX_TIP]

  const palmPoints = [landmarks[WRIST], landmarks[INDEX_MCP], landmarks[MIDDLE_MCP], landmarks[RING_MCP], landmarks[PINKY_MCP]]
  const palmCenter = {
    x: palmPoints.reduce((sum, p) => sum + p.x, 0) / palmPoints.length,
    y: palmPoints.reduce((sum, p) => sum + p.y, 0) / palmPoints.length,
  }
  return { indexTip, palmCenter }
}

function toCanvasPoint(normalized) {
  // Mirror x to match the selfie-view convention used throughout (face tracking, preview).
  return { x: (1 - normalized.x) * window.innerWidth, y: normalized.y * window.innerHeight }
}

function quadraticPoint(p0, control, p1, t) {
  const mt = 1 - t
  return {
    x: mt * mt * p0.x + 2 * mt * t * control.x + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * control.y + t * t * p1.y,
  }
}

/** Stamps along a quadratic curve from p0 to p1 using `control` as the curve's control point. */
function stampQuadCurve(layer, p0, control, p1) {
  const approxLength = Math.hypot(control.x - p0.x, control.y - p0.y) + Math.hypot(p1.x - control.x, p1.y - control.y)
  const steps = Math.max(2, Math.ceil(approxLength / STAMP_STEP_PX))
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const point = quadraticPoint(p0, control, p1, t)
    wipeFog(layer, point.x, point.y)
  }
}

/** Simple moving average over the last few raw positions in `history` — filters per-frame landmark jitter. Shared by the draw path and the cursor dot below, each with their own history array so resetting one (e.g. on Shift release) never affects the other. */
function computeMovingAverage(history, rawPoint) {
  history.push(rawPoint)
  if (history.length > POSITION_AVERAGE_WINDOW) history.shift()

  const sum = history.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
  return { x: sum.x / history.length, y: sum.y / history.length }
}

function averagePosition(rawPoint) {
  return computeMovingAverage(rawPositionHistory, rawPoint)
}

function handleDraw(rawPoint) {
  const layer = getActiveLayer()
  if (!layer) return

  const point = averagePosition(rawPoint)

  if (!prevPoint) {
    wipeFog(layer, point.x, point.y)
    prevPoint = point
    prevMidpoint = point
    return
  }

  const midpoint = { x: (prevPoint.x + point.x) / 2, y: (prevPoint.y + point.y) / 2 }
  stampQuadCurve(layer, prevMidpoint, prevPoint, midpoint)

  prevPoint = point
  prevMidpoint = midpoint
}

function handlePalmErase(point, now) {
  if (now - lastPalmDaubTime < PALM_DAUB_INTERVAL_MS) return
  lastPalmDaubTime = now

  const layer = getActiveLayer()
  if (!layer) return
  wipeFog(layer, point.x, point.y, PALM_DAUB_RADIUS)
}

function resetDrawTracking() {
  prevPoint = null
  prevMidpoint = null
  rawPositionHistory = []
}

function ensureCursorDot() {
  if (cursorDotEl) return cursorDotEl
  const root = document.getElementById('app')
  if (!root) return null

  const dot = document.createElement('div')
  // z-[9] — above the fog canvas (z-[5]) and every scene's foreground art
  // (z-[8]), below the HUD (z-10) since it's not a control. pointer-events
  // disabled: purely an indicator, must never intercept clicks/drags meant
  // for whatever's underneath (e.g. Night's bubble-pop hit-testing).
  dot.className = 'fixed z-[9] hidden rounded-full pointer-events-none'
  dot.style.transform = 'translate(-50%, -50%)' // (left, top) below is the dot's CENTER, not its corner
  root.appendChild(dot)
  cursorDotEl = dot
  return dot
}

function hideCursorDot() {
  if (cursorDotEl) cursorDotEl.classList.add('hidden')
  cursorPositionHistory = [] // don't let a stale average bias where the dot jumps to when the hand reappears
}

function showCursorDot(point, active) {
  const dot = ensureCursorDot()
  if (!dot) return
  dot.classList.remove('hidden')
  dot.style.left = `${point.x}px`
  dot.style.top = `${point.y}px`
  const size = active ? CURSOR_DOT_ACTIVE_SIZE_PX : CURSOR_DOT_SIZE_PX
  dot.style.width = `${size}px`
  dot.style.height = `${size}px`
  dot.style.background = CURSOR_DOT_COLOR
  dot.style.boxShadow = active ? CURSOR_DOT_ACTIVE_GLOW : 'none'
}

// Shows/moves the fingertip cursor dot whenever a hand is detected AND the
// active scene actually has a fog layer to draw on (reusing getActiveLayer
// — the exact same check handleDraw/handlePalmErase already gate on — so
// the dot only appears where Shift+draw is a real, working interaction;
// Night has no fog layer, so it stays hidden there). Independent of
// shiftHeld/ctrlHeld entirely — this runs before that gating below, so the
// dot tracks the fingertip even with no modifier held.
function updateCursorDot(landmarks) {
  const layer = getActiveLayer()
  if (!layer || !landmarks) {
    hideCursorDot()
    return
  }

  const indexTip = landmarks[INDEX_TIP]
  if (!indexTip) {
    hideCursorDot()
    return
  }

  // Same landmark-8-to-canvas conversion and the same light moving-average
  // smoothing technique as the draw path (computeMovingAverage/
  // POSITION_AVERAGE_WINDOW above) — a separate history array so this never
  // shares/resets state with the actual draw-curve tracking.
  const point = computeMovingAverage(cursorPositionHistory, toCanvasPoint(indexTip))
  showCursorDot(point, shiftHeld)
}

function onResults(results) {
  const landmarks = results.multiHandLandmarks && results.multiHandLandmarks[0]

  updateCursorDot(landmarks)

  // No hand, or neither modifier held: do nothing — no stray marks, no error.
  if (!landmarks || (!shiftHeld && !ctrlHeld)) {
    resetDrawTracking()
    return
  }

  const { indexTip, palmCenter } = computeHandPoints(landmarks)

  if (shiftHeld) {
    // Landmark 8 is always present when MediaPipe Hands reports a hand at
    // all (it returns all 21 points together, never a partial set), but
    // guard explicitly anyway: treat an unresolved fingertip as "no hand"
    // for this frame rather than ever falling back to another landmark.
    if (!indexTip) {
      resetDrawTracking()
      return
    }
    handleDraw(toCanvasPoint(indexTip))
  } else if (ctrlHeld) {
    resetDrawTracking()
    handlePalmErase(toCanvasPoint(palmCenter), performance.now())
  }
}

function handleKeyDown(event) {
  if (event.key === 'Shift') {
    if (!shiftHeld) resetDrawTracking() // don't connect to wherever the hand was before Shift was pressed
    shiftHeld = true
  } else if (event.key === 'Control') {
    ctrlHeld = true
  }
}

function handleKeyUp(event) {
  if (event.key === 'Shift') {
    shiftHeld = false
    resetDrawTracking()
  } else if (event.key === 'Control') {
    ctrlHeld = false
  }
}

export async function initHandTracking() {
  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleKeyUp)

  if (typeof window.Hands === 'undefined') {
    console.warn('[handTracking] unavailable: MediaPipe Hands script failed to load')
    return
  }

  try {
    await requestWebcam()

    hands = new window.Hands({ locateFile: (file) => MODEL_BASE_URL + file })
    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 0,
      minDetectionConfidence: 0.6,
      minTrackingConfidence: 0.5,
    })
    hands.onResults(onResults)

    onFrame(async (videoEl) => {
      frameCounter++
      if (frameCounter % PROCESS_EVERY_N_FRAMES !== 0) return
      await hands.send({ image: videoEl })
    })
  } catch (error) {
    console.warn('[handTracking] unavailable:', error)
    // Mouse/touch/keyboard wiping in fog.js is entirely independent of this
    // module, so no further fallback wiring is needed here.
  }
}
