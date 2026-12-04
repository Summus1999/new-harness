/** The real CUA plugin sees one synthetic application. Only native window operations are simulated. */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { CuaConfig, installCua } from '@deepseek-ai/dsh-cua'
import { COMMON_GUIDANCE } from '@deepseek-ai/dsh-cua/guidance'
import { createNativeFixture } from '../../../../../snapshots/session/cua-run-code/native-channel.mjs'
import { render, rows, tables } from './screens.mjs'

export const name = 'cua-run-code-fixture'
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']
export const Config = CuaConfig

const methods = ['getCapabilities', 'getApp', 'getState', 'click', 'drag', 'activate', 'show', 'mouseMove',
  'scroll', 'findApps', 'invoke', 'performAction', 'listActions', 'listWindows', 'listApps', 'screenshot', 'sendKeyEvent', 'toggleMouse']

async function desktop(scenario) {
  const semantic = scenario === 'semantic'
  const scene = semantic ? 'dense' : scenario
  const dense = scene === 'dense'
  const bounds = { x: 40, y: 60, width: dense ? 1440 : 960, height: dense ? 900 : 600 }
  const window = { windowId: '7', appName: 'Fixture', title: 'CUA fixture', bounds, isOnScreen: true, onCurrentSpace: true }
  const table = dense ? tables.dense : tables.grid
  const grid = scene === 'grid' || scene === 'retina'
  const count = dense || grid ? table.count : scene === 'drag' ? 1 : 2
  const frames = []
  for (let page = 0; page < (dense ? 2 : 1); page++) {
    frames[page] = []
    for (let i = 0; i <= count; i++) {
      frames[page].push((await render(scene, page, i ? page * count + i : 0)).toString('base64'))
    }
  }
  let page = 0, selected = 0, generation = 0, snapshotId
  function tree() {
    if (semantic) {
      const lines = rows.map(([ref, id, city, project, units], i) =>
        `    AXRow Ref ${ref} | Job ID ${id} | Location ${city} | Project ${project} | Units ${units}\n      [${200 + i}] AXCheckBox "Select" value=${Number(selected === i + 1)}`)
      return 'AXWindow "Fixture"\n  AXTable "Job queue"\n' + lines.join('\n')
        + '\n  AXStaticText "Selected: ' + (selected ? rows[selected - 1].join(' / ') : 'None') + '"'
    }
    if (scene === 'recovery') {
      const status = ['Draft', 'Please retry', 'Saved. Receipt Q7M-493'][selected]
      return `AXWindow "Fixture"\n  AXStaticText "Status: ${status}"`
        + (selected === 2 ? '' : `\n  [${selected ? 37 : 11}] AXButton "Save draft"`)
    }
    return 'AXWindow "Fixture"\n  AXGroup "Canvas"'
  }
  function dispatch(method, p) {
    const { x, y, elementId } = p
    switch (method) {
      case 'listWindows': return [window]
      case 'screenshot': {
        const scale = scene === 'retina' ? 2 : 1
        const index = selected - page * count
        return { windowId: p.windowId, mimeType: 'image/png', data: frames[page][index] ?? frames[page][0],
          pixelWidth: bounds.width * scale, pixelHeight: bounds.height * scale, bounds, coordinateSpace: 'window-points' }
      }
      case 'getState':
        snapshotId = 'fixture-snapshot-' + (++generation)
        return { appHandle: p.appHandle, windowId: p.windowId ?? null, snapshotId, tree: tree(), windows: [window], truncated: false }
      case 'listActions': return ['AXPress']
      case 'show': return { dispatched: true, windowId: '7', foregroundChanged: false }
      case 'activate': return { dispatched: true, foregroundChanged: false }
      case 'mouseMove': return { dispatched: true, hoverRoute: 'system-pointer', systemPointerMoved: true }
      case 'scroll':
        if (dense && y > 100 && y < 840 && p.deltaLinesY) page = Number(p.deltaLinesY < 0)
        break
      case 'drag':
        if (scene === 'drag' && Math.hypot(p.fromX - 216, p.fromY - 249) <= 23 && Math.hypot(p.toX - 713, p.toY - 376) <= 35) selected = 1
        break
      case 'invoke':
      case 'performAction':
      case 'click': {
        const current = snapshotId && p.snapshotId === snapshotId
        if (semantic && current && Number(elementId) >= 200 && Number(elementId) < 252) {
          selected = Number(elementId) - 199
          page = Math.floor((selected - 1) / count)
        }
        if (dense || grid) {
          const { radius, step } = table
          const row = Math.floor((y - table.y + radius) / step)
          if (x >= table.x - radius && x < table.x + radius && row >= 0 && row < count && y < table.y + row * step + radius) {
            selected = page * count + row + 1
          }
        } else if (scene !== 'drag' && selected < 2) {
          const left = selected ? 95 : 665, top = selected ? 204 : 412
          if ((scene === 'recovery' && current && elementId === (selected ? '37' : '11'))
            || (x >= left && x < left + 180 && y >= top && y < top + 56)) selected++
        }
        break
      }
      default: throw new Error('Unsupported evaluation operation ' + method)
    }
    return { dispatched: true }
  }
  return (method, params) => {
    const before = selected
    const result = dispatch(method, params)
    const event = { method, params, page, before, after: selected }
    appendFileSync(join(process.env.DSH_HOME, 'actions.jsonl'), JSON.stringify(event) + '\n')
    return result
  }
}

/** @param ctx Provider context.
 * @param config Isolated fixture grants.
 * @returns Activation after all synthetic images are ready.
 */
export async function apply(ctx, config) {
  const scenario = process.env.DSH_CUA_SCENE
  const counter = scenario === 'counter'
  const fixture = createNativeFixture(undefined, counter ? {
    counter(method, after) {
      appendFileSync(join(process.env.DSH_HOME, 'actions.jsonl'), JSON.stringify({ method, after }) + '\n')
    },
  } : { desktop: await desktop(scenario) })
  installCua(ctx, config, {
    helperPath: process.execPath, heldInputState: true, createChannel: fixture.createChannel, getGuidance: () => COMMON_GUIDANCE,
    capabilities: { platform: 'macos', methods: counter ? ['getCapabilities', 'getApp', 'getState', 'click', 'screenshot', 'sendKeyEvent', 'toggleMouse'] : methods,
      appLevelAccessibility: true, keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels' },
    permissionParameters: (_method, permission, locale) => ({ permission, locale }),
  })
}
