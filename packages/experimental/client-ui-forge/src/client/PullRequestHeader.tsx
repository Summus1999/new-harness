/** Pull request status and failed-check reruns in the Session header. */

import { useState, type ComponentProps, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconFilesDiffOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular,
  Menu, MenuItemButton, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangeRequestRef, ForgeDescription } from '@deepseek-ai/dsh-experimental-forge/types'
import type { ForgePanelChangeRequest, ForgePanelState } from '../types.ts'
import { CheckMark, FAILURE, mergeStatus, openStatus, reviewOutcome } from './ChangeRequestCard.tsx'
import { CheckMenuItems, ChecksReadStatus, rerunOf, useBusy, useCompleteChecks } from './ChangeRequestOverview.tsx'
import type { ChangeRequestsSectionInjected } from './ChangeRequestsSection.tsx'
import type { ConnectionRowInjected } from './EnvironmentRows.tsx'
import { openOnLabel } from './forge-copy.ts'
import { ChangeRequestGlyph } from './glyphs.tsx'
import type { NS } from './locales.ts'
import { needsAttention, TONE_LABEL, toneOf } from './status.ts'
import overview from './ChangeRequestOverview.module.css'
import css from './PullRequestHeader.module.css'

/** Session panel actions shared with the header. */
export type PullRequestHeaderInjected = ConnectionRowInjected & Pick<ChangeRequestsSectionInjected,
  'refresh' | 'readChecks' | 'rerunChecks' | 'openLink' | 'viewChanges'>

/** Header utility props. */
export type PullRequestHeaderProps = PropsRuntime<'conversation.session.header.utilities'>
  & InjectFace<PullRequestHeaderInjected> & PropsLocale<typeof NS>

type Pull = ForgePanelChangeRequest & { readonly ref: ChangeRequestRef; readonly forge: ForgeDescription }

function currentPull(state: ForgePanelState, pulls: readonly Pull[], selected: string | undefined): Pull | undefined {
  const chosen = pulls.find(entry => entry.url === selected)
  if (chosen !== undefined || pulls.length === 1) return chosen ?? pulls[0]
  const branch = state.checkout.state === 'ready' ? state.checkout.checkout.branch : null
  const repo = state.repository
  const open = pulls.filter(entry => entry.snapshot?.state === 'open')
  const matching = open.filter(({ ref: { repository }, snapshot }) => repository.host === repo?.host
    && repository.owner === repo.owner && repository.name === repo.name && snapshot?.headBranch === branch)
  if (matching.length === 1) return matching[0]
  const created = open.filter(entry => entry.origin === 'created')
  return created.length === 1 ? created[0] : undefined
}

function repositoryOf({ ref: { repository } }: Pull): string {
  return `${repository.host}/${repository.owner}/${repository.name}`
}

function HeaderChecks({ readChecks, ...props }: ComponentProps<typeof CheckMenuItems> & Pick<PullRequestHeaderInjected, 'readChecks'>): ReactNode {
  const { displayed, read, retry } = useCompleteChecks(props.snapshot, true, readChecks)
  const denied = !displayed.canRerunChecks && displayed.checks.some(check => check.state === 'failure' && check.rerun !== null)
  return (
    <>
      {denied && <div className={overview.menuStatus}>{props.t('header.noRerunPermission')}</div>}
      <CheckMenuItems {...props} snapshot={displayed} rerunChecks={displayed.checksTruncated ? undefined : props.rerunChecks} />
      <ChecksReadStatus read={read} retry={retry} t={props.t} />
    </>
  )
}

/**
 * Show a single rerun target only after a unique match or an explicit choice.
 * @param props - Session panel subscription, actions and copy.
 * @returns the status menu and any direct rerun, or nothing without a bound pull request.
 */
