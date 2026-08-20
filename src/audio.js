import { ICON_MUSIC_ON, ICON_SOUND_ON, ICON_MUTED } from './icons.js'
import { BODY_FONT } from './fonts.js'

// Two fully independent audio channels, BOTH per-scene: swapped with a
// fade whenever the active scene changes, using the exact same
// stop-then-reassign / clamped-fade-in pattern (see switchSceneSound and
// switchSceneMusic below, and fadeVolume which both share).
//   Track 1 — MUSIC: per-scene background music (e.g. night.mp3 for Night).
//   Track 2 — SOUND: per-scene environmental soundscape (e.g. rain for the
//             Rain scene).
// Neither channel's mute state, playback, or scene transitions ever touch
// the other. Both use a SINGLE reused <audio> element each — src is swapped
// on scene change rather than creating a new Audio() per scene, so
// switching scenes repeatedly never stacks up duplicate playing instances.

// NOTE: the actual filename in public/assets/audio/music/ is "snow.mp3",
// not "snowy.mp3" — SCENE_SOUND_SRC's Snowy entry below uses "snowy.mp3"
// (matching public/assets/audio/sound/), so the two directories are NOT
// named consistently with each other. Using the real on-disk filename here.
const SCENE_MUSIC_SRC = {
  0: '/assets/audio/music/night.mp3',
  1: '/assets/audio/music/rainy.mp3',
  2: '/assets/audio/music/snow.mp3',
}
const SCENE_SOUND_SRC = {
  0: '/assets/audio/sound/night.mp3',
  1: '/assets/audio/sound/rainy.mp3',
  2: '/assets/audio/sound/snowy.mp3',
}

const FADE_MS = 700

let musicEl = null
let soundEl = null

let musicMuted = false // logical desired state, toggled by the UI button
let soundMuted = false

// Browsers block unmuted autoplay before any user gesture. Both tracks
// start muted-but-already-playing (muted autoplay is universally allowed),
// and get unmuted (per the logical *Muted state above) on the first click
// or keypress anywhere on the page.
let audioUnlocked = false

let currentMusicSceneIndex = null
let currentSoundSceneIndex = null
// Per-element fade RAF ids (not a single shared variable) — Music and Sound
// each run their own independent fade, and must be independently
// cancellable without one channel's switch clobbering the other's in-flight
// fade.
const fadeRAFByEl = new WeakMap()

let musicButtonEl = null
let soundButtonEl = null
let musicIconEl = null
let musicLabelEl = null
let soundIconEl = null
let soundLabelEl = null

function createAudioElement(src) {
  const el = new Audio()
  el.loop = true
  el.preload = 'auto'
  el.volume = 1
  el.muted = true // stays true until unlockAudio() runs
  el.addEventListener('error', () => {
    if (!el.src) return // no source assigned yet — not a real load failure
    console.warn(`[audio] failed to load "${el.src}" — check the asset path/file exists`)
    // [AUDIO DEBUG] point 7 — el.error carries the actual MediaError code
    // (1=ABORTED, 2=NETWORK, 3=DECODE, 4=SRC_NOT_SUPPORTED), which the
    // play() promise rejection alone doesn't always surface.
    console.log('[AUDIO DEBUG] error event fired — el.error:', el.error, 'code:', el.error && el.error.code, 'src:', el.src)
  })
  if (src) el.src = src
  return el
}

// `onStarted` fires only once playback has ACTUALLY begun (the play()
// promise resolved) — never assumed just because play() was called. This
// matters specifically for the fade-in below: fading volume up while
// play() is still pending/blocked does nothing audible, and if that first
// attempt never gets retried with the SAME onStarted logic, volume can end
// up permanently stuck at 0 even once playback does eventually start (this
// was a real bug — see unlockAudio()'s retry, which now also re-supplies
// the fade-in callback rather than only calling tryPlay bare).
function tryPlay(el, onStarted) {
  if (!el) return

  // [AUDIO DEBUG] point 4 — state right before calling .play().
  console.log('[AUDIO DEBUG] tryPlay() about to call .play() — muted:', el.muted, 'volume:', el.volume, 'paused:', el.paused, 'src:', el.src)

  const playPromise = el.play()
  if (playPromise && typeof playPromise.then === 'function') {
    playPromise
      .then(() => {
        // [AUDIO DEBUG] point 5 — confirmed successful play() resolution.
        console.log('[AUDIO DEBUG] play() resolved successfully — paused:', el.paused, 'currentTime (t=0):', el.currentTime)
        setTimeout(() => {
          console.log('[AUDIO DEBUG] play() follow-up check 1s later — paused:', el.paused, 'currentTime (t=1s):', el.currentTime, '(should have advanced ~1 if actually playing)')
        }, 1000)
        if (onStarted) onStarted()
      })
      .catch((err) => {
        // Blocked (no gesture yet) or asset missing — surfaced so a real
        // blocker is visible instead of silently vanishing; unlockAudio()
        // retries once a gesture happens.
        console.warn('[audio] play() failed/blocked:', err && err.message ? err.message : err)
        // [AUDIO DEBUG] point 6 — full error object, not just .message.
        console.log('[AUDIO DEBUG] play() REJECTED — full error object:', err, 'name:', err && err.name, 'message:', err && err.message)
      })
  } else if (onStarted) {
    onStarted()
  }
}

