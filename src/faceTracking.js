import { requestWebcam, onFrame, getVideoElement } from './webcam.js'
import { BODY_FONT } from './fonts.js'

// MediaPipe Face Mesh landmark indices (468-point model) used for mouth tracking.
// Inner lip top/bottom are most sensitive to opening; outer corners are only
// used for a stable center-point estimate now, not a width measurement.
const MOUTH_TOP_INNER = 13
const MOUTH_BOTTOM_INNER = 14
const MOUTH_LEFT_CORNER = 61
const MOUTH_RIGHT_CORNER = 291
const FACE_LEFT_EDGE = 234
const FACE_RIGHT_EDGE = 454

// Simple "mouth open" trigger: vertical opening (normalized by face width,
// so it's scale-invariant across distance from camera) past this threshold
// counts as open — no shape/roundness requirement. Tuned so a deliberate
// "ahh"/yawn-ish open reliably triggers while closed or barely-parted
// resting lips (including normal talking micro-movements) don't. Nudge this
// with the DEBUG_MOUTH_METRICS readout below (flip it to true locally) if
// it's off in practice.
const MOUTH_OPEN_THRESHOLD = 0.06 // vertical opening / face width

// Simple temporal smoothing so single-frame landmark jitter can't flip state.
const STATE_CHANGE_FRAMES = 3

// Process every captured camera frame — mouth/origin tracking needs to feel
// immediate, and at this camera resolution the inference cost stays modest
// enough to keep up. Raise this again if profiling shows it's needed.
const PROCESS_EVERY_N_FRAMES = 1

const MODEL_BASE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/'
const CAMERA_WIDTH = 320
const CAMERA_HEIGHT = 240
const RESULT_CHECK_DELAY_MS = 1500

// Landmark dot overlay is a debugging aid, not part of the user-facing
// preview — it obscures the mouth shape it's meant to help verify. Flip
// this to true locally to bring it back while tuning detection thresholds.
const DEBUG_LANDMARKS = false

// Live on-screen readout of the raw width/height/ratio numbers and each
// threshold's pass/fail, updated every frame — a tuning aid for
// MOUTH_OPEN_THRESHOLD above, not part of the user-facing HUD. Off by
// default; flip to true locally to bring it back while tuning.
const DEBUG_MOUTH_METRICS = false

const listeners = new Set()
let isBreathing = false
let consecutiveOpen = 0
let consecutiveClosed = 0
let lastOpenness = 0
let lastMouthPosition = null // normalized [0,1] image-space, updated every frame a face is seen

let toggleButtonEl = null
let previewCanvas = null
let previewCtx = null
let statusMessageEl = null
let previewVisible = true
let mouthMetricsEl = null

let faceMesh = null
let frameCounter = 0
let firstResultReceived = false

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function computeMouthState(landmarks) {
  const top = landmarks[MOUTH_TOP_INNER]
  const bottom = landmarks[MOUTH_BOTTOM_INNER]
  const left = landmarks[MOUTH_LEFT_CORNER]
  const right = landmarks[MOUTH_RIGHT_CORNER]
  const faceLeft = landmarks[FACE_LEFT_EDGE]
  const faceRight = landmarks[FACE_RIGHT_EDGE]

  const verticalOpening = dist(top, bottom)
  const faceWidth = dist(faceLeft, faceRight)

  if (faceWidth < 1e-6) {
    return { isOpen: false, opennessRatio: 0, center: { x: 0.5, y: 0.5 } }
  }

  const opennessRatio = verticalOpening / faceWidth
  const isOpen = opennessRatio >= MOUTH_OPEN_THRESHOLD

  const center = {
    x: (top.x + bottom.x + left.x + right.x) / 4,
    y: (top.y + bottom.y + left.y + right.y) / 4,
  }

  return { isOpen, opennessRatio, center }
}

/**
 * Returns the last-seen mouth center in normalized [0,1] image-space
 * coordinates (not mirrored), or null if no face is currently tracked.
 * Callers that mirror the feed for selfie-view display need to flip x
 * themselves: canvasX = (1 - pos.x) * canvasWidth.
 */
export function getMouthPosition() {
  return lastMouthPosition
}

function notifyListeners(value) {
  for (const callback of listeners) callback(value)
}

/** Subscribe to breath state changes. Returns an unsubscribe function. */
export function onBreathStateChange(callback) {
  listeners.add(callback)
  return () => listeners.delete(callback)
}

function updateBreathState(isOpenNow) {
  if (isOpenNow) {
    consecutiveOpen++
    consecutiveClosed = 0
  } else {
    consecutiveClosed++
    consecutiveOpen = 0
  }

  if (!isBreathing && consecutiveOpen >= STATE_CHANGE_FRAMES) {
    isBreathing = true
    notifyListeners(true)
  } else if (isBreathing && consecutiveClosed >= STATE_CHANGE_FRAMES) {
    isBreathing = false
    notifyListeners(false)
  }
}

function drawPreview(results) {
  if (!previewVisible || !previewCtx) return

  const videoEl = getVideoElement()
  const w = previewCanvas.width
  const h = previewCanvas.height

  previewCtx.save()
  previewCtx.clearRect(0, 0, w, h)
  // Mirror horizontally for a natural "selfie" view.
  previewCtx.translate(w, 0)
  previewCtx.scale(-1, 1)
  previewCtx.drawImage(videoEl, 0, 0, w, h)
  previewCtx.restore()

  if (DEBUG_LANDMARKS) {
    const landmarks = results.multiFaceLandmarks && results.multiFaceLandmarks[0]
    if (landmarks) {
      previewCtx.fillStyle = isBreathing ? '#4ade80' : '#f87171'
      for (const index of [MOUTH_TOP_INNER, MOUTH_BOTTOM_INNER, MOUTH_LEFT_CORNER, MOUTH_RIGHT_CORNER]) {
        const point = landmarks[index]
        const x = (1 - point.x) * w // mirrored to match the flipped video
        const y = point.y * h
        previewCtx.beginPath()
        previewCtx.arc(x, y, 3, 0, Math.PI * 2)
        previewCtx.fill()
      }
    }
  }

  previewCtx.fillStyle = 'white'
  previewCtx.font = '10px monospace'
  previewCtx.fillText(`opening ${lastOpenness.toFixed(3)} ${isBreathing ? 'OPEN' : ''}`, 4, h - 6)
}

