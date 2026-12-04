// @vitest-environment jsdom
/** Session header selection, check details and rerun targets. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ForgeCheckId } from '@deepseek-ai/dsh-experimental-forge/types'
import { PullRequestHeader, type PullRequestHeaderProps } from '../src/client/PullRequestHeader.tsx'
import { en } from '../src/client/locales.ts'
import type { PanelSnapshot } from '../src/client/source.ts'
import type { ForgePanelState } from '../src/types.ts'
import { check, entry, ready, snapshot, unserved } from './client-fixtures.client.ts'

afterEach(cleanup)

const failed = snapshot(7, {
  checksRollup: 'failure', canRerunChecks: true,
  checks: [check('lint', { state: 'failure', rerun: 'run-1' as ForgeCheckId, url: 'https://ci.example.test/log' })],
})

function header(state: ForgePanelState | null) {
  const panel = createSnapshotStore<PanelSnapshot>({ state, disconnected: false })
  const actions = {
    reconnect: vi.fn(), refresh: vi.fn(), openLink: vi.fn(), viewChanges: vi.fn(),
    rerunChecks: vi.fn(async () => {}), readChecks: vi.fn(async () => failed),
  }
  const props = { ...actions, t: makeTranslate(en), usePanel: bindSnapshotSelector(panel) } as PullRequestHeaderProps
  const view = render(<PullRequestHeader {...props} />)
  return {
    ...actions, view,
    update: (state: ForgePanelState, disconnected = false) => { act(() => { panel.set({ state, disconnected }) }) },
  }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name })

it('only shows bound pull requests, following their lifecycle and a lost connection', () => {
  const b = header(null)
  expect(b.view.container.innerHTML).toBe('')
  b.update(ready({ changeRequests: [unserved('https://example.test/1')] }))
  expect(b.view.container.innerHTML).toBe('')
  const show = (value: ReturnType<typeof entry>, disconnected = false) => {
    b.update(ready({ changeRequests: [value] }), disconnected)
  }
  show(entry(7, null))
  button('#7 · Unknown')
  show(entry(7, snapshot(7, { checksRollup: 'pending', draft: true })))
  button('#7 · Checks running · Draft')
  show(entry(7, snapshot(7, { state: 'merged' })))
  button('#7 · Merged')
  show(entry(7, { code: 'unauthenticated', message: 'login' }, { kept: failed }))
  expect(screen.queryByRole('button', { name: 'Rerun failed' })).toBeNull()
  fireEvent.click(button('#7 · Sign in to read its status'))
  fireEvent.click(item('Retry'))
  expect(b.refresh).toHaveBeenCalledOnce()
  show(entry(7, failed), true)
  fireEvent.click(button('#7 · Status updates stopped'))
  fireEvent.click(item('Retry'))
  expect(b.reconnect).toHaveBeenCalledOnce()
  show(entry(7, snapshot(7, { state: 'closed' })))
  button('#7 · Closed')
})

it('uses the checkout before the only created PR and keeps manual selection by URL across updates', () => {
  const viewed = entry(8, snapshot(8, { headBranch: 'main' }), { origin: 'referenced' })
  const created = entry(7, failed)
  const state = ready({ changeRequests: [created, viewed] })
  const b = header(state)
  fireEvent.click(button('#8 · Checks passed'))
  fireEvent.click(item(/#7/))
  button('#7 · Checks failed (1)')
  b.update(ready({ changeRequests: [viewed, created] }))
  fireEvent.click(item('View changes'))
  expect(b.viewChanges).toHaveBeenCalledWith(created)
  fireEvent.click(button(/^#7/))
  fireEvent.click(item('Open on GitHub'))
  expect(b.openLink).toHaveBeenCalledWith(created.url)
  b.update(ready({ changeRequests: [viewed] }))
  button('#8 · Checks passed')
})

it('requires a choice for ambiguous PRs and distinguishes hosts with the same number, branch and head', async () => {
  const cloud = entry(7, failed)
  const ref = { ...failed.ref, repository: { ...failed.ref.repository, host: 'ghe.example.com' } }
  const url = 'https://ghe.example.com/octo/demo/pull/7'
  const corp = { ...entry(7, { ...failed, ref, url }), ref, url }
  const b = header(ready({ changeRequests: [corp, cloud], repository: null }, { branch: 'feat' }))
  expect(screen.queryByRole('button', { name: 'Rerun failed' })).toBeNull()
  fireEvent.click(button('PR · 2 · Needs attention (2)'))
  fireEvent.click(item(/ghe.example.com/))
  await act(async () => { fireEvent.click(item('Rerun failed')) })
  expect(b.rerunChecks).toHaveBeenCalledWith(corp, { headSha: failed.headSha })
})

it('chooses the sole created open PR without a matching checkout and blocks another click until the request settles', async () => {
  const value = entry(7, failed)
  const b = header(ready({ changeRequests: [entry(1, snapshot(1), { origin: 'tracked' }), value], checkout: { state: 'none' } }))
  const pending = Promise.withResolvers<undefined>()
  b.rerunChecks.mockReturnValueOnce(pending.promise)
  fireEvent.click(button('Rerun failed'))
  fireEvent.click(button('Rerun failed'))
  expect(b.rerunChecks).toHaveBeenCalledExactlyOnceWith(value, { headSha: failed.headSha })
  await act(async () => { pending.resolve(undefined) })
  expect(button('Rerun failed').hasAttribute('disabled')).toBe(false)
})

it('completes truncated checks only on open, including their rerun and log links', async () => {
  const b = header(ready({ changeRequests: [entry(7, { ...failed, checks: [], checksTruncated: true })] }))
  expect(b.readChecks).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Rerun failed' })).toBeNull()
  await act(async () => { fireEvent.click(button('#7 · Checks failed')) })
  expect(b.readChecks).toHaveBeenCalledWith(failed.url, failed.headSha, expect.any(AbortSignal))
  item('Rerun failed')
  fireEvent.click(item(/lint/))
  expect(b.openLink).toHaveBeenCalledWith('https://ci.example.test/log')
})

it('leaves checks readable without Actions access or a rerunnable job', () => {
  const b = header(ready({ changeRequests: [entry(7, { ...failed, canRerunChecks: false })] }))
  fireEvent.click(button(/^#7/))
  item(/lint/)
  screen.getByText(en['header.noRerunPermission'])
  expect(screen.queryByText('Rerun failed')).toBeNull()
  b.update(ready({ changeRequests: [entry(7, { ...failed, checks: [check('external', { state: 'failure' })] })] }))
  item(/external/)
  expect(screen.queryByText('Rerun failed')).toBeNull()
  b.update(ready({ changeRequests: [entry(1, snapshot(1)), entry(2, snapshot(2))] }))
  button('PR · 2 · Change requests')
})
