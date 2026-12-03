import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { createUserMessage, type ReasoningEffortId, type ToolCallId } from '@deepseek-ai/dsh-llm'
import * as log from '@deepseek-ai/dsh-session'
import { pluginRecordOf, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import { maxTokensResponse, MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import ComposerPrediction, { type Config } from '../src/index.ts'
import { instruction, predictionInput, prepareInput, suggestion } from '../src/context.ts'

const answer = '空日期被解析为今天。'
const prompt = '找出原因，先别改解析器。'
const candidate = '先补一条空日期的回归测试。'
const reply = JSON.stringify({ text: candidate })

async function harness(script: ConstructorParameters<typeof MockAdapter>[0], overrides: Partial<Config> = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TypertRegistry)
  const loop = await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter(script)
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const config = ComposerPrediction.Config({ timeoutMs: 60_000, idleDelayMs: 0, ...overrides })
  const plugin = ctx.plugin(ComposerPrediction, config)
  await plugin
  const id = SessionId('conversation')
  const agent = await loop.create(id, { provider: 'mock', model: 'mock' })
  const session = agent.session
  const turn = async (text = prompt) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const end = session.snapshotEvents().at(-1)!
    expect(end.type).toBe('turn/end')
    return end.seq
  }
  const owner = ctx.extend({ invocation: {
    request: { namespace: 'composerPrediction', method: 'predict', args: {} },
    service: 'composerPrediction',
    peer: new Peer(ctx, { principal: { kind: 'owner' } }),
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } })
  const predict = (seq: SessionSeq, signal = new AbortController().signal) => owner.composerPrediction.predict(id, seq, signal)
  return { ctx, id, agent, session, adapter, config, plugin, turn, predict }
}

it('claims one live completion across tabs and records the exact input before dispatch without modifying model history', async () => {
  const b = await harness([textResponse(answer), textResponse(reply)])
  const endSeq = await b.turn()
  const before = b.session.deriveMessages()
  const method = remoteMethods(b.ctx.composerPrediction).find(marker => marker.method === 'predict')
  expect(method?.resources?.['session']?.(b.id, endSeq)).toBe(b.id)
  await expect(b.ctx.composerPrediction.predict(b.id, endSeq, new AbortController().signal)).rejects.toMatchObject({ code: 'composerPrediction/denied' })
  expect(await b.predict(SessionSeq(0))).toEqual({ kind: 'none', endSeq: 0 })
  const calls = await Promise.all([b.predict(endSeq), b.predict(endSeq)])
  expect(calls).toEqual([{ kind: 'suggestion', endSeq, text: candidate }, { kind: 'none', endSeq }])
  expect(b.adapter.requests).toHaveLength(2)
  const request = b.adapter.requests[1]!
  const record = pluginRecordOf(b.session.snapshotEvents().at(-1)!)
  expect(record).toMatchObject({ type: 'plugin:composer-prediction/request', data: {
    system: instruction, messages: request.messages, endSeq, version: 1, purpose: 'composer-prediction',
    model: 'mock', provider: 'mock', maxTokens: 96,
  } })
  expect(request.system).toBe(instruction)
  expect(request.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: JSON.stringify([{ user: [prompt], assistant: answer }]) }] }])
  expect(request.tools).toBeUndefined()
  expect(b.session.deriveMessages()).toEqual(before)
  expect(await b.predict(endSeq)).toEqual({ kind: 'none', endSeq })
})

it('restores the same complete pairs across checkpoints and discards older exchanges first', async () => {
  const b = await harness([textResponse(answer), textResponse('第二条')])
  await b.turn()
  const offset = b.session.snapshotEvents().length
  const end = await b.turn('补测试')
  const events = b.session.snapshotEvents()
  const projection = predictionInput(b.config)
  const init = projection.init(b.session.header, b.session.inheritedEventCount)
  const state = events.reduce((state, event) => projection.apply(state, event), init)
  const first = events.slice(0, offset).reduce((state, event) => projection.apply(state, event), init)
  const checkpoint = projection.stateSchema.parse(JSON.parse(JSON.stringify(first)))
  expect(events.slice(offset).reduce((state, event) => projection.apply(state, event), checkpoint)).toEqual(state)
  const full = prepareInput(state, end)!
  expect(JSON.parse(full.input)).toEqual([{ user: [prompt], assistant: answer }, { user: ['补测试'], assistant: '第二条' }])
  expect(prepareInput(state, SessionSeq(0))).toBeUndefined()
  const bytes = Buffer.byteLength(instruction + full.input) - 1
  expect(prepareInput({ ...state, bytes }, end)?.sourceSeqs).toEqual(full.sourceSeqs.slice(-2))
  expect(prepareInput({ ...state, bytes: 1 }, end)).toBeUndefined()
  expect(predictionInput({ ...b.config, maxExchanges: 1 }).stateSchema.safeParse(state).success).toBe(false)
})

