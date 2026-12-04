/** Provider-owned billing destinations and response decoders for pi-ai routes. */
import type { LlmBalanceResult } from '@deepseek-ai/dsh-llm'

function numeric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function kimi(body: unknown, currency: 'CNY' | 'USD'): LlmBalanceResult {
  if (!body || typeof body !== 'object' || !('data' in body)) return { status: 'failed' }
  const data = body.data
  if (!data || typeof data !== 'object'
    || !('available_balance' in data) || !numeric(data.available_balance)
    || !('cash_balance' in data) || !numeric(data.cash_balance)
    || !('voucher_balance' in data) || !numeric(data.voucher_balance)) return { status: 'failed' }
  return { status: 'wallet', wallets: [{
    currency, available: String(data.available_balance), paid: String(data.cash_balance), granted: String(data.voucher_balance),
  }] }
}

type Billing = Extract<LlmBalanceResult, { status: 'billing' }>

function percent(value: unknown): value is number {
  return numeric(value) && value >= 0 && value <= 100
}

function glm(body: unknown, console: Billing['console']): LlmBalanceResult {
  if (!body || typeof body !== 'object' || !('data' in body)) return { status: 'failed' }
  const data = body.data
  if (!data || typeof data !== 'object' || !('limits' in data) || !Array.isArray(data.limits)) return { status: 'billing', console }
  const limits: unknown[] = data.limits
  const remaining: number[] = []
  for (const item of limits) {
    if (!item || typeof item !== 'object' || !('type' in item) || item.type !== 'TOKENS_LIMIT') continue
    if (!('percentage' in item) || !percent(item.percentage)) return { status: 'failed' }
    remaining.push(Number((100 - item.percentage).toFixed(8)))
  }
  return remaining.length ? { status: 'plan', remaining: Math.min(...remaining) } : { status: 'billing', console }
}

function miniMax(body: unknown, currency: 'CNY' | 'USD', plan: boolean): LlmBalanceResult {
  if (!body || typeof body !== 'object' || !('base_resp' in body)) return { status: 'failed' }
  const base = body.base_resp
  if (!base || typeof base !== 'object' || !('status_code' in base) || base.status_code !== 0) return { status: 'failed' }
  if (!plan) {
    if (!('available_amount' in body) || typeof body.available_amount !== 'string'
      || !/^-?\d+(?:\.\d+)?$/.test(body.available_amount)) return { status: 'failed' }
    return { status: 'wallet', wallets: [{ currency, available: body.available_amount }] }
  }
  if (!('model_remains' in body) || !Array.isArray(body.model_remains)) return { status: 'failed' }
  const models: unknown[] = body.model_remains
  for (const row of models) {
    if (!row || typeof row !== 'object' || !('model_name' in row) || row.model_name !== 'general') continue
    const values = ['current_interval_remaining_percent' in row && row.current_interval_remaining_percent,
      'current_weekly_remaining_percent' in row && row.current_weekly_remaining_percent].filter(percent)
    if (values.length) return { status: 'plan', remaining: Math.min(...values) }
  }
  return { status: 'billing', console: currency === 'CNY' ? 'minimax-cn' : 'minimax' }
}

interface Endpoint {
  url: string
  authorization: string
  decode: (body: unknown) => LlmBalanceResult
}

/** A route resolves its endpoint with the same credential that selected the account or plan. */
type Target = (key: string) => Endpoint

/**
 * Match the route and all effective model origins before reading credentials.
 * @param provider - registered pi-ai route.
 * @param origins - all effective model origins for this route.
 * @returns a trusted destination or a local status.
 */
export function billingTarget(provider: string, origins: Set<string>): Target | LlmBalanceResult {
  const only = (origin: string) => origins.size === 1 && origins.has(origin)
  const cn = provider === 'moonshotai-cn'
  if ((cn || provider === 'moonshotai') && only(cn ? 'https://api.moonshot.cn' : 'https://api.moonshot.ai')) {
    return key => ({
      url: cn ? 'https://api.moonshot.cn/v1/users/me/balance' : 'https://api.moonshot.ai/v1/users/me/balance',
      authorization: `Bearer ${key}`, decode: body => kimi(body, cn ? 'CNY' : 'USD'),
    })
  }
  if (['zai', 'zai-coding-cn', 'zhipu', 'glm'].includes(provider)) {
    const domestic = only('https://open.bigmodel.cn')
    if (domestic || only('https://api.z.ai')) {
      const origin = domestic ? 'https://open.bigmodel.cn' : 'https://api.z.ai'
      return key => ({
        url: `${origin}/api/monitor/usage/quota/limit`, authorization: key, decode: body => glm(body, domestic ? 'zhipu' : 'zai'),
      })
    }
  }
  if (provider === 'minimax-cn' || provider === 'minimax') {
    const domestic = provider === 'minimax-cn'
    const origin = domestic ? (only('https://api.minimax.cn') ? 'https://api.minimax.cn' : 'https://api.minimaxi.com') : 'https://api.minimax.io'
    if (only(origin)) return (key) => {
      const plan = !key.startsWith('sk-api-')
      return {
        url: origin + (plan ? '/v1/token_plan/remains' : '/account/query_balance'),
        authorization: `Bearer ${key}`, decode: body => miniMax(body, domestic ? 'CNY' : 'USD', plan),
      }
    }
  }
  if (provider === 'openai' && only('https://api.openai.com')) return { status: 'billing', console: 'openai' }
  if (provider === 'anthropic' && only('https://api.anthropic.com')) return { status: 'billing', console: 'anthropic' }
  if (provider === 'google' && only('https://generativelanguage.googleapis.com')) return { status: 'billing', console: 'google' }
  return { status: 'unsupported' }
}