function applyMusicMuteState() {
  if (!musicEl) return
  musicEl.muted = audioUnlocked ? musicMuted : true
  if (musicIconEl) musicIconEl.innerHTML = musicMuted ? ICON_MUTED : ICON_MUSIC_ON
  if (musicLabelEl) musicLabelEl.textContent = musicMuted ? 'Unmute Music' : 'Mute Music'
}

function applySoundMuteState() {
  if (!soundEl) return
  soundEl.muted = audioUnlocked ? soundMuted : true
  if (soundIconEl) soundIconEl.innerHTML = soundMuted ? ICON_MUTED : ICON_SOUND_ON
  if (soundLabelEl) soundLabelEl.textContent = soundMuted ? 'Unmute Sound' : 'Mute Sound'
}

function toggleMusic() {
  musicMuted = !musicMuted
  applyMusicMuteState()
}

function toggleSound() {
  soundMuted = !soundMuted
  applySoundMuteState()
}

function unlockAudio() {
  if (audioUnlocked) return
  audioUnlocked = true
  applyMusicMuteState()
  applySoundMuteState()
  // Re-attempt play in case the very first programmatic call was rejected
  // outright (some embedding contexts are stricter than plain autoplay).
  // Both retries also re-supply the fade-in callback (not just a bare
  // tryPlay) — otherwise, if the ORIGINAL play() from switchSceneMusic/
  // switchSceneSound was the one that got blocked, volume would stay at 0
  // forever even once this retry does succeed, since nothing would ever
  // fade it back up.
  if (musicEl && musicEl.src) {
    tryPlay(musicEl, () => fadeVolume(musicEl, 1, FADE_MS))
  }
  if (soundEl && soundEl.src) {
    tryPlay(soundEl, () => fadeVolume(soundEl, 1, FADE_MS))
  }
}

function cancelFade(el) {
  const rafId = fadeRAFByEl.get(el)
  if (rafId !== undefined) {
    cancelAnimationFrame(rafId)
    fadeRAFByEl.delete(el)
  }
}

function fadeVolume(el, target, durationMs, onComplete) {
  if (!el) {
    if (onComplete) onComplete()
    return
  }
  cancelFade(el)

  const start = el.volume
  const startTime = performance.now()

  function step(now) {
    // t was only ever clamped on the upper bound (Math.min(1, ...)), never
    // the lower — but the timestamp a requestAnimationFrame callback
    // receives is fixed at the START of that frame, which can predate the
    // performance.now() captured synchronously just above (if that capture
    // happened later within the same frame's script execution). On the very
    // first step this makes `now - startTime` slightly NEGATIVE, giving a
    // tiny negative t — and for a fade-in (start=0), volume = 0 + 1*t comes
    // out negative too. HTMLMediaElement.volume throws IndexSizeError for
    // any value outside [0, 1], which crashed this rAF loop entirely on
    // that very first frame, before the fade ever ran at all — leaving
    // volume stuck near whatever tiny (often negative-clamped-to-0-by-the-
    // throw) value it started at. Clamping BOTH bounds on t, and the final
    // assigned volume itself, makes an out-of-range assignment structurally
    // impossible regardless of how t was computed.
    const t = Math.max(0, Math.min(1, (now - startTime) / durationMs))
    el.volume = Math.max(0, Math.min(1, start + (target - start) * t))
    if (t < 1) {
      fadeRAFByEl.set(el, requestAnimationFrame(step))
    } else {
      fadeRAFByEl.delete(el)
      if (onComplete) onComplete()
    }
  }
  fadeRAFByEl.set(el, requestAnimationFrame(step))
}

