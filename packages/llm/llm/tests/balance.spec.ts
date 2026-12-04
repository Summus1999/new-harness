/** Provider credit reads are isolated from inference, route changes and upstream errors. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, LlmError, requestBalance, type LlmBalanceResult } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

class Adapter extends LlmAdapter {
  async * stream(): AsyncIterable<never> { throw new Error('unexpected inference') }
}

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime, { balanceTimeoutMs: 3000, balanceMaxAgeMs: 0, balanceConcurrency: 1 })
  return ctx
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('binds each response to the registered route and caller lifetime', async () => {
  const ctx = await setup()
  const pending = Promise.withResolvers<LlmBalanceResult>()
  const reader = vi.fn(() => pending.promise)
  const dispose = ctx.llm.registerAdapter(['fixture'], Object.assign(new Adapter(), { balance: reader }))
  expect(ctx.llmBalance.list()).toMatchObject({ maxAgeMs: 0, concurrency: 1 })
  expect(await ctx.llmBalance.get('unknown', AbortSignal.abort())).toEqual({ status: 'unsupported' })
  expect(await ctx.llmBalance.get('fixture', AbortSignal.abort())).toEqual({ status: 'failed' })
  expect(reader).not.toHaveBeenCalled()
  const response = ctx.llmBalance.get('fixture', new AbortController().signal)
  dispose()
  ctx.llm.registerAdapter(['fixture'], Object.assign(new Adapter(), { balance: reader }))
  pending.resolve({ status: 'plan', remaining: 80 })
  expect(await response).toEqual({ status: 'failed' })
  expect(await ctx.llmBalance.get('fixture', new AbortController().signal)).toEqual({ status: 'plan', remaining: 80 })
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
  expect(await ctx.llmBalance.get('fixture', new AbortController().signal)).toEqual({ status: 'timeout' })
  expect(timeout).toHaveBeenCalledWith(3000)
})

it('returns sanitized credential failures and rejects incomplete or oversized HTTP responses', async () => {
  const ctx = await setup()
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const adapter = new Adapter()
  adapter.balance = (_id, signal) => requestBalance('https://example.test/credits', {}, signal, () => ({ status: 'plan', remaining: 80 }))
  ctx.llm.registerAdapter(['fixture'], adapter)
  const read = () => ctx.llmBalance.get('fixture', new AbortController().signal)
  for (const [code, status] of [['MISSING_CREDENTIAL', 'missing'], ['INVALID_CREDENTIAL', 'auth'], ['AUTH', 'failed']] as const) {
    fetch.mockRejectedValueOnce(new LlmError('private diagnostic', code))
    expect(await read()).toEqual({ status })
  }
  for (const status of [401, 403, 500, 204]) {
    fetch.mockResolvedValueOnce(new Response(status === 204 ? null : 'private', { status }))
    expect(await read()).toEqual({ status: status === 401 || status === 403 ? 'auth' : 'failed' })
  }
  for (const body of ['invalid', JSON.stringify('a'.repeat(65536))]) {
    fetch.mockResolvedValueOnce(new Response(body))
    expect(await read()).toEqual({ status: 'failed' })
  }
  fetch.mockResolvedValueOnce(Response.json({}))
  expect(await read()).toEqual({ status: 'plan', remaining: 80 })
})
