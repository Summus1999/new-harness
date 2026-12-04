/** Provider balances and plan quotas, with independent refresh feedback. */
import { useState } from 'react'
import {
  IconChevronDownOutlineRegular, IconCloseOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular, Modal, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BalanceRow, BalanceState } from './balances.ts'
import { balanceLevels, initialAlerts, validThreshold, type BalanceAlerts } from './balance-alerts.ts'
import { formatBalance } from './formatBalance.ts'
import type { AccountKey } from './locales.ts'
import css from './BalanceDialog.module.css'

const billing = {
  openai: 'https://platform.openai.com/settings/organization/billing/overview',
  anthropic: 'https://platform.claude.com/spending/billing',
  google: 'https://aistudio.google.com/billing',
  zai: 'https://z.ai/manage-apikey/billing',
  zhipu: 'https://bigmodel.cn/finance/overview',
  minimax: 'https://platform.minimax.io/console/recharge-records',
  'minimax-cn': 'https://platform.minimax.cn/console/recharge-records',
}

type Translate = (key: AccountKey) => string
function money(value: string, currency: 'CNY' | 'USD') {
  return formatBalance(value, currency === 'CNY' ? '¥' : '$')
}

function amounts(row: BalanceRow, t: Translate, alerts: BalanceAlerts) {
  const { result, id } = row
  const levels = balanceLevels(row, alerts)
  const details: { label: string; value: string }[] = []
  const totals = levels.map(item => item.unit === '%' ? `${item.value}%` : money(item.value, item.unit))
  let label = ''
  if (result?.status === 'wallet') {
    label = t('availableFunds')
    const kimi = id === 'moonshotai' || id === 'moonshotai-cn'
    for (const wallet of result.wallets) {
      if (wallet.paid !== undefined) details.push({ label: t(kimi ? 'cashBalance' : 'balance'), value: money(wallet.paid, wallet.currency) })
      if (wallet.granted !== undefined) details.push({ label: t(kimi ? 'voucherBalance' : 'bonusBalance'), value: money(wallet.granted, wallet.currency) })
    }
  } else if (result?.status === 'account') {
    label = t(result.paid.length ? 'balance' : 'bonusBalance')
    if (result.paid.length) {
      for (const wallet of result.granted) details.push({ label: t('bonusBalance'), value: money(wallet.balance, wallet.currency) })
    }
  } else if (result?.status === 'plan') label = t('planRemaining')
  else if (result?.status === 'unsupported') label = t('notSupported')
  return { totals, label, details, low: levels.some(level => level.low) }
}

function AlertEditor({ rows, alerts, t, save, done }: {
  rows: BalanceRow[]
  alerts: BalanceAlerts
  t: Translate
  save: (next: BalanceAlerts) => boolean
  done: () => void
}) {
  const [enabled, setEnabled] = useState(alerts.enabled)
  const [draft, setDraft] = useState(alerts.thresholds)
  const [failed, setFailed] = useState(false)
  const fields = rows.flatMap(row => balanceLevels(row, alerts).map(level => ({
    ...level, name: row.id === 'deepseek-account' ? t('balanceAccount') : row.name,
  })))
  const invalid = enabled && fields.some(field => !validThreshold(draft[field.key] ?? field.threshold, field.unit))
  return <form className={css.editor} onSubmit={(event) => {
    event.preventDefault()
    if (invalid) return
    const thresholds = { ...alerts.thresholds }
    if (enabled) {
      for (const field of fields) thresholds[field.key] = (draft[field.key] ?? field.threshold).replace(',', '.')
    }
    if (save({ enabled, thresholds })) done()
    else setFailed(true)
  }}>
    <div className={css.detail}><strong>{t('alertsTitle')}</strong>
      <Switch checked={enabled} onChange={setEnabled} label={t('alertsTitle')} />
    </div>
    <p className={css.hint}>{t(fields.length ? 'alertsHint' : 'alertsUnavailable')}</p>
    {enabled && fields.map(({ key, name, threshold, unit }) => <label className={css.field} key={key}>
      <span>{name}</span>
      <span className={css.inputBox}>
        <input inputMode="decimal" value={draft[key] ?? threshold} aria-label={`${name} ${unit}`}
          aria-invalid={!validThreshold(draft[key] ?? threshold, unit)}
          onChange={(event) => { setDraft({ ...draft, [key]: event.currentTarget.value }) }} />
        {unit}
      </span>
    </label>)}
    {(invalid || failed) && <div role="alert" className={css.error}>{t(invalid ? 'alertsInvalid' : 'alertsFailed')}</div>}
    <div className={css.buttons}>
      <button type="button" className={css.refresh} onClick={done}>{t('cancel')}</button>
      <button type="submit" className={css.save} disabled={invalid}>{t('alertsSave')}</button>
    </div>
  </form>
}