/**
 * Switches Track 2's soundscape for the given scene index. The OUTGOING
 * scene's audio is stopped synchronously, immediately, before anything else
 * happens — not via an async fade-out whose completion callback swaps the
 * source later. That async fade-then-swap shape was the actual bug: if that
 * fade ever got interrupted (e.g. a rapid second scene switch cancelling
 * the in-flight fade's rAF loop) its `onComplete` — the callback that
 * actually swapped `.src` to the new scene — would simply never run,
 * leaving the OLD scene's audio playing indefinitely with nothing left to
 * replace it. Stopping first, synchronously, makes that failure mode
 * impossible: there is never a window where the outgoing audio is anything
 * other than fully paused before the incoming source is even assigned.
 * Scenes with no mapped sound are left stopped/silent. Track 1 (music) is
 * completely untouched by this — see switchSceneMusic, a fully separate
 * Audio element following the exact same pattern.
 */
export function switchSceneSound(sceneIndex) {
  if (currentSoundSceneIndex === sceneIndex) return
  currentSoundSceneIndex = sceneIndex
  const newSrc = SCENE_SOUND_SRC[sceneIndex] ?? null

  // [AUDIO DEBUG] points 1 and 8 — exact scene index and exact src string
  // about to be assigned, character for character (JSON.stringify makes
  // any stray whitespace/undefined visible that plain interpolation would hide).
  console.log('[AUDIO DEBUG] switchSceneSound() called — sceneIndex:', sceneIndex, 'resolved newSrc:', JSON.stringify(newSrc))

  // Cancel any in-flight fade so a stale callback from a previous switch can
  // never fire after this point and clobber whatever gets set up below.
  cancelFade(soundEl)

  if (!soundEl) return

  // Stop the outgoing scene's audio FIRST — fully, synchronously — before
  // touching anything about the new scene. There is only ever this one
  // reused element, so this guarantees no two scenes' audio can ever be
  // "current" on it at once, even for an instant.
  soundEl.pause()
  soundEl.currentTime = 0

  if (!newSrc) {
    // No ambient sound for this scene — stays stopped/silent.
    soundEl.removeAttribute('src')
    return
  }

  soundEl.src = newSrc
  // [AUDIO DEBUG] point 2 — the resolved .src after assignment (the browser
  // normalizes this to an absolute URL; confirms the path resolved as
  // expected rather than ending up undefined/malformed).
  console.log('[AUDIO DEBUG] soundEl.src after assignment:', JSON.stringify(soundEl.src))

  soundEl.load() // explicit reset/reload after changing src — not strictly required by spec, but avoids relying on the implicit resource-selection task timing right before an immediate play() call
  // [AUDIO DEBUG] point 3 — readyState/networkState right after load().
  // readyState: 0=HAVE_NOTHING 1=HAVE_METADATA 2=HAVE_CURRENT_DATA 3=HAVE_FUTURE_DATA 4=HAVE_ENOUGH_DATA
  // networkState: 0=NETWORK_EMPTY 1=NETWORK_IDLE 2=NETWORK_LOADING 3=NETWORK_NO_SOURCE
  console.log('[AUDIO DEBUG] after load() — readyState:', soundEl.readyState, 'networkState:', soundEl.networkState)

  soundEl.currentTime = 0
  soundEl.volume = 0
  // Always re-applied here so the Mute Sound button keeps controlling
  // whichever audio is now actually loaded, per the current logical
  // soundMuted state — never a stale reference to the previous scene's sound
  // (there's only ever this one element, but the mute/volume state on it
  // must still be explicitly reset for the newly-assigned source).
  applySoundMuteState()
  // Fade-in only starts once play() is CONFIRMED to have actually begun
  // (see tryPlay's onStarted) — not fired unconditionally right after
  // calling play(). Firing it unconditionally was the actual silence bug:
  // if this play() attempt got blocked/rejected, volume would ramp to 1
  // anyway while nothing was audibly playing, and then just sit at 1
  // forever once playback eventually did start via unlockAudio's retry —
  // in the reverse failure case (volume set but never faded because THIS
  // callback never ran), it could just as easily stay silently at 0.
  // Gating the fade behind actual confirmed playback start removes that
  // ambiguity entirely.
  tryPlay(soundEl, () => fadeVolume(soundEl, 1, FADE_MS))
}

/**
 * Switches Track 1's background music for the given scene index. Mirrors
 * switchSceneSound exactly (same synchronous stop-then-reassign, same
 * clamped onStarted-gated fade-in via the shared fadeVolume) — see that
 * function's doc comment for the full rationale, identical here. Fully
 * independent musicEl/musicMuted state; Track 2 (sound) is untouched.
 */
