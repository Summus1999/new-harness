/** Repeated CUA trials use isolated homes, a fixed step budget and no retry of failed samples. */
import { parseArgs } from 'node:util'
import { cases, summarize } from './cases.mjs'

/**
 * Validate the complete task selection before launching a paid trial.
 * @param args Command-line arguments after the script name.
 * @returns Unique scenes and positive repeat and concurrency limits.
 */
export function planTrials(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    rounds: { type: 'string', default: '1' }, jobs: { type: 'string', default: '1' },
  } })
  for (const [name, text] of Object.entries(values)) {
    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('--' + name + ' requires a positive integer')
  }
  for (const name of positionals) {
    if (!cases.some(c => c.scene === name)) throw new Error('Unknown CUA scene: ' + name)
  }
  const selected = cases.filter(c => !positionals.length || positionals.includes(c.scene))
  return { selected, rounds: Number(values.rounds), jobs: Math.min(selected.length, Number(values.jobs)) }
}

/**
 * Measure dispatches from the session log. A newer full frame or input retires the previous zoom.
 * @param log Isolated synthetic session events for one application and one window.
 * @returns Successful operations, rejected local clicks and choices made after a zoom.
 */
export function measureZoom(log) {
  let zooms = 0, localClicks = 0, rejectedLocalClicks = 0, fullClicksAfterZoom = 0, active = false
  for (const e of log) {
    if (e.type !== 'tool/ptc-dispatch' || e.data.name !== 'cua') continue
    const { method, params } = e.data.arguments
    if (e.data.isError) {
      if (method === 'click' && params.zoom) rejectedLocalClicks++
      continue
    }
    if (method === 'screenshot') {
      active = Boolean(params.zoom)
      if (active) zooms++
    } else if (method === 'click') {
      if (params.zoom) localClicks++
      else if (active && params.x !== undefined && !params.relative) fullClicksAfterZoom++
      active = false
    } else if (['getState', 'listWindows', 'listActions', 'getCapabilities', 'getApp', 'findApps', 'listApps'].includes(method)) {
      continue
    } else active = false
  }
  return { zooms, localClicks, rejectedLocalClicks, fullClicksAfterZoom }
}

/**
 * Count full reads repeated within one unchanged synthetic window state, even across other read methods.
 * A dispatched input starts a new observation interval even when the fixture value did not change.
 * @param actions Native fixture trace for one isolated task, without host-only crops.
 * @returns Reads and repeat reads by modality.
 */
export function measureReads(actions) {
  const seen = new Map()
  let trees = 0, screenshots = 0, repeatedTrees = 0, repeatedScreenshots = 0
  for (const { method, page, after } of actions) {
    if (method === 'listWindows' || method === 'listActions') continue
    if (method !== 'getState' && method !== 'screenshot') {
      seen.clear()
      continue
    }
    const previous = seen.get(method)
    const repeated = previous && previous.after === after && previous.page === page
    seen.set(method, { page, after })
    if (method === 'getState') {
      trees++
      if (repeated) repeatedTrees++
    } else {
      screenshots++
      if (repeated) repeatedScreenshots++
    }
  }
  return { trees, screenshots, repeatedTrees, repeatedScreenshots }
}

/**
 * Keep every sample in its original round and report inconsistent outcomes explicitly.
 * @param results Completed trials, including failed and interrupted trials.
 * @returns Per-round totals, local click adoption and all-pass task counts.
 */
export function stability(results) {
  const byRound = Map.groupBy(results, r => r.round)
  const byCase = Map.groupBy(results, r => r.scene + '/' + r.target)
  const groups = [...byCase.values()]
  const zoomed = results.filter(r => r.zooms > 0)
  const local = zoomed.filter(r => r.localClicks > 0)
  const exclusive = results.filter(r => r.firstHit !== undefined)
  const reads = results.every(r => Array.isArray(r.actions)) ? results.map(r => measureReads(r.actions)) : undefined
  const total = key => reads?.reduce((n, row) => n + row[key], 0)
  return {
    trees: total('trees'), repeatedTrees: total('repeatedTrees'),
    screenshots: total('screenshots'), repeatedScreenshots: total('repeatedScreenshots'),
    zooms: results.reduce((n, r) => n + r.zooms, 0),
    stepLimits: results.filter(r => r.stopped === 'step limit').length,
    ...summarize(results), rounds: [...byRound.values()].map(summarize),
    cases: groups.length, alwaysPassed: groups.filter(group => group.every(r => r.passed)).length,
    inconsistent: groups.filter(group => group.some(r => r.passed) && group.some(r => !r.passed)).length,
    firstHits: exclusive.filter(r => r.firstHit).length, selections: exclusive.length,
    zoomedTrials: zoomed.length, localTrials: local.length, passedLocalTrials: local.filter(r => r.passed).length,
    localClicks: results.reduce((n, r) => n + r.localClicks, 0),
    rejectedLocalClicks: results.reduce((n, r) => n + r.rejectedLocalClicks, 0),
    fullClicksAfterZoom: results.reduce((n, r) => n + r.fullClicksAfterZoom, 0),
  }
}

/**
 * Pair complete runs by task and round independently of worker completion order.
 * @param before JSONL records from the control run.
 * @param after JSONL records from the candidate run.
 * @returns Matched success transitions and each run's stability and adoption totals.
 */
export function compareRuns(before, after) {
  const identity = r => [r.round, r.scene, r.target].join('/')
  const model = before[0]?.model
  const effort = before[0]?.reasoningEffort
  const selected = new Set(before.map(r => r.scene))
  const expected = cases.filter(c => selected.has(c.scene))
  function index(results) {
    const byTrial = new Map()
    let rounds = 0
    for (const r of results) {
      const id = identity(r)
      if (!model || !effort || r.model !== model || r.reasoningEffort !== effort) throw new Error('Model settings differ at ' + id)
      if (!Number.isSafeInteger(r.round) || r.round < 1 || typeof r.passed !== 'boolean' || typeof r.reached !== 'boolean'
        || !['calls', 'seconds', 'outputTokens', 'errors', 'wrong', 'zooms', 'localClicks', 'rejectedLocalClicks', 'fullClicksAfterZoom']
          .every(key => Number.isFinite(r[key]) && r[key] >= 0)) throw new Error('Invalid result at ' + id)
      if (byTrial.has(id)) throw new Error('Duplicate trial: ' + id)
      byTrial.set(id, r)
      rounds = Math.max(rounds, r.round)
    }
    if (!rounds || results.length !== rounds * expected.length) throw new Error('Incomplete or unmatched rounds')
    const ordered = []
    for (let round = 1; round <= rounds; round++) {
      for (const task of expected) {
        const id = identity({ ...task, round })
        const record = byTrial.get(id)
        if (!record) throw new Error('Missing trial: ' + id)
        ordered.push(record)
      }
    }
    return ordered
  }
  const control = index(before), candidate = index(after)
  if (control.length !== candidate.length) throw new Error('Round counts differ')
  const improved = [], regressed = []
  for (const [i, row] of control.entries()) {
    if (row.passed !== candidate[i].passed) (row.passed ? regressed : improved).push(identity(row))
  }
  return { model, reasoningEffort: effort, improved, regressed, before: stability(control), after: stability(candidate) }
}
