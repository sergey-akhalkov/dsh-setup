/**
 * The synthesized two-tone cue. The audio context is created and resumed on the
 * first user gesture; before that the channel is unavailable and every other
 * channel carries the signal. A missing WebAudio interface drops only this
 * channel.
 */

interface AudioParamLike {
  value: number
  setValueAtTime?(value: number, time: number): void
  linearRampToValueAtTime?(value: number, time: number): void
}

interface AudioNodeLike {
  connect(target: unknown): void
}

interface OscillatorLike extends AudioNodeLike {
  readonly frequency: AudioParamLike
  type: string
  start(time: number): void
  stop(time: number): void
}

interface GainLike extends AudioNodeLike {
  readonly gain: AudioParamLike
}

/** The minimum AudioContext surface the two tones use. */
export interface AudioContextLike {
  readonly state?: string
  readonly currentTime: number
  readonly destination: unknown
  resume?(): Promise<void> | void
  createOscillator(): OscillatorLike
  createGain(): GainLike
}

/** The different constructor names browsers expose. */
export interface SoundScope {
  AudioContext?: new () => AudioContextLike
  webkitAudioContext?: new () => AudioContextLike
}

/** The sound channel. */
export interface Sound {
  readonly available: boolean
  unlocked(): boolean
  /** Called from the first pointer or key gesture. */
  unlock(): void
  play(): void
}

const SILENT: Sound = {
  available: false,
  unlocked: () => false,
  unlock: () => undefined,
  play: () => undefined,
}

/** Build the sound channel over the page's WebAudio implementation. */
export function createSound(scope?: SoundScope): Sound {
  const Constructor = scope?.AudioContext ?? scope?.webkitAudioContext
  if (Constructor === undefined) return SILENT
  let context: AudioContextLike | undefined
  let ready = false
  const settle = (): void => {
    if (context?.state === 'running') ready = true
  }
  const tone = (frequency: number, start: number, duration: number): void => {
    if (context === undefined) return
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime?.(0.0001, start)
    gain.gain.linearRampToValueAtTime?.(0.12, start + 0.02)
    gain.gain.linearRampToValueAtTime?.(0.0001, start + duration)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start(start)
    oscillator.stop(start + duration + 0.01)
  }
  return {
    available: true,
    unlocked: () => ready,
    unlock() {
      try {
        context ??= new Constructor()
        settle()
        if (ready) return
        const resumed = context.resume?.()
        if (resumed !== undefined) {
          void Promise.resolve(resumed).then(settle, () => undefined)
        }
        settle()
      } catch {
        ready = false
      }
    },
    play() {
      if (!ready || context === undefined) return
      try {
        const start = context.currentTime
        tone(660, start, 0.12)
        tone(880, start + 0.16, 0.14)
      } catch {
        // A refused audio context leaves the other channels in charge.
      }
    },
  }
}