export function switchSceneMusic(sceneIndex) {
  if (currentMusicSceneIndex === sceneIndex) return
  currentMusicSceneIndex = sceneIndex
  const newSrc = SCENE_MUSIC_SRC[sceneIndex] ?? null

  console.log('[AUDIO DEBUG] switchSceneMusic() called — sceneIndex:', sceneIndex, 'resolved newSrc:', JSON.stringify(newSrc))

  cancelFade(musicEl)

  if (!musicEl) return

  musicEl.pause()
  musicEl.currentTime = 0

  if (!newSrc) {
    // No mapped music for this scene — stays stopped/silent.
    musicEl.removeAttribute('src')
    return
  }

  musicEl.src = newSrc
  console.log('[AUDIO DEBUG] musicEl.src after assignment:', JSON.stringify(musicEl.src))

  musicEl.load()
  console.log('[AUDIO DEBUG] after load() — readyState:', musicEl.readyState, 'networkState:', musicEl.networkState)

  musicEl.currentTime = 0
  musicEl.volume = 0
  // Always re-applied here so the Mute Music button keeps controlling
  // whichever track is now actually loaded, per the current logical
  // musicMuted state.
  applyMusicMuteState()
  tryPlay(musicEl, () => fadeVolume(musicEl, 1, FADE_MS))
}

const HUD_BUTTON_CLASS =
  'flex items-center gap-2 cursor-pointer select-none rounded-full border-0 bg-black/30 text-xs tracking-wide text-white/70 backdrop-blur-sm transition-colors hover:bg-black/45 hover:text-white'

function buildIconButton(initialIconHtml, initialLabel, onClick) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = HUD_BUTTON_CLASS
  button.style.fontFamily = BODY_FONT
  // Inline style, not a px-*/py-* utility class: styles.css's `* { padding: 0 }`
  // reset is unlayered (a plain Vite-injected <style> tag), while Tailwind's
  // CDN engine wraps every utility class in `@layer utilities`. Per the CSS
  // cascade-layers spec, unlayered rules always beat layered ones regardless
  // of specificity — so a `py-2.5`/`px-4` class here would silently lose to
  // the unlayered reset. Inline style is outside any layer and always wins.
  button.style.padding = '10px 16px'
  button.addEventListener('click', onClick)

  const icon = document.createElement('span')
  icon.innerHTML = initialIconHtml
  icon.setAttribute('aria-hidden', 'true')

  const label = document.createElement('span')
  label.textContent = initialLabel

  button.appendChild(icon)
  button.appendChild(label)

  return { button, icon, label }
}

function buildUI(mount) {
  if (!mount) return

  // Music + Sound sit side by side, appended into the HUD title block's
  // musicMount (see hud.js) so they share its exact left edge and sit close
  // above the title instead of using a separately-positioned fixed row.
  const music = buildIconButton(ICON_MUSIC_ON, 'Mute Music', toggleMusic)
  musicButtonEl = music.button
  musicIconEl = music.icon
  musicLabelEl = music.label

  const sound = buildIconButton(ICON_SOUND_ON, 'Mute Sound', toggleSound)
  soundButtonEl = sound.button
  soundIconEl = sound.icon
  soundLabelEl = sound.label

  mount.appendChild(musicButtonEl)
  mount.appendChild(soundButtonEl)
}

export function initAudio(musicMount) {
  musicEl = createAudioElement(null) // src assigned per-scene by switchSceneMusic()
  soundEl = createAudioElement(null) // src assigned per-scene by switchSceneSound()

  buildUI(musicMount)

  // Capture phase specifically — NOT the default bubble phase. A bubble-
  // phase listener on `window` fires AFTER the actual clicked element's own
  // listener (e.g. a scene-switcher button's click handler, which calls
  // switchSceneSound synchronously). That ordering meant the very first
  // scene switch a user triggers would run applySoundMuteState() while
  // audioUnlocked was still false, forcing the newly-switched-to scene's
  // sound to start muted for that switch. Capture phase runs top-down
  // (window first) BEFORE the click reaches its target, so audioUnlocked
  // is guaranteed true before any click handler — including the very one
  // that triggers the first scene switch — ever runs.
  window.addEventListener('click', unlockAudio, { once: true, capture: true })
  window.addEventListener('keydown', unlockAudio, { once: true, capture: true })
}
