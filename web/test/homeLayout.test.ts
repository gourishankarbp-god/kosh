// Same cases as app/src/test/java/com/prash/kosh/engine/HomeLayoutTest.kt.
import { describe, expect, it } from 'vitest'
import { moveLayout, parseLayout, serializeLayout, toggleLayout } from '../src/homeLayout'

const known = ['a', 'b', 'c', 'd']
describe('home layout', () => {
  it('empty gives the default order, all visible', () => {
    expect(parseLayout(null, known)).toEqual(known.map(id => ({ id, visible: true })))
    expect(parseLayout('', known)).toEqual(known.map(id => ({ id, visible: true })))
  })
  it('saved order, hidden, unknown and new widgets', () => {
    expect(parseLayout('c, -a,b,x,-b', known)).toEqual([{ id: 'c', visible: true }, { id: 'a', visible: false }, { id: 'b', visible: true }, { id: 'd', visible: true }])
  })
  it('round trip, move and toggle', () => {
    const l = parseLayout('c,-a,b', known)
    expect(serializeLayout(l)).toBe('c,-a,b,d')
    expect(serializeLayout(moveLayout(l, 1, -1))).toBe('-a,c,b,d')
    expect(serializeLayout(moveLayout(l, 0, -1))).toBe('c,-a,b,d')
    expect(serializeLayout(moveLayout(l, 0, 10))).toBe('-a,b,d,c')
    expect(serializeLayout(toggleLayout(l, 'a'))).toBe('c,a,b,d')
    expect(parseLayout(serializeLayout(l), known)).toEqual(l)
  })
})
