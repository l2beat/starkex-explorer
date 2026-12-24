import { expect } from 'earl'

import { getPageRange, getPages } from './TablePagination'

describe(getPages.name, () => {
  it('shows the pages around the current one', () => {
    expect(getPages(10, 20, 2)).toEqual({
      previous: 9,
      next: 11,
      display: [1, null, 8, 9, 10, 11, 12, null, 20],
    })
  })

  it('shows the first pages without a gap', () => {
    expect(getPages(1, 20, 2).display).toEqual([1, 2, 3, 4, 5, 6, 7, null, 20])
  })

  it('shows the last pages without a gap', () => {
    expect(getPages(20, 20, 2).display).toEqual([
      1,
      null,
      14,
      15,
      16,
      17,
      18,
      19,
      20,
    ])
  })

  it('shows the last pages for a page past the end', () => {
    expect(getPages(21, 20, 2).display).toEqual(getPages(20, 20, 2).display)
  })

  it('shows the same pages as walking over every page asked for', () => {
    const different: string[] = []
    for (const surroundingPages of [1, 2]) {
      for (let total = 1; total <= 40; total++) {
        for (let current = 1; current <= total + 5; current++) {
          const actual = getPages(current, total, surroundingPages).display
          const expected = walkEveryPage(current, total, surroundingPages)
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            different.push(`${current} of ${total}, ${surroundingPages} around`)
          }
        }
      }
    }
    expect(different).toEqual([])
  })
})

describe(getPageRange.name, () => {
  it('stays within the existing pages for any page asked for', () => {
    const asked = [-5, 0, 1, 20, 21, 1_000_000, Number.MAX_SAFE_INTEGER, 1e308]
    for (const surroundingPages of [1, 2]) {
      for (const total of [1, 2, 7, 20, 100_000]) {
        for (const current of [...asked, Infinity]) {
          const { first, last } = getPageRange(current, total, surroundingPages)
          expect(first >= 1).toEqual(true)
          expect(last <= total).toEqual(true)
          expect(last - first <= surroundingPages * 2 + 2).toEqual(true)
        }
      }
    }
  })
})

// The way the list was built before: one step for every page between the
// current one and the end, also for pages that do not exist.
function walkEveryPage(current: number, total: number, surrounding: number) {
  const pages = new Set([1, total])
  const startFrom = Math.min(current - surrounding, total - surrounding * 2 - 2)
  const endAt = Math.max(current + surrounding, surrounding * 2 + 3)
  for (let i = startFrom; i <= endAt; i++) {
    const page = Math.max(1, Math.min(total, i))
    pages.add(page)
    if (page === 3) pages.add(2)
    if (page === total - 2) pages.add(total - 1)
  }

  const display: (number | null)[] = []
  const sorted = [...pages].sort((a, b) => a - b)
  for (const [i, page] of sorted.entries()) {
    display.push(page)
    const next = sorted[i + 1]
    if (next !== undefined && next - page > 1) {
      display.push(null)
      if (i === pages.size - 2 && next > 500) break
    }
  }
  return display
}
