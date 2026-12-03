// @vitest-environment jsdom
/** Session binding, cancellation and the optional Client contribution share one lifetime. */
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { PreviewInjected } from '../src/client/Preview.tsx'
import { apply } from '../src/client/index.ts'

vi.mock('@deepseek-ai/dsh-composer-prediction/remote', () => ({
  default: { package: '@deepseek-ai/dsh-composer-prediction', descriptors: [] },
}))

async function setup() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx, remote, sessions } = runtime
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  ctx.provide('connection', {} as never)
  runtime.slots.installLocale(locale)
  const unmount = vi.fn(async () => {})
  vi.spyOn(remote, '$mount').mockResolvedValue(unmount)
  const predict = vi.fn()
  remote.provideNamespaces({ composerPrediction: { predict } })
  const id = await sessions.add({ id: 'preview' })
  sessions.retainFor(ctx, id)
  await runtime.declare({ 'conversation.input.suggestion': { kind: 'single', scope: 'session' } })
  return { runtime, ctx, sessions, id, predict, unmount }
}

it('observes live appends only, drops replaced windows and releases both registrations', async () => {
  const { ctx, sessions, id, predict, unmount } = await setup()
  const dispose = await apply(ctx)
  const slot = 'conversation.input.suggestion'
  const inject = ctx.slots.entries(slot)[0]?.inject as (id: SessionId) => Record<string, unknown> & PreviewInjected
  expect(() => inject(SessionId('missing'))).toThrow('missing session binding')
  const face = inject(id)
  const source = face.hooks.predictionSource
  const changed = vi.fn()
  const stop = source.subscribe(changed)
  const end = { type: 'event', event: {
    type: 'turn/end', seq: SessionSeq(3), time: 1, data: { turn: 1, reason: { kind: 'completed' } },
  } } as const
  await sessions.replaceEvents(id, [end])
  expect(source.getSnapshot()).toBeNull()
  await sessions.prependEvents(id, [])
  await sessions.appendEvent(id, end)
  expect(face.live(end.event.seq)).toBe(true)
  const signal = new AbortController().signal
  predict.mockResolvedValueOnce({ ok: true, value: { kind: 'suggestion', text: 'draft', endSeq: 3 } })
    .mockResolvedValueOnce({ ok: true, value: { kind: 'suggestion', text: 'stale', endSeq: 2 } })
    .mockResolvedValueOnce({ ok: true, value: { kind: 'none', endSeq: 3 } })
    .mockResolvedValueOnce({ ok: false, error: new Error('unavailable') })
  await expect(face.predict(end.event.seq, signal)).resolves.toBe('draft')
  expect(predict).toHaveBeenCalledWith(id, 3, signal)
  await expect(face.predict(end.event.seq, signal)).resolves.toBeNull()
  await expect(face.predict(end.event.seq, signal)).resolves.toBeNull()
  await expect(face.predict(end.event.seq, signal)).rejects.toThrow('unavailable')
  face.reportFailure()
  ctx.emit('connection/reset')
  expect(source.getSnapshot()).toBeNull()
  await sessions.appendEvent(id, end)
  await sessions.appendEvent(id, { type: 'event', event: { type: 'turn/start', seq: SessionSeq(4), time: 2, data: { turn: 2 } } })
  expect(source.getSnapshot()).toBeNull()
  await sessions.appendEvent(id, end)
  const changes = changed.mock.calls.length
  await sessions.appendEvent(id, { type: 'event', event: {
    type: 'user/message', seq: SessionSeq(5), time: 3, surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'edit' }] }),
  } })
  expect(changed).toHaveBeenCalledTimes(changes)
  await sessions.appendEvent(id, { type: 'event', event: {
    ...end.event, seq: SessionSeq(6), data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } },
  } })
  expect(source.getSnapshot()).toBeNull()
  stop()
  expect(face.live(end.event.seq)).toBe(false)
  await dispose()
  expect(ctx.slots.entries(slot)).toHaveLength(0)
  expect(unmount).toHaveBeenCalledOnce()
})

it('withdraws the Remote when the client registration fails', async () => {
  const { ctx, unmount } = await setup()
  vi.spyOn(ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('registration failed') })
  await expect(apply(ctx)).rejects.toThrow('registration failed')
  expect(unmount).toHaveBeenCalledOnce()
})