it('skips a truncated prediction and enforces the hourly limit on subsequent turns', async () => {
  const b = await harness([textResponse(answer), maxTokensResponse(reply), textResponse(answer)], { maxCallsPerHour: 1 })
  expect((await b.predict(await b.turn())).kind).toBe('none')
  expect((await b.predict(await b.turn())).kind).toBe('none')
  expect(b.adapter.requests).toHaveLength(3)
})

it('skips dispatch when the latest exchange exceeds the configured byte budget', async () => {
  const b = await harness([textResponse(answer)], { maxInputBytes: 1 })
  expect((await b.predict(await b.turn())).kind).toBe('none')
  expect(b.adapter.requests).toHaveLength(1)
})

it('fails closed if the log cannot record the request', async () => {
  const b = await harness([textResponse(answer)])
  const end = await b.turn()
  const append = vi.spyOn(log, 'appendPluginRecord').mockImplementationOnce(() => { throw new Error('write failed') })
  await expect(b.predict(end)).rejects.toMatchObject({ code: 'composerPrediction/failed' })
  append.mockRestore()
  expect(b.adapter.requests).toHaveLength(1)
})

it.each(['editor', 'unload', 'turn'])('cancels a streaming prediction on %s withdrawal', async (reason) => {
  const b = await harness([textResponse(answer), 'hang', textResponse(answer)])
  const end = await b.turn()
  const controller = new AbortController()
  const started = Promise.withResolvers<undefined>()
  b.ctx.on('llm/stream', (options, next) => {
    if (options.purpose === 'composer-prediction') started.resolve(undefined)
    return next()
  })
  const result = b.predict(end, controller.signal)
  await started.promise
  if (reason === 'editor') controller.abort()
  else if (reason === 'turn') await b.turn()
  else await b.plugin.dispose()
  expect(await result).toEqual({ kind: 'none', endSeq: end })
  expect(b.adapter.requests[1]?.signal?.aborted).toBe(true)
})

it('cancels before preparing a model request when the editor is withdrawn', async () => {
  const b = await harness([textResponse(answer)], { idleDelayMs: 30_000 })
  const controller = new AbortController()
  const result = b.predict(await b.turn(), controller.signal)
  controller.abort()
  expect((await result).kind).toBe('none')
  expect(b.adapter.requests).toHaveLength(1)
})

it('rejects nonliteral suggestions and preserves a single short line', () => {
  const parse = (text: string) => suggestion([{ type: 'text', text }], prompt, 40)
  for (const raw of ['oops', '{}', '{"text":null}', '{"text":"ok","extra":1}', ...[
    ' ', prompt, '/run', '  @file', '```code', 'a\nb', 'a\u202eb', 'a'.repeat(41),
  ].map(text => JSON.stringify({ text }))]) expect(parse(raw)).toBeNull()
  expect(parse(reply)).toBe(candidate)
  expect(suggestion([{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: reply }], prompt, 40)).toBe(candidate)
  expect(suggestion([{ type: 'text', text: reply }], prompt, 2)).toBeNull()
})

it('does not dispatch while busy, during the idle delay or if the agent resumes during model preparation', async () => {
  const b = await harness([textResponse(answer), textResponse(answer), textResponse(answer)])
  for (const stage of [0, 1, 2]) {
    const endSeq = await b.turn()
    const status = vi.spyOn(b.agent, 'status', 'get')
    for (let i = 0; i < stage; ++i) status.mockReturnValueOnce('idle')
    status.mockReturnValueOnce('running')
    expect(await b.predict(endSeq)).toEqual({ kind: 'none', endSeq })
    status.mockRestore()
  }
  expect(b.adapter.requests).toHaveLength(3)
})