function updateMouthMetricsOverlay(state) {
  if (!DEBUG_MOUTH_METRICS || !mouthMetricsEl) return

  if (!state) {
    mouthMetricsEl.textContent = 'mouth metrics: no face detected'
    return
  }

  const mark = state.isOpen ? '✓' : '✗'
  mouthMetricsEl.textContent =
    `opening ${state.opennessRatio.toFixed(3)} (≥${MOUTH_OPEN_THRESHOLD}) ${mark} | BREATH ${state.isOpen ? 'YES' : 'no'}`
}

function onResults(results) {
  firstResultReceived = true

  const landmarks = results.multiFaceLandmarks && results.multiFaceLandmarks[0]
  let isOpenNow = false

  if (landmarks) {
    const state = computeMouthState(landmarks)
    lastOpenness = state.opennessRatio
    isOpenNow = state.isOpen
    lastMouthPosition = state.center
    updateMouthMetricsOverlay(state)
  } else {
    lastMouthPosition = null
    updateMouthMetricsOverlay(null)
  }

  updateBreathState(isOpenNow)
  drawPreview(results)
}

function showStatusMessage(text) {
  if (!statusMessageEl) return
  statusMessageEl.textContent = text
  statusMessageEl.classList.remove('hidden')
}

function hideStatusMessage() {
  if (statusMessageEl) statusMessageEl.classList.add('hidden')
}

function markUnavailable(reason) {
  console.warn('[faceTracking] unavailable:', reason)
  showStatusMessage('webcam unavailable — hold B to breathe instead')
  if (toggleButtonEl) {
    toggleButtonEl.disabled = true
    toggleButtonEl.textContent = 'webcam preview: unavailable'
    toggleButtonEl.classList.add('cursor-not-allowed', 'opacity-40')
  }
}

function togglePreview() {
  previewVisible = !previewVisible
  toggleButtonEl.textContent = previewVisible ? 'hide preview' : 'show preview'
  previewCanvas.classList.toggle('hidden', !previewVisible)
}

function buildUI() {
  const root = document.getElementById('app')
  if (!root) return

  // Fully independent fixed positioning, top-right corner — must never
  // share a container or be positioned relative to the Instructions button
  // (instructions.js), so toggling this on/off can't move Instructions.
  previewCanvas = document.createElement('canvas')
  previewCanvas.width = CAMERA_WIDTH / 2
  previewCanvas.height = CAMERA_HEIGHT / 2
  previewCanvas.className = 'fixed top-4 right-4 z-10 rounded border border-white/20'
  if (!previewVisible) previewCanvas.classList.add('hidden')
  previewCtx = previewCanvas.getContext('2d')

  // A quiet text link — not a prominent pill — sitting just below the
  // preview canvas (independent of it, same corner).
  toggleButtonEl = document.createElement('button')
  toggleButtonEl.type = 'button'
  toggleButtonEl.textContent = previewVisible ? 'hide preview' : 'show preview'
  toggleButtonEl.className =
    'fixed top-36 right-4 z-10 cursor-pointer select-none border-0 bg-transparent p-0 text-[11px] tracking-wide text-white/40 transition-colors hover:text-white/80'
  toggleButtonEl.style.fontFamily = BODY_FONT
  toggleButtonEl.addEventListener('click', togglePreview)

  statusMessageEl = document.createElement('div')
  statusMessageEl.className =
    'fixed bottom-4 left-4 z-10 hidden select-none rounded bg-black/50 px-3 py-1.5 text-xs text-white/80'
  statusMessageEl.style.fontFamily = BODY_FONT

  root.appendChild(previewCanvas)
  root.appendChild(toggleButtonEl)
  root.appendChild(statusMessageEl)

  if (DEBUG_MOUTH_METRICS) {
    mouthMetricsEl = document.createElement('div')
    mouthMetricsEl.textContent = 'mouth metrics: waiting for face...'
    mouthMetricsEl.className =
      'fixed bottom-4 right-4 z-10 select-none rounded bg-black/50 px-3 py-1.5 font-mono text-xs text-white/80'
    root.appendChild(mouthMetricsEl)
  }
}

export async function initFaceTracking() {
  buildUI()

  if (typeof window.FaceMesh === 'undefined') {
    markUnavailable('MediaPipe FaceMesh script failed to load')
    return
  }

  try {
    await requestWebcam()

    faceMesh = new window.FaceMesh({ locateFile: (file) => MODEL_BASE_URL + file })
    faceMesh.setOptions({
      maxNumFaces: 1,
      refineLandmarks: false,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
    faceMesh.onResults(onResults)

    onFrame(async (videoEl) => {
      frameCounter++
      if (frameCounter % PROCESS_EVERY_N_FRAMES !== 0) return
      await faceMesh.send({ image: videoEl })
    })

    // Belt-and-suspenders: confirm we're actually receiving results, not
    // just that the camera nominally started.
    await new Promise((resolve) => setTimeout(resolve, RESULT_CHECK_DELAY_MS))
    if (!firstResultReceived) throw new Error('no face tracking results received')

    hideStatusMessage()
  } catch (error) {
    markUnavailable(error)
  }
}
