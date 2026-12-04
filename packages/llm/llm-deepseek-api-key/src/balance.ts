/** DeepSeek API-key wallets. The Platform login has its own balance operation. */
import type { LlmBalanceResult, LlmWallet } from '@deepseek-ai/dsh-llm'

function amount(value: unknown): value is string {
  return typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
}

/**
 * Decode each settlement currency once and reject malformed decimal amounts.
 * @param body - JSON from the official balance endpoint.
 * @returns the provider's totals and funding sources, preserving each currency separately.
 */
export function deepSeekBalance(body: unknown): LlmBalanceResult {
  if (!body || typeof body !== 'object' || !('balance_infos' in body)
    || !Array.isArray(body.balance_infos) || !body.balance_infos.length) return { status: 'failed' }
  const wallets: LlmWallet[] = []
  const rows: unknown[] = body.balance_infos
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !('currency' in row) || (row.currency !== 'CNY' && row.currency !== 'USD')
      || !('total_balance' in row) || !amount(row.total_balance)
      || !('topped_up_balance' in row) || !amount(row.topped_up_balance)
      || !('granted_balance' in row) || !amount(row.granted_balance)
      || wallets.some(wallet => wallet.currency === row.currency)) return { status: 'failed' }
    wallets.push({ currency: row.currency, available: row.total_balance, paid: row.topped_up_balance, granted: row.granted_balance })
  }
  return { status: 'wallet', wallets }
}
