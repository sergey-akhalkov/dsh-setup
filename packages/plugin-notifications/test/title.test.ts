import { describe, expect, it } from 'vitest'
import { createTitleTrace } from '../src/client/title.ts'

describe('title trace', () => {
  it('prefixes the host title with the trace count', () => {
    const doc = { title: 'Session — DeepSeek Harness' }
    const trace = createTitleTrace(doc)
    trace.update(1)
    expect(doc.title).toBe('(1) Session — DeepSeek Harness')
    trace.update(2)
    expect(doc.title).toBe('(2) Session — DeepSeek Harness')
  })

  it('reapplies the trace after a host rewrite and keeps the newest title when cleared', () => {
    const doc = { title: 'Session — DeepSeek Harness' }
    const trace = createTitleTrace(doc)
    trace.update(1)
    doc.title = 'Settings — DeepSeek Harness'
    trace.sync()
    expect(doc.title).toBe('(1) Settings — DeepSeek Harness')
    trace.update(0)
    expect(doc.title).toBe('Settings — DeepSeek Harness')
  })

  it('keeps the host title when there is no trace', () => {
    const doc = { title: 'Session — DeepSeek Harness' }
    const trace = createTitleTrace(doc)
    trace.update(0)
    expect(doc.title).toBe('Session — DeepSeek Harness')
    doc.title = 'Other — DeepSeek Harness'
    trace.sync()
    expect(doc.title).toBe('Other — DeepSeek Harness')
  })

  it('is a no-op without a document', () => {
    const trace = createTitleTrace(undefined)
    expect(() => trace.update(3)).not.toThrow()
    expect(trace.current()).toBe('')
  })
})
