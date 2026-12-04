/** Replay a recorded conversation and isolate the optional auxiliary call. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pluginRecordOf } from '@deepseek-ai/dsh-session'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { fixtureUserPrompts, launchWebScaffold, readPersistedEvents, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspaceZh, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

const BUNDLE = fileURLToPath(new URL('../../../packages/experimental/composer-prediction', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url))
const SUGGESTION = 'Explain the meaning of that word.'

it.skipIf(webSnapshotMode() === 'record')('previews an isolated suggestion outside the draft and accepts it as one undoable edit', async () => {
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: BUNDLE, enabled: true }] },
    replayFixture: FIXTURE,
    // The auxiliary request adds a plugin record to the borrowed Session.
    compareReplaySession: false,
  })
  onTestFinished(() => scaffold.close())
  const requests: unknown[] = []
  scaffold.ctx.on('llm/stream', async function* (options, next) {
    const prediction = options.purpose === 'composer-prediction'
    if (!prediction && !requests.length) { yield* next(); return }
    if (prediction) requests.push(options.messages)
    const text = prediction ? JSON.stringify({ text: SUGGESTION }) : 'A lighthouse guides ships.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, { prepend: true })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ locale: ZH_BROWSER_LOCALE, viewport: { width: 1280, height: 850 } })
  onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-prediction'))
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  const [prompt] = fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))
  if (!prompt) throw new Error('Expected the recorded user prompt')
  const composer = page.locator('[data-composer-input]').first()
  const hint = page.getByRole('button', { name: '插入建议 · ' + SUGGESTION })
  const done = scaffold.whenTurnSettled()
  await composer.fill(prompt)
  await composer.press('Enter')
  const id = await done
  await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
  await hint.waitFor({ timeout: 12_000 })
  expect(await composer.textContent()).toBe('')
  const editorBox = await composer.boundingBox()
  expect((await hint.boundingBox())?.y).toBe(editorBox?.y)
  expect(requests).toEqual([[{ role: 'user', content: [
    { type: 'text', text: JSON.stringify([{ user: [prompt], assistant: 'LIGHTHOUSE' }]) },
  ] }]])
  await composer.press('Tab')
  await hint.waitFor({ state: 'detached' })
  expect(await composer.textContent()).toBe(SUGGESTION)
  await composer.press('ControlOrMeta+z')
  await expect.poll(() => composer.textContent()).toBe('')
  const session = scaffold.ctx.sessions.get(id)
  if (!session) throw new Error('Expected the live Session')
  await scaffold.ctx.sessions.flush(session)
  const events = await readPersistedEvents(scaffold, id)
  const recorded = events.map(pluginRecordOf).filter(record => record?.type === 'plugin:composer-prediction/request')
  expect(recorded).toMatchObject([{ data: { messages: requests[0], purpose: 'composer-prediction' } }])
  expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  expect(JSON.stringify(events)).not.toContain(SUGGESTION)
  expect(await hint.count()).toBe(0)
  await composer.press('ControlOrMeta+Shift+z')
  await expect.poll(() => composer.textContent()).toBe(SUGGESTION)
  await composer.press('End')
  await page.keyboard.insertText(' In French.')
  const edited = SUGGESTION + ' In French.'
  await expect.poll(() => composer.textContent()).toBe(edited)
  const settled = scaffold.whenTurnSettled()
  await composer.press('Enter')
  expect(await settled).toBe(id)
  await hint.waitFor({ timeout: 12_000 })
  await composer.press('Escape')
  await hint.waitFor({ state: 'detached' })
  expect(await composer.textContent()).toBe('')
  const human = session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user'
    ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []) : [])
  expect(human).toEqual([prompt, edited])
}, 120_000)
