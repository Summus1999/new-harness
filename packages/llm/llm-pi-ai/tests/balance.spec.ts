/** Billing reads use the active route's credential and fixed regional endpoint. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import * as PiAi from '../src/index.ts'
import { billingTarget } from '../src/balance.ts'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('separates regional Kimi and MiniMax accounts, GLM quotas and console-only providers', async () => {
  const ctx = new Context()
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ data: { available_balance: 7.25, cash_balance: -1, voucher_balance: 7.25 } }))
  vi.stubGlobal('fetch', fetch)
  vi.stubEnv('MOONSHOT_API_KEY', 'ambient')
  vi.stubEnv('BALANCE_TEST', 'sk-api-fixture')
  const config = { apiKeyEnv: 'BALANCE_TEST' }
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(PiAi, { providers: {
      'moonshotai-cn': config, moonshotai: {}, minimax: config, 'minimax-cn': config, zai: config, 'zai-coding-cn': config,
      openai: {}, anthropic: {}, google: {}, openrouter: {},
    } })
    const read = (id: string) => ctx.llmBalance.get(id, new AbortController().signal)
    for (const [id, currency, domain, key] of [['moonshotai-cn', 'CNY', 'cn', 'sk-api-fixture'], ['moonshotai', 'USD', 'ai', 'ambient']] as const) {
      expect(await read(id)).toEqual({ status: 'wallet', wallets: [{ currency, available: '7.25', paid: '-1', granted: '7.25' }] })
      const [url, init] = fetch.mock.calls.at(-1)!
      expect(url).toBe(`https://api.moonshot.${domain}/v1/users/me/balance`)
      expect(init?.redirect).toBe('error')
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`)
    }
    for (const [id, currency, domain] of [['minimax-cn', 'CNY', 'minimaxi.com'], ['minimax', 'USD', 'minimax.io']] as const) {
      fetch.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 0 }, available_amount: '8.25' }))
      expect(await read(id)).toEqual({ status: 'wallet', wallets: [{ currency, available: '8.25' }] })
      expect(fetch.mock.calls.at(-1)![0]).toBe(`https://api.${domain}/account/query_balance`)
    }
    for (const [id, domain] of [['zai-coding-cn', 'open.bigmodel.cn'], ['zai', 'api.z.ai']] as const) {
      fetch.mockResolvedValueOnce(Response.json({ data: { limits: [
        { type: 'TIME_LIMIT', percentage: 100 }, { type: 'TOKENS_LIMIT', percentage: 40 }, { type: 'TOKENS_LIMIT', percentage: 95 },
      ] } }))
      expect(await read(id)).toEqual({ status: 'plan', remaining: 5 })
      const [url, init] = fetch.mock.calls.at(-1)!
      expect(url).toBe(`https://${domain}/api/monitor/usage/quota/limit`)
      expect(new Headers(init?.headers).get('authorization')).toBe('sk-api-fixture')
    }
    for (const id of ['openai', 'anthropic', 'google']) expect(await read(id)).toEqual({ status: 'billing', console: id })
    expect(await read('openrouter')).toEqual({ status: 'unsupported' })
    expect(fetch).toHaveBeenCalledTimes(6)
  } finally { await ctx.fiber.dispose() }
})

function endpoint(id: string, origin: string, key = 'fixture') {
  const target = billingTarget(id, new Set([origin]))
  if (typeof target !== 'function') throw new Error('missing official target')
  return target(key)
}

it('uses only explicit remaining percentages from the general MiniMax plan', () => {
  const target = endpoint('minimax-cn', 'https://api.minimax.cn')
  expect(target.url).toBe('https://api.minimax.cn/v1/token_plan/remains')
  const base = { base_resp: { status_code: 0 } }
  const row = { model_name: 'general', current_interval_remaining_percent: 12, current_weekly_remaining_percent: 7 }
  expect(target.decode({ ...base, model_remains: [null, { model_name: 'video' }, row] })).toEqual({ status: 'plan', remaining: 7 })
  expect(target.decode({ ...base, model_remains: [{ model_name: 'general' }] })).toEqual({ status: 'billing', console: 'minimax-cn' })
  expect(endpoint('minimax', 'https://api.minimax.io').decode({ ...base, model_remains: [] })).toEqual({ status: 'billing', console: 'minimax' })
  expect(endpoint('minimax', 'https://api.minimax.io', 'sk-api-test').decode(base)).toEqual({ status: 'failed' })
  for (const body of [null, {}, { base_resp: { status_code: 1004 } }, base]) expect(target.decode(body)).toEqual({ status: 'failed' })
})

it('never queries excluded vendors or mixed origins and never turns invalid amounts into zero', () => {
  for (const origins of [['https://gateway.example'], ['https://api.moonshot.ai', 'https://other.example']]) {
    expect(billingTarget('moonshotai', new Set(origins))).toEqual({ status: 'unsupported' })
  }
  expect(billingTarget('zai', new Set(['https://example.test']))).toEqual({ status: 'unsupported' })
  expect(billingTarget('minimax', new Set(['https://api.minimax.cn']))).toEqual({ status: 'unsupported' })
  const target = endpoint('zai', 'https://api.z.ai')
  expect(target.decode({ data: null })).toEqual({ status: 'billing', console: 'zai' })
  expect(target.decode({ data: { limits: [] } })).toEqual({ status: 'billing', console: 'zai' })
  expect(target.decode({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 110 }] } })).toEqual({ status: 'failed' })
  expect(target.decode({})).toEqual({ status: 'failed' })
  for (const body of [null, {}, { data: null }, { data: { available_balance: 'bad' } }]) {
    expect(endpoint('moonshotai', 'https://api.moonshot.ai').decode(body)).toEqual({ status: 'failed' })
  }
})
