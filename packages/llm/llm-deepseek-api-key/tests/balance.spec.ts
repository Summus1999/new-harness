/** The API-key balance query uses the active official connection and never returns provider diagnostics. */
import { Context } from '@deepseek-ai/cordis'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import * as ApiKey from '../src/index.ts'
import { deepSeekBalance } from '../src/balance.ts'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const wallet = { currency: 'CNY', total_balance: '0.005', topped_up_balance: '0.004', granted_balance: '0.001' }

it('reads separate wallets under the configured key and withdraws the reader with its route', async () => {
  const ctx = new Context()
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ balance_infos: [wallet, { ...wallet, currency: 'USD' }], extra: 'private' }))
  vi.stubGlobal('fetch', fetch)
  vi.stubEnv('BALANCE_FIXTURE_KEY', 'fixture')
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeepSeekAuth)
    const route = await ctx.plugin(ApiKey, { apiKeyEnv: 'BALANCE_FIXTURE_KEY', baseURL: 'https://api.deepseek.com/anthropic', models: [{ id: 'fixture' }] })
    expect(ctx.llmBalance.list()).toEqual({ providers: [{ id: 'deepseek-official', name: 'DeepSeek API' }], maxAgeMs: 60000, concurrency: 4 })
    expect(fetch).not.toHaveBeenCalled()
    const read = () => ctx.llmBalance.get('deepseek-official', new AbortController().signal)
    expect(await read()).toEqual({ status: 'wallet', wallets: ['CNY', 'USD'].map(currency => ({
      currency, available: '0.005', paid: '0.004', granted: '0.001',
    })) })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://api.deepseek.com/user/balance')
    expect(init?.redirect).toBe('error')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer fixture')
    expect(headers.get('user-agent')).toContain('deepseek-harness')
    vi.stubEnv('BALANCE_FIXTURE_KEY', undefined)
    expect(await read()).toEqual({ status: 'missing' })
    await route.dispose()
    expect(await read()).toEqual({ status: 'unsupported' })
    await ctx.plugin(ApiKey, { baseURL: 'https://example.test/anthropic' })
    expect(await read()).toEqual({ status: 'unsupported' })
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { await ctx.fiber.dispose() }
})

it.each([null, {}, { balance_infos: [] }, ...[null, {}, { ...wallet, currency: 'EUR' }, { ...wallet, total_balance: 'NaN' },
  { ...wallet, topped_up_balance: 3 }, { ...wallet, granted_balance: 'bad' }, wallet].map(row => ({ balance_infos: [wallet, row] }))])(
  'rejects an incomplete or ambiguous wallet response %j', (body) => {
    expect(deepSeekBalance(body)).toEqual({ status: 'failed' })
  })
