// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Preview } from '../src/client/Preview.tsx'

afterEach(cleanup)

type Props = ComponentProps<typeof Preview>
type Handler = Parameters<Props['bind']>[0]

function fixture() {
  const source = createSnapshotStore<SessionSeq | null>(null)
  const predict = vi.fn<Props['predict']>().mockResolvedValue('Add a regression test')
  const insertText = vi.fn(() => true)
  const span = { draftRev: 3, start: 0, end: 0 }
  const captureInsertion = vi.fn(() => span)
  const reportFailure = vi.fn()
  let handler: Handler | undefined
  const props: Props = {
    t: makeTranslate({ accept: 'Insert suggestion', tab: 'Tab' }),
    inputActions: { captureInsertion, insertText },
    running: false, mobile: false, draftRev: 3,
    live: (seq: SessionSeq) => source.getSnapshot() === seq,
    available: () => true, useAccess: () => true,
    usePredictionSource: bindSnapshotSelector(source),
    bind: (next: Handler) => { handler = next; return () => { handler = undefined } },
    predict, reportFailure,
  }
  const view = render(<Preview {...props} />)
  const complete = async (n = 1) => {
    await act(async () => { source.set(SessionSeq(n)); await Promise.resolve() })
  }
  return { view, props, complete, source, span, predict, insertText, captureInsertion, reportFailure,
    key: (action: 'accept' | 'dismiss') => handler?.(action) }
}

it('previews only a live completion and inserts a literal, revision-guarded draft once', async () => {
  const b = fixture()
  expect(b.predict).not.toHaveBeenCalled()
  await b.complete()
  expect(b.view.getByRole('button').textContent).toContain('Tab')
  expect(b.insertText).not.toHaveBeenCalled()
  act(() => { expect(b.key('accept')).toBe(true) })
  expect(b.insertText).toHaveBeenCalledWith('Add a regression test', b.span)
  expect(b.key('accept')).toBe(false)
  expect(b.view.queryByRole('button')).toBeNull()
})

it('accepts taps without a keyboard hint and discards results after a draft edit', async () => {
  const b = fixture()
  b.view.rerender(<Preview {...b.props} mobile />)
  await b.complete()
  const button = b.view.getByRole('button')
  expect(button.textContent).toBe('Add a regression test')
  expect(fireEvent.mouseDown(button)).toBe(false)
  fireEvent.click(button)
  expect(b.insertText).toHaveBeenCalledTimes(1)
  await b.complete(2)
  b.captureInsertion.mockReturnValue({ ...b.span, draftRev: 5 })
  act(() => { expect(b.key('accept')).toBe(false) })
  expect(b.insertText).toHaveBeenCalledTimes(1)
  expect(b.view.queryByRole('button')).toBeNull()
})

it('discards a late response without erasing a newer suggestion', async () => {
  const b = fixture()
  const pending = Promise.withResolvers<string>()
  b.predict.mockReturnValueOnce(pending.promise)
  await b.complete()
  expect(b.key('accept')).toBe(false)
  act(() => { expect(b.key('dismiss')).toBe(true) })
  expect(b.predict.mock.calls[0]?.[1].aborted).toBe(true)
  await b.complete(2)
  await act(async () => { pending.resolve('obsolete'); await pending.promise })
  expect(b.view.getByRole('button').textContent).toContain('Add a regression test')
  fireEvent(document, new Event('visibilitychange'))
  expect(b.view.queryByRole('button')).toBeNull()
  expect(b.insertText).not.toHaveBeenCalled()
})

it('withdraws requests on replacement, draft changes and unmount, and skips a previously seen turn', async () => {
  const b = fixture()
  await b.complete()
  b.view.rerender(<Preview {...b.props} draftRev={4} />)
  b.view.rerender(<Preview {...b.props} />)
  expect(b.predict).toHaveBeenCalledTimes(1)
  expect(b.view.queryByRole('button')).toBeNull()
  await b.complete(2)
  act(() => { b.source.set(null) })
  expect(b.view.queryByRole('button')).toBeNull()
  await b.complete(3)
  b.view.unmount()
  expect(b.predict.mock.calls.every(([, signal]) => signal.aborted)).toBe(true)
  expect(b.key('accept')).toBeUndefined()
})

it('waits for idle, checks eligibility, treats abstention as normal and reports an active failure', async () => {
  const b = fixture()
  b.view.rerender(<Preview {...b.props} running />)
  await b.complete()
  b.view.rerender(<Preview {...b.props} available={() => false} />)
  b.view.rerender(<Preview {...b.props} />)
  b.captureInsertion.mockReturnValueOnce({ ...b.span, start: 1 })
  await b.complete(2)
  expect(b.predict).not.toHaveBeenCalled()
  b.predict.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('unavailable'))
  await b.complete(3)
  expect(b.reportFailure).not.toHaveBeenCalled()
  await b.complete(4)
  expect(b.reportFailure).toHaveBeenCalledTimes(1)
  expect(b.view.queryByRole('button')).toBeNull()
})

it('does not report a cancelled request as a provider failure', async () => {
  const b = fixture()
  const pending = Promise.withResolvers<string>()
  b.predict.mockReturnValueOnce(pending.promise)
  await b.complete()
  b.view.rerender(<Preview {...b.props} useAccess={() => false} />)
  expect(b.predict.mock.calls[0]?.[1].aborted).toBe(true)
  await act(async () => { pending.reject(new Error('aborted')); await Promise.resolve() })
  expect(b.reportFailure).not.toHaveBeenCalled()
})