it('rejects invalid delay settings before activation', () => {
  const config = ComposerPrediction.Config({ idleDelayMs: 20, timeoutMs: 20 })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  expect(() => new ComposerPrediction(ctx, config)).toThrow('idleDelayMs')
})

it('drops incomplete or malformed streams and treats an explicit abstention as normal', async () => {
  const chunks = textResponse(reply)
  const b = await harness([
    textResponse(answer), chunks.slice(0, -1),
    textResponse(answer), [...chunks, ...chunks],
    textResponse(answer), textResponse('{"text":null}'),
  ])
  for (let i = 0; i < 2; ++i) await expect(b.predict(await b.turn())).rejects.toMatchObject({ code: 'composerPrediction/failed' })
  expect((await b.predict(await b.turn())).kind).toBe('none')
})

it('releases an hourly slot and chooses the lowest available reasoning effort', async () => {
  const b = await harness([textResponse(answer), textResponse(reply), textResponse(answer), textResponse(reply)], { maxCallsPerHour: 1 })
  await b.predict(await b.turn())
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 3_600_001)
  onTestFinished(() => { clock.mockRestore() })
  const seq = await b.turn()
  const id = 'low' as ReasoningEffortId
  vi.spyOn(b.adapter, 'resolveModel').mockResolvedValue({
    provider: 'mock', id: 'mock', name: 'mock', reasoning: { efforts: [{ id, name: 'Low' }] },
  })
  expect((await b.predict(seq)).kind).toBe('suggestion')
  expect(b.adapter.requests.at(-1)?.reasoningEffort).toBe('low')
})

it('preserves multiple human inputs, skips reasoning and clears eligibility on replacement or interruption', async () => {
  const b = await harness([textResponse(answer)])
  const end = await b.turn()
  const events = b.session.snapshotEvents()
  const projection = predictionInput(b.config)
  const initial = projection.init(b.session.header, b.session.inheritedEventCount)
  const user = events.find(e => e.type === 'user/message' && e.data.source.kind === 'user')
  const assistant = events.find(e => e.type === 'assistant/message')
  const start = events.find(e => e.type === 'turn/start')
  const finish = events.find(e => e.type === 'turn/end')
  if (user?.type !== 'user/message' || !assistant || !start || !finish) throw new Error('Missing exchange')
  expect(projection.apply(initial, user)).toBe(initial)
  const started = projection.apply(initial, start)
  const first = projection.apply(started, user)
  const second = projection.apply(first, { ...user, data: { ...user.data, content: [
    { type: 'text', text: 'one' }, { type: 'text', text: 'two' },
  ] } })
  const visible = projection.apply(second, { ...assistant, data: { ...assistant.data, message: {
    ...assistant.data.message, content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: answer }],
  } } })
  const completed = projection.apply(visible, finish)
  expect(JSON.parse(prepareInput(completed, end)!.input)).toEqual([{ user: [prompt, 'one\ntwo'], assistant: answer }])
  expect(projection.apply(completed, { ...user, surfaceOp: { op: 'replace', startSeq: user.seq, endSeq: assistant.seq } })).toEqual(initial)
  const blank = projection.apply(first, { ...user, data: { ...user.data, content: [{ type: 'text', text: ' ' }] } })
  expect(blank.users).toBeNull()
  const interrupted = projection.apply(visible, { ...assistant, data: { ...assistant.data, interrupted: true as const } })
  expect(prepareInput(projection.apply(interrupted, finish), end)).toBeUndefined()
  expect(suggestion([{ type: 'tool-call', id: 'call' as ToolCallId, name: 'edit', arguments: '{}' }], prompt, 100)).toBeNull()
})

it('propagates parser resource failures instead of classifying them as invalid model output', () => {
  const failure = new RangeError('parser limit')
  const parse = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw failure })
  try {
    expect(() => suggestion([{ type: 'text', text: reply }], prompt, 40)).toThrow(failure)
  } finally {
    parse.mockRestore()
  }
})
