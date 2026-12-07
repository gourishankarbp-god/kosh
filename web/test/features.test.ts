import { describe, expect, it, afterEach } from 'vitest'
import { money, compact, setAmountsHidden, MASKED } from '../src/logic'

describe('privacy mode', () => {
  afterEach(() => setAmountsHidden(false))
  it('masks every displayed amount but not raw values', () => {
    setAmountsHidden(true)
    expect(money(12345678)).toBe(MASKED); expect(compact(250000000)).toBe(MASKED)
    expect(money(12345678, { raw: true })).toBe('₹1,23,456.78')
    setAmountsHidden(false)
    expect(money(12345678)).toBe('₹1,23,456.78')
  })
})