function ProviderRow({ row, retry, configure, t, busy, alerts }: {
  row: BalanceRow
  retry: () => void
  configure: () => void
  t: Translate
  busy: boolean
  alerts: BalanceAlerts
}) {
  const [expanded, setExpanded] = useState(false)
  const { totals, label, details, low } = amounts(row, t, alerts)
  const action = row.error === 'auth' ? configure : retry
  const error = row.error === 'auth' ? t('checkKey') : row.error === 'timeout' ? t('balanceTimeout') : t('balanceFailed')
  const name = row.id === 'deepseek-account' ? t('balanceAccount') : row.name
  const content = <>
    <span className={css.info}>
      <span className={css.name}>{name}{row.current && <span className={css.current}>{t('currentRoute')}</span>}
        {low && <span className={css.warning}>{t(row.result?.status === 'plan' ? 'lowQuota' : 'lowBalance')}</span>}
      </span>
      <span className={css.caption}>
        {row.loading ? t('loading') : row.error ? <span className={css.error}>{error}</span> : label}
        {!row.loading && totals.length > 0 && row.updated !== undefined && <>
          {' · '}{row.error && t('lastRead')}{' '}{new Date(row.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </>}
      </span>
    </span>
    {row.loading && !row.result && <span className={css.skeleton} />}
    {totals.length > 0 && <span className={css.amount} data-low={low} data-stale={!!row.error}>{totals.join(' / ')}</span>}
  </>
  const canExpand = details.length > 0 && !row.error
  return <div className={css.row} aria-busy={row.loading}>
    {canExpand ? <button type="button" className={css.main} aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
      {content}<IconChevronDownOutlineRegular size={14} className={css.chevron} />
    </button> : <div className={css.main}>
      {content}
      {row.error ? <button type="button" className={css.action} disabled={busy} onClick={action}>
        {t(row.error === 'auth' ? 'setupModels' : 'platformRetry')}
      </button> : row.result?.status === 'billing' && <a className={css.action}
        href={billing[row.result.console]} target="_blank" rel="noreferrer">
        {t('checkBill')}<IconRightUpOutlineRegular size={14} />
      </a>}
    </div>}
    {expanded && canExpand && <div className={css.details}>
      {details.map(item => <div className={css.detail} key={item.label + item.value}>
        <span>{item.label}</span><span>{item.value}</span>
      </div>)}
    </div>}
  </div>
}

/** @param props - current provider rows, localized copy and panel actions. @returns the modal balance list. */
export function BalanceDialog({ state, close, refresh, configure, t, saveAlerts }: {
  state: BalanceState
  saveAlerts: (next: BalanceAlerts) => boolean
  close: () => void
  refresh: (provider?: string) => void
  configure: () => void
  t: Translate
}) {
  const [editing, setEditing] = useState(false)
  const alerts = state.alerts ?? initialAlerts()
  const busy = state.phase === 'loading' || state.rows.some(row => row.loading)
  const rows = state.rows.filter(row => row.result?.status !== 'missing')
  return <Modal open headless title={t('apiBalances')} onClose={close} className={css.dialog as string}>
    <div className={css.head}>
      <h2 className={css.title}>{t('apiBalances')}</h2>
      {!editing && <button type="button" className={css.refresh} disabled={busy} onClick={() => { refresh() }}>
        <IconRefreshOutlineRegular size={14} />{t('refreshAll')}
      </button>}
      <button type="button" className={css.close} onClick={close} aria-label={t('close')}><IconCloseOutlineRegular size={14} /></button>
    </div>
    {editing ? <AlertEditor alerts={alerts} rows={rows} t={t} save={saveAlerts} done={() => { setEditing(false) }} /> : <>
      <div className={css.list} aria-live="polite">
        {state.phase === 'failed' && <div role="alert" className={css.notice}>{t('balanceFailed')}
          <button type="button" className={css.action} onClick={() => { refresh() }}>{t('platformRetry')}</button>
        </div>}
        {rows.length === 0 && state.phase === 'loading' && <div className={css.notice}>{t('loading')}</div>}
        {rows.length === 0 && state.phase === 'ready' && <div className={css.notice}>{t('emptyBalances')}
          <button type="button" className={css.action} onClick={configure}>{t('setupModels')}</button>
        </div>}
        {rows.map(row => <ProviderRow key={row.id} row={row} alerts={alerts} busy={busy} t={t}
          configure={configure} retry={() => { refresh(row.id) }} />)}
      </div>
      <button className={css.footer} type="button" disabled={busy} onClick={() => { setEditing(true) }}>
        {t('alertsTitle')}<span>{t(alerts.enabled ? 'alertsOn' : 'alertsOff')}<IconChevronDownOutlineRegular size={14} /></span>
      </button>
    </>}
  </Modal>
}
