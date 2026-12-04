import { describe, expect, it } from 'vitest'
import { type JobRow, liveOwnJobCount } from '../src/client/jobs.ts'

const job = (overrides: Partial<JobRow> = {}): JobRow => ({
  owner: 'session-a',
  status: 'running',
  ...overrides,
})

describe('liveOwnJobCount', () => {
  it('counts only this session running and stopping jobs', () => {
    expect(
      liveOwnJobCount(
        [
          job(),
          job({ status: 'stopping' }),
          job({ status: 'completed' }),
          job({ status: 'killed' }),
          job({ status: 'failed' }),
          job({ owner: 'session-b' }),
          job({ owner: undefined }),
        ],
        'session-a',
      ),
    ).toBe(2)
  })

  it('returns zero without a roster, a session, or an owned job', () => {
    expect(liveOwnJobCount(undefined, 'session-a')).toBe(0)
    expect(liveOwnJobCount([], 'session-a')).toBe(0)
    expect(liveOwnJobCount([job()], undefined)).toBe(0)
    expect(liveOwnJobCount([job({ owner: 'session-b' })], 'session-a')).toBe(0)
    expect(liveOwnJobCount([job({ owner: undefined })], 'session-a')).toBe(0)
    expect(liveOwnJobCount([job({ status: 'completed' })], 'session-a')).toBe(0)
  })
})
