/** Sidebar account launcher and locally authoritative sign-out action. */
import { useEffect, useRef, useState } from 'react'
import {
  Toast, Menu, ICON_REGULAR_STROKE, IconEllipsisOutlineMedium, IconPaperPlaneOutlineRegular,
  IconSettingsOutlineRegular, IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import type { BalanceInjected } from './balances.ts'
import { balanceLevels, initialAlerts } from './balance-alerts.ts'
import { BalanceDialog } from './BalanceDialog.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

/** Account launcher composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected & BalanceInjected>

/** The signed-in label stays empty while the profile loads.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account menu launcher.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount,
  useBalances, openBalances, closeBalances, refreshBalances, saveAlerts,
  contactUs, showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  // The launcher outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const balances = useBalances(state => state)
  const alerts = balances.alerts ?? initialAlerts()
  const low = balances.rows.filter(row => balanceLevels(row, alerts).some(item => item.low))
  const [notice, setNotice] = useState<string>()
  const warned = useRef(new Set<string>())
  useEffect(() => {
    const newlyLow = low.find(row => !warned.current.has(row.id))
    warned.current = new Set(low.map(row => row.id))
    if (balances.phase !== 'closed' || !low.length) setNotice(undefined)
    else if (newlyLow) setNotice(newlyLow.id)
  }, [balances])
  const warning = low.find(row => row.id === notice)
  const warningLabel = t(warning?.result?.status === 'plan' ? 'lowQuota' : 'lowBalance')
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const profile = account.details?.profile
  const label = profile === undefined ? null : profile.status === 'ready'
    ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = async () => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }
  // The plugin's start publishes `loginFailed` before it rejects, so the dialog owns the report.
  const beginSignIn = (): void => { setOpen(false); void start().catch(() => undefined) }
  return <div className={css.root} data-inset={signedIn && wide}>
    {warning && <Toast text={`${warning.id === 'deepseek-account' ? t('balanceAccount') : warning.name} · ${warningLabel}`}
      actions={[{ label: t('apiBalances'), onClick: openBalances }]} onDone={() => { setNotice(undefined) }} />}
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={() => { setSignInNotice(0) }} />}
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={() => { setExpiryNotice(false) }} />}
    <Menu open={open} side="top" portal autoFocus className={css.anchor} listClassName={signedIn ? undefined : css.signedOutMenu}
      anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} data-signed-out={!signedIn} aria-label={t('menu')}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {signedIn
          ? <span className={css.avatar} data-avatar-status={account.avatar?.status}>
            <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} />
          </span>
          : <IconEllipsisOutlineMedium size={14} />}
        {low.length > 0 && <span className={css.dot} title={t('alertsTitle')} />}
        {wide && <span className={css.label}>{signedIn ? label : t('more')}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />,
          ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
        { id: 'balances', label: low.length ? `${t('apiBalances')} · ${low.length}` : t('apiBalances'), icon: <svg width="14" height="14" viewBox="0 0 16 16"
          fill="none" stroke="currentColor" strokeWidth={ICON_REGULAR_STROKE} aria-hidden="true">
          <path vectorEffect="non-scaling-stroke" strokeLinejoin="round" d="M13 4V2.5a1 1 0 0 0-1.2-1L3 3a1.8 1.8 0 0 0-1.5 1.8V12A2 2 0 0 0 3.5 14H13a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 13 4H2M14.5 7.5h-3a1.5 1.5 0 0 0 0 3h3" />
        </svg> },
        { id: 'contact', label: t('contactUs'), icon: <IconPaperPlaneOutlineRegular size={14} /> },
        ...(signedIn ? [{ id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy }]
          : [{ id: 'signin', label: t('signIn'), icon: <IconUserOutlineRegular size={14} /> }]),
      ]}
      onClose={() => { setOpen(false) }}
      onSelect={(id) => {
        if (id === 'settings') { setOpen(false); trigger.current?.focus(); openSettings() }
        else if (id === 'balances') { setOpen(false); trigger.current?.focus(); openBalances() }
        else if (id === 'contact') { setOpen(false); contactUs() }
        else if (id === 'signin') beginSignIn()
        else void requestSignOut()
      }} />
    {balances.phase !== 'closed' && <BalanceDialog saveAlerts={saveAlerts} state={balances} t={t} close={closeBalances}
      refresh={refreshBalances} configure={() => { closeBalances(); openSettings('models') }} />}
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={() => { showLogin(false) }} useApiKey={() => { showLogin(false); openOnboarding('deepseek-official') }} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={() => { setSignOutImpact(undefined) }} t={t} />}
  </div>
}
