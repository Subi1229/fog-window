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

let rawPositionHistory = [] // last few RAW (pre-average) fingertip positions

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

/** Simple moving average over the last few raw positions — filters per-frame landmark jitter before curve fitting. */
function averagePosition(rawPoint) {
  rawPositionHistory.push(rawPoint)
  if (rawPositionHistory.length > POSITION_AVERAGE_WINDOW) rawPositionHistory.shift()

  const sum = rawPositionHistory.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
  return { x: sum.x / rawPositionHistory.length, y: sum.y / rawPositionHistory.length }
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

function onResults(results) {
  const landmarks = results.multiHandLandmarks && results.multiHandLandmarks[0]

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
