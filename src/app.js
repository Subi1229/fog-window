import './styles.css'
import { initFaceTracking, onBreathStateChange, getMouthPosition } from './faceTracking.js'
import { initHandTracking } from './handTracking.js'
import { initScenes } from './scenes.js'
import { initFog, setActiveScene, startBreathing, stopBreathing } from './fog.js'
import { initAudio, switchSceneSound, switchSceneMusic } from './audio.js'
import { startNightBubbles, stopNightBubbles } from './scenes/nightClearSky.js'
import { createHudTitleBlock, createCreditLine } from './hud.js'
import { initInstructions } from './instructions.js'

// Matches scenes.js's SCENES array order (Night, Rainy, Snowy) and
// fog.js's own FOG_DISABLED_SCENE_INDEX — Night has no fog canvas, mouth-
// open there spawns bubbles instead (see startNightBubbles/stopNightBubbles).
const NIGHT_SCENE_INDEX = 0

const SCENE_SUBTITLES = {
  [NIGHT_SCENE_INDEX]: 'Breathe to blow the bubbles',
}

let activeSceneIndex = 0

function mouthOrigin() {
  const pos = getMouthPosition()
  if (!pos) return null
  // Mirror x to match the selfie-view feed shown in the webcam preview.
  return { x: (1 - pos.x) * window.innerWidth, y: pos.y * window.innerHeight }
}

function main() {
  initFog()
  initInstructions()

  const { musicMount, switcherMount, setSubtitle } = createHudTitleBlock()
  initAudio(musicMount)
  createCreditLine()

  initScenes((sceneIndex) => {
    activeSceneIndex = sceneIndex
    setActiveScene(sceneIndex)
    switchSceneMusic(sceneIndex)
    switchSceneSound(sceneIndex)
    setSubtitle(SCENE_SUBTITLES[sceneIndex])
  }, switcherMount)

  onBreathStateChange((isBreathing) => {
    // Night has no fog canvas — mouth-open there spawns bubbles instead of
    // growing fog. Every other scene keeps the original fog behavior,
    // completely untouched.
    if (activeSceneIndex === NIGHT_SCENE_INDEX) {
      if (isBreathing) startNightBubbles(mouthOrigin)
      else stopNightBubbles()
    } else if (isBreathing) {
      startBreathing(mouthOrigin)
    } else {
      stopBreathing()
    }
  })

  initFaceTracking()
  initHandTracking()
}

main()
