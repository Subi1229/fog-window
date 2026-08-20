// Shared webcam access for faceTracking.js and handTracking.js — both need
// MediaPipe Solutions fed from the SAME camera stream/video element rather
// than each independently calling getUserMedia (which would fight over the
// video element's srcObject and double up on camera access).

const CAMERA_WIDTH = 320
const CAMERA_HEIGHT = 240
const CAMERA_START_TIMEOUT_MS = 6000

let videoEl = null
let camera = null
let frameHandlers = []
let requestPromise = null

function buildVideoElement() {
  const el = document.createElement('video')
  el.autoplay = true
  el.playsInline = true
  el.muted = true
  el.className = 'hidden'
  document.getElementById('app')?.appendChild(el)
  return el
}

/** Registers a per-frame handler, called with the video element on every captured frame once the webcam is running. */
export function onFrame(handler) {
  frameHandlers.push(handler)
  return () => {
    frameHandlers = frameHandlers.filter((h) => h !== handler)
  }
}

export function getVideoElement() {
  return videoEl
}

/**
 * Requests webcam access and starts the shared frame loop. Idempotent and
 * safe to call from multiple modules — only the first call actually
 * acquires the camera; later calls reuse the same in-flight/resolved promise.
 */
export function requestWebcam() {
  if (requestPromise) return requestPromise

  requestPromise = (async () => {
    if (typeof window.Camera === 'undefined') {
      throw new Error('MediaPipe Camera Utils failed to load')
    }

    // Pre-flight permission ourselves. MediaPipe's Camera.start() calls
    // getUserMedia internally too, but on denial it fires its own
    // console.error + alert() before rejecting — not graceful. Requesting
    // (and immediately releasing) the stream here means that internal call
    // only ever runs once permission is already settled.
    const probeStream = await navigator.mediaDevices.getUserMedia({ video: true })
    probeStream.getTracks().forEach((track) => track.stop())

    videoEl = buildVideoElement()

    camera = new window.Camera(videoEl, {
      onFrame: async () => {
        for (const handler of frameHandlers) {
          await handler(videoEl)
        }
      },
      width: CAMERA_WIDTH,
      height: CAMERA_HEIGHT,
    })

    const startResult = camera.start()
    const startPromise = startResult && typeof startResult.then === 'function' ? startResult : Promise.resolve()
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('camera start timed out')), CAMERA_START_TIMEOUT_MS),
    )
    await Promise.race([startPromise, timeoutPromise])

    return videoEl
  })()

  return requestPromise
}
