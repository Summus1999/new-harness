/** Real Web balance queries with fixed provider responses and no model calls. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

it('opens balances while signed out, preserves stale readings and retries one provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-web-balances-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profiles', 'scaffold')
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'cordis.patch.yml'), `- id: llm-deepseek
  config:
    apiKeyEnv: DSH_FIXTURE_BALANCE
    baseURL: https://api.deepseek.com/anthropic
    models:
      - id: deepseek-v4-flash
- id: llm-pi-ai
  config:
    providers:
      moonshotai-cn:
        displayName: Kimi API
        apiKeyEnv: DSH_FIXTURE_BALANCE
      zai-coding-cn:
        displayName: GLM
        apiKeyEnv: DSH_FIXTURE_BALANCE
      minimax:
        displayName: MiniMax
        apiKeyEnv: DSH_FIXTURE_BALANCE
      google:
        displayName: Gemini
        apiKeyEnv: DSH_FIXTURE_BALANCE
      anthropic:
        displayName: Claude
        apiKeyEnv: DSH_FIXTURE_BALANCE
      openrouter:
        displayName: OpenRouter
        apiKeyEnv: DSH_FIXTURE_BALANCE
      openai:
        displayName: GPT
        apiKeyEnv: DSH_FIXTURE_BALANCE
`)
  vi.stubEnv('DSH_FIXTURE_BALANCE', 'sk-api-fixture-only')
  onTestFinished(() => { vi.unstubAllEnvs() })
  let kimi = 0
  let glm = 0
  const original = globalThis.fetch
  const query = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url === 'https://api.deepseek.com/user/balance') {
      return Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '86.20', topped_up_balance: '80', granted_balance: '6.20' }] })
    }
    if (url.startsWith('https://api.deepseek.com/')) throw new Error('unexpected DeepSeek request')
    if (url === 'https://api.moonshot.cn/v1/users/me/balance') {
      if (++kimi === 2) return new Response(null, { status: 503 })
      return Response.json({ data: { available_balance: 23.5, cash_balance: 20, voucher_balance: 3.5 } })
    }
    if (url === 'https://open.bigmodel.cn/api/monitor/usage/quota/limit') {
      glm++
      return Response.json({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 67 }] } })
    }
    if (url === 'https://api.minimax.io/account/query_balance') {
      return Response.json({ base_resp: { status_code: 0 }, available_amount: '7.25' })
    }
    if (url.startsWith('https://')) throw new Error('unexpected external request')
    return original(input, init)
  })
  onTestFinished(() => { query.mockRestore() })
  const scaffold = await launchWebScaffold({ harnessHome: home, deepSeekMissingCredential: true })
  onTestFinished(() => scaffold.close())
  const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 840 }, locale: ZH_BROWSER_LOCALE })
  const output = process.env.DSH_SETTINGS_NAV_SCREENSHOTS
  if (output) await mkdir(output, { recursive: true })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const menu = page.getByRole('button', { name: '账号菜单', exact: true })
  await menu.click()
  const entry = page.getByRole('menuitem', { name: 'API 余额' })
  await entry.waitFor()
  if (output) await page.getByRole('menu').screenshot({ path: join(output, 'menu.png') })
  expect([kimi, glm]).toEqual([0, 0])
  await entry.click()
  const dialog = page.getByRole('dialog', { name: 'API 余额' })
  await dialog.getByText('¥23.50').waitFor()
  await dialog.getByText('$7.25').waitFor()
  await dialog.getByText('¥86.20').waitFor()
  await dialog.getByText('33%').waitFor()
  expect(await dialog.getByText('OpenRouter').count()).toBe(0)
  expect(await dialog.getByRole('link', { name: '查看账单' }).count()).toBe(3)
  await dialog.getByRole('button', { name: /低余额提醒/ }).click()
  const threshold = dialog.getByRole('textbox', { name: 'Kimi API CNY' })
  await threshold.fill('30')
  if (output) await dialog.screenshot({ animations: 'disabled', path: join(output, 'thresholds.png') })
  await dialog.getByRole('button', { name: '保存' }).click()
  await dialog.getByText('余额偏低').waitFor()
  await dialog.getByRole('button', { name: /Kimi API/ }).click()
  await dialog.getByText('¥3.50').waitFor()
  await page.mouse.move(0, 0)
  if (output) await dialog.screenshot({ animations: 'disabled', path: join(output, 'balances.png') })
  await dialog.getByRole('button', { name: '全部刷新' }).click()
  await dialog.getByText('刷新失败').waitFor()
  expect(await dialog.getByText('余额偏低').count()).toBe(0)
  expect(await dialog.getByText('¥23.50').isVisible()).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await dialog.getByRole('button', { name: '重试' }).waitFor()
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  if (output) await dialog.screenshot({ animations: 'disabled', path: join(output, 'balances-narrow.png') })
  await dialog.getByRole('button', { name: '重试' }).click()
  await dialog.getByRole('button', { name: /Kimi API/ }).waitFor()
  expect([kimi, glm]).toEqual([3, 2])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1200, height: 840 })
  await menu.click()
  await entry.click()
  await dialog.getByText('¥23.50').waitFor()
  await dialog.getByText('余额偏低').waitFor()
  expect([kimi, glm]).toEqual([3, 2])
})