export function PullRequestHeader({
  usePanel, refresh, reconnect, readChecks, rerunChecks, openLink, viewChanges, t,
}: PullRequestHeaderProps): ReactNode {
  const { state, disconnected } = usePanel(value => value)
  const [selected, select] = useState<string>()
  const [open, setOpen] = useState(false)
  const [busy, run] = useBusy()
  if (state === null) return null
  const pulls = state.changeRequests.filter((entry): entry is Pull => entry.ref !== null && entry.forge?.changeRequestNoun === 'pull-request')
  if (pulls.length === 0) return null
  const entry = currentPull(state, pulls, selected)
  const close = (): void => { setOpen(false) }
  const name = (pull: Pull): string => t('change.number', { number: pull.ref.number })
  const notice = (pull: Pull): string | undefined => disconnected ? t('connection.title')
    : pull.update !== null && 'failure' in pull.update ? t(FAILURE[pull.update.failure.code]) : undefined
  const summary = (pull: Pull): string => notice(pull) ?? (pull.snapshot?.state === 'open'
    ? openStatus(pull.snapshot, t) : t(TONE_LABEL[toneOf(pull.snapshot)]))
  const snapshot = entry?.snapshot
  const error = entry && notice(entry)
  const rerun = snapshot && !error && !snapshot.checksTruncated ? rerunOf(snapshot, rerunChecks) : undefined
  const count = pulls.filter(needsAttention).length
  const title = entry ? name(entry) : `${t('noun.pullRequest')} · ${pulls.length}`
  const status = entry ? summary(entry) : count ? t('header.blocked', { count }) : t('tab.title')
  const tone = entry ? toneOf(error ? null : snapshot ?? null) : count ? 'blocked' : 'unknown'
  return (
    <div className={css.header} data-forge-pr-header="">
      <Menu open={open} onClose={close} portal dense align="end" listClassName={overview.menu} anchor={(
        <Tooltip label={entry ? `${repositoryOf(entry)} ${title} · ${status}` : status} side="bottom" disabled={open}>
          <Button size="sm" aria-label={`${title} · ${status}`} aria-haspopup="menu" aria-expanded={open}
            onClick={() => { setOpen(!open) }}>
            <ChangeRequestGlyph tone={tone} />
            {title}
            {entry && !error && <CheckMark snapshot={entry.snapshot} />}
            <span className={css.status}>{status}</span>
            <IconChevronDownOutlineRegular size={12} />
          </Button>
        </Tooltip>
      )}>
        {entry && (
          <>
            <div className={css.details}>
              <span>{repositoryOf(entry)}</span>
              <strong>{snapshot?.title} {title}</strong>
              {snapshot && <span>{`${snapshot.headBranch} → ${snapshot.baseBranch} · ${snapshot.headSha.slice(0, 7)}`}</span>}
              {snapshot?.state === 'open' && !error && <span>{`${reviewOutcome(snapshot, t).value} · ${mergeStatus(snapshot, t)}`}</span>}
              <span>{status}</span>
            </div>
            {error && (
              <MenuItemButton onSelect={() => {
                close()
                if (disconnected) reconnect()
                else void refresh()
              }}>{t('retry')}</MenuItemButton>
            )}
            {snapshot?.state === 'open' && !error && (
              <HeaderChecks key={entry.url} entry={entry} snapshot={snapshot} readChecks={readChecks} rerunChecks={rerunChecks}
                openLink={openLink} close={close} busy={busy} run={run} t={t} />
            )}
            {snapshot && (
              <MenuItemButton separatorBefore icon={<IconFilesDiffOutlineRegular size={14} />}
                onSelect={() => { close(); viewChanges(entry) }}>
                {t('change.viewChanges')}
              </MenuItemButton>
            )}
            <MenuItemButton icon={<IconRightUpOutlineRegular size={14} />} onSelect={() => { close(); openLink(entry.url) }}>
              {openOnLabel(t, entry.forge.label)}
            </MenuItemButton>
          </>
        )}
        {pulls.filter(pull => pull !== entry).map(pull => (
          <MenuItemButton key={pull.url} icon={<ChangeRequestGlyph tone={toneOf(pull.snapshot)} />} onSelect={() => { select(pull.url) }}>
            <span className={css.choice}>
              <span>{`${name(pull)} · ${summary(pull)}`}</span>
              <span>{repositoryOf(pull)}</span>
            </span>
          </MenuItemButton>
        ))}
      </Menu>
      {entry && snapshot && rerun && (
        <Button size="sm" className={css.rerun} variant="outline" disabled={busy} icon={<IconRefreshOutlineRegular size={14} />}
          onClick={() => { close(); run(() => rerun(entry, { headSha: snapshot.headSha })) }}>
          {t('checks.rerunFailed')}
        </Button>
      )}
    </div>
  )
}
