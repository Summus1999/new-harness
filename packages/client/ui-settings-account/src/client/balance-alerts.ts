/** Device-local balance preferences. Readings and credentials never enter this store. */
import { Big } from 'big.js'
import type { BalanceRow } from './balances.ts'

const storageKey = 'dsh.balance-alerts.v1'
const defaults = { CNY: '10', USD: '2', '%': '10' }
type Unit = keyof typeof defaults
type Level = { key: string; unit: Unit; value: string; threshold: string; low: boolean }

/** Independent thresholds for each provider route and settlement unit. */
export interface BalanceAlerts {
  enabled: boolean
  thresholds: Record<string, string>
}

/**
 * Enable alerts until the user chooses otherwise.
 * @returns a fresh preference record.
 */
export function initialAlerts(): BalanceAlerts {
  return { enabled: true, thresholds: {} }
}

/**
 * Accept a dot or comma as the decimal separator.
 * @param value - decimal input without a currency sign.
 * @param unit - original currency or remaining plan percentage.
 * @returns whether the input has at most two decimals and is in range.
 */
export function validThreshold(value: string, unit: Unit): boolean {
  return /^\d{1,10}(?:[.,]\d{1,2})?$/.test(value) && (unit !== '%' || Number(value.replace(',', '.')) <= 100)
}

/**
 * Load device settings.
 * @returns saved choices or defaults if browser storage is unavailable or invalid.
 */
export function readAlerts(): BalanceAlerts {
  const result = initialAlerts()
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (data && typeof data === 'object' && 'enabled' in data && typeof data.enabled === 'boolean'
      && 'thresholds' in data && data.thresholds && typeof data.thresholds === 'object') {
      result.enabled = data.enabled
      for (const [key, value] of Object.entries(data.thresholds)) {
        const unit = key.split('/')[1]
        if ((unit === 'CNY' || unit === 'USD' || unit === '%') && typeof value === 'string' && validThreshold(value, unit)) {
          result.thresholds[key] = value.replace(',', '.')
        }
      }
    }
  } catch (_unavailable) {
    // A private window or a malformed value must not prevent the account menu from mounting.
    return initialAlerts()
  }
  return result
}

/**
 * Persist threshold choices without account data.
 * @param alerts - validated preferences.
 * @returns false when browser storage refused the change.
 */
export function writeAlerts(alerts: BalanceAlerts): boolean {
  try { localStorage.setItem(storageKey, JSON.stringify(alerts)) }
  catch (_unavailable) { return false }
  return true
}

/**
 * Compare each unrounded reading with its own threshold.
 * @param row - one provider reading.
 * @param alerts - thresholds saved on this device.
 * @returns the displayed amounts, their thresholds and which ones are low.
 */
export function balanceLevels(row: BalanceRow, alerts: BalanceAlerts): Level[] {
  const { result } = row
  const level = (unit: Unit, value: string) => {
    const key = `${row.id}/${unit}`
    const threshold = alerts.thresholds[key] ?? defaults[unit]
    const low = alerts.enabled && !row.loading && !row.error && new Big(threshold).gt(0) && new Big(value).lt(threshold)
    return { key, unit, value, threshold, low }
  }
  if (result?.status === 'account') return (result.paid.length ? result.paid : result.granted).map(w => level(w.currency, w.balance))
  if (result?.status === 'wallet') return result.wallets.map(w => level(w.currency, w.available))
  if (result?.status === 'plan') return [level('%', String(result.remaining))]
  return []
}
