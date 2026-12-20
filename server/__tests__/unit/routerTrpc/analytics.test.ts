import { beforeEach, expect, mock, test } from 'bun:test'
import type { User } from '../../../context'

const count = mock(async () => 0)
const findMany = mock(async () => [] as { name: string; _count: { tagsToNote: number } }[])
const queryRaw = mock(async (_sql: TemplateStringsArray) => [])
mock.module('../../../prisma', () => ({
  prisma: { notes: { count }, tag: { findMany }, $queryRaw: queryRaw }
}))

const { analyticsRouter } = await import('../../../routerTrpc/analytics')
const caller = analyticsRouter.createCaller({ id: '42', name: 'Alice' } as User)
const month = '2026-06'
const noteWhere = {
  accountId: 42,
  isRecycle: false,
  createdAt: { gte: new Date(2026, 5, 1), lte: new Date(2026, 5, 30, 23, 59, 59, 999) }
}

beforeEach(() => {
  queryRaw.mockClear()
  count.mockClear()
  findMany.mockClear()
})

test('heatmap and monthly totals exclude trashed notes', async () => {
  await caller.dailyNoteCount()
  await caller.monthlyStats({ month })

  expect(queryRaw).toHaveBeenCalledTimes(2)
  for (const [sql] of queryRaw.mock.calls) {
    expect(sql.join('?')).toMatch(/"isRecycle"\s*=\s*false/i)
  }
  expect(count).toHaveBeenCalledWith({ where: noteWhere })
})

test('tag selection and counts use only the same visible notes in the selected month', async () => {
  const stats = await caller.monthlyStats({ month })
  const links = { note: noteWhere }
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { accountId: 42, tagsToNote: { some: links } },
    select: { name: true, _count: { select: { tagsToNote: { where: links } } } }
  }))
  expect(stats.tagStats).toEqual([])
})

test('ranks tags by monthly count before grouping the rest into Others', async () => {
  findMany.mockResolvedValueOnce(Array.from({ length: 12 }, (_, i) => ({
    name: 'tag' + (i + 1), _count: { tagsToNote: i + 1 }
  })))

  const { tagStats } = await caller.monthlyStats({ month })
  expect(tagStats).toHaveLength(11)
  expect(tagStats?.[0]).toEqual({ tagName: 'tag12', count: 12 })
  expect(tagStats?.[9]).toEqual({ tagName: 'tag3', count: 3 })
  expect(tagStats?.[10]).toEqual({ tagName: 'Others', count: 3 })
})
