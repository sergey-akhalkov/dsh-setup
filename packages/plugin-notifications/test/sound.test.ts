import { describe, expect, it } from 'vitest'
import { type AudioContextLike, createSound } from '../src/client/sound.ts'

class FakeOscillator {
  readonly frequency = { value: 0 }
  type = ''
  started = false
  stopped = false
  connect(): void {}
  start(): void {
    this.started = true
  }
  stop(): void {
    this.stopped = true
  }
}

class FakeGain {
  readonly gain = {
    value: 0,
    setValueAtTime: (): void => undefined,
    linearRampToValueAtTime: (): void => undefined,
  }
  connect(): void {}
}

class FakeAudioContext implements AudioContextLike {
  static last: FakeAudioContext | undefined
  state = 'suspended'
  currentTime = 1
  destination = {}
  readonly oscillators: FakeOscillator[] = []
  constructor() {
    FakeAudioContext.last = this
  }
  async resume(): Promise<void> {
    this.state = 'running'
  }
  createOscillator(): FakeOscillator {
    const oscillator = new FakeOscillator()
    this.oscillators.push(oscillator)
    return oscillator
  }
  createGain(): FakeGain {
    return new FakeGain()
  }
}

class FailingAudioContext implements AudioContextLike {
  state = 'suspended'
  currentTime = 0
  destination = {}
  resume(): Promise<void> {
    return Promise.reject(new Error('blocked'))
  }
  createOscillator(): never {
    throw new Error('no audio')
  }
  createGain(): never {
    throw new Error('no audio')
  }
}

function context(): FakeAudioContext {
  FakeAudioContext.last = undefined
  return new FakeAudioContext()
}

describe('sound channel', () => {
  it('is unavailable without WebAudio and never throws', () => {
    const sound = createSound({})
    expect(sound.available).toBe(false)
    expect(sound.unlocked()).toBe(false)
    expect(() => sound.unlock()).not.toThrow()
    expect(() => sound.play()).not.toThrow()
  })

  it('stays silent before the first gesture unlocks the context', () => {
    const page = context()
    const sound = createSound({ AudioContext: FakeAudioContext })
    expect(sound.unlocked()).toBe(false)
    sound.play()
    expect(page.oscillators).toHaveLength(0)
  })

  it('plays a two-tone cue after the unlock gesture', () => {
    context()
    const sound = createSound({ AudioContext: FakeAudioContext })
    sound.unlock()
    const page = FakeAudioContext.last
    expect(sound.unlocked()).toBe(true)
    sound.play()
    expect(page?.oscillators).toHaveLength(2)
    expect(page?.oscillators.every((oscillator) => oscillator.started)).toBe(true)
  })

  it('degrades without throwing when the context refuses to start', () => {
    const sound = createSound({ AudioContext: FailingAudioContext })
    expect(() => sound.unlock()).not.toThrow()
    expect(() => sound.play()).not.toThrow()
  })
})
