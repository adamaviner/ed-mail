import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from './_generated/api.js'
import schema from './schema.js'

const modules = import.meta.glob('./**/*.ts')
const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2030-01-01T12:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => vi.useRealTimers())

const message = (batch: string, status: 'queued' | 'sent') => ({
  kind: 'demo.offer',
  senderKey: 'welcome',
  to: ['a@example.org'],
  toText: 'a@example.org',
  subject: 's',
  status,
  attempts: 0,
  nextAttemptAt: 0,
  batch,
})
const batchRow = (key: string) => ({ key, total: 1, queued: 0, sent: 1, failed: 0, cancelled: 0 })

test('cleanup keeps today’s and the last 7 days’ send counts and deletes older ones', async () => {
  const t = convexTest(schema, modules)
  const days = Array.from({ length: 10 }, (_, i) => new Date(START + i * DAY).toISOString().slice(0, 10))
  await t.run(async (ctx) => {
    for (const day of days) await ctx.db.insert('accountSends', { account: 'a@example.org', day, count: 1 })
  })
  await t.mutation(api.maintenance.cleanup, { now: START + 9 * DAY + 1000 })
  const left = await t.run(async (ctx) => (await ctx.db.query('accountSends').collect()).map((r) => r.day).toSorted())
  expect(left).toEqual(days.slice(2))
})

test('cleanup deletes a batch past the retention days once its emails have left the log', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await ctx.db.insert('batches', batchRow('empty'))
    await ctx.db.insert('batches', batchRow('oldSent'))
    await ctx.db.insert('messages', message('oldSent', 'sent'))
    await ctx.db.insert('batches', batchRow('stuck'))
    await ctx.db.insert('messages', message('stuck', 'queued'))
  })
  vi.setSystemTime(START + 10 * DAY)
  await t.run(async (ctx) => {
    await ctx.db.insert('batches', batchRow('young'))
  })
  await t.mutation(api.maintenance.cleanup, { now: START + 184 * DAY })
  const left = await t.run(async (ctx) => (await ctx.db.query('batches').collect()).map((b) => b.key).toSorted())
  expect(left).toEqual(['stuck', 'young'])
})

test('cleanup deletes send counts and batches a page at a time', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (const day of ['2029-01-01', '2029-01-02', '2029-01-03']) await ctx.db.insert('accountSends', { account: 'a@example.org', day, count: 1 })
    for (const key of ['b1', 'b2', 'b3']) await ctx.db.insert('batches', batchRow(key))
  })
  const now = START + 184 * DAY
  expect(await t.mutation(api.maintenance.cleanup, { now, batch: 2 })).toEqual({ deleted: 0, more: true })
  expect(await t.mutation(api.maintenance.cleanup, { now, batch: 2 })).toEqual({ deleted: 0, more: false })
  const left = await t.run(async (ctx) => [(await ctx.db.query('accountSends').collect()).length, (await ctx.db.query('batches').collect()).length])
  expect(left).toEqual([0, 0])
})
