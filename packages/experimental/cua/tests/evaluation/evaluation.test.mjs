/** Keyless checks on grading, baseline coverage and rendered rows. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import sharp from 'sharp'
import { cases, score, summarize } from './cases.mjs'
import { render, rows } from './screens.mjs'
import { compareRuns, measureReads, measureZoom, planTrials, stability } from './repeat.mjs'

test('a corrected wrong row still fails even when the final answer matches', () => {
  const trial = cases.find(c => c.scene === 'dense' && c.target === 48)
  const events = [{ type: 'tool_call', tool: 'cua_run_code' },
    { type: 'final', reason: { kind: 'completed' }, text: '348 Mica 1261' }]
  const correct = { method: 'click', after: 48 }
  const wrong = { method: 'click', after: 47 }
  const readback = { method: 'screenshot', after: 48 }
  assert.equal(score(trial, [correct, readback], events).passed, true)
  assert.equal(score(trial, [correct], events).passed, false)
  assert.equal(score(trial, [wrong, correct, readback], events).passed, false)
  assert.equal(score(trial, [wrong], events).reached, false)
  assert.equal(score(trial, [correct, readback], []).passed, false)
  assert.equal(score(trial, [correct, readback], [{ ...events[1], text: 'Done' }]).passed, false)
  assert.equal(score(trial, [...Array(4).fill(correct), readback], events).passed, false)
})

test('matched trials identify unique rows and render their checkboxes on the second page', async () => {
  for (const trial of cases.filter(c => c.scene === 'dense')) {
    const [ref, id, city, name, units] = rows[trial.target - 1]
    assert.deepEqual(trial.answer, [ref, name, String(units)])
    assert.equal(rows.filter(r => r[1] === id && r[2] === city).length, 1)
    assert.equal(cases.find(c => c.scene === 'semantic' && c.target === trial.target).task, trial.task)
    const png = await render('dense', 1, trial.target)
    const pixel = await sharp(png).extract({ left: 1344, top: 140 + (trial.target - 27) * 27, width: 1, height: 1 }).raw().toBuffer()
    assert.deepEqual([...pixel], [11, 184, 121, 255])
  }
})

test('the recorded baseline has exactly one entry per scene and target', async () => {
  const { default: baseline } = await import('./baseline.json', { with: { type: 'json' } })
  const key = trial => [trial.scene, trial.target]
  assert.deepEqual(baseline.trials.map(key), cases.map(key))
  const totals = summarize(baseline.trials)
  assert.equal(totals.passed, 11)
  assert.equal(totals.reached, 12)
  assert.equal(totals.wrongTasks, 1)
  assert.equal(new Set(cases.map(trial => JSON.stringify(key(trial)))).size, cases.length)
})

test('the counter requires its initial and final readings and the recovery task disallows screenshots', () => {
  const events = [{ type: 'tool_call', tool: 'cua_run_code' },
    { type: 'final', reason: { kind: 'completed' }, text: '0 → 3' }]
  const counter = cases.find(c => c.scene === 'counter')
  const read = after => ({ method: 'getState', after })
  const clicks = [1, 2, 3].map(after => ({ method: 'click', after }))
  const actions = [read(0), ...clicks, read(3)]
  assert.equal(score(counter, actions, events).passed, true)
  assert.equal(score(counter, actions.slice(1), events).passed, false)
  assert.equal(score(counter, actions.slice(0, -1), events).passed, false)
  assert.equal(score(counter, actions, [{ type: 'tool_call', tool: 'shell' }, ...events]).passed, false)
  const recovery = cases.find(c => c.scene === 'recovery')
  const saved = [{ ...events[1], text: 'Q7M-493' }]
  assert.equal(score(recovery, [...clicks.slice(0, 2), read(2)], saved).passed, true)
  assert.equal(score(recovery, [...clicks.slice(0, 2), { method: 'screenshot', after: 2 }], saved).passed, false)
})

test('repeated runs validate the entire selection and limit concurrent work to its size', () => {
  const all = planTrials([])
  assert.equal(all.rounds, 1)
  assert.equal(all.jobs, 1)
  assert.equal(all.selected.length, 12)
  const dense = planTrials(['dense', '--rounds', '3', '--jobs', '9'])
  assert.equal(dense.selected.length, 3)
  assert.equal(dense.rounds, 3)
  assert.equal(dense.jobs, 3)
  for (const args of [['grid', 'unknown'], ['--rounds', '0'], ['--jobs', '-1'], ['--rounds', '1.2'], ['--jobs', '9007199254740992']]) {
    assert.throws(() => planTrials(args))
  }
})

test('only successful crop operations count and full captures retire the previous crop', () => {
  const op = (method, params, isError = false) => ({
    type: 'tool/ptc-dispatch', data: { name: 'cua', arguments: { method, params }, isError },
  })
  const crop = op('screenshot', { zoom: {} })
  const click = op('click', { x: 1, y: 2 })
  const events = [
    { type: 'step/start' }, { type: 'tool/ptc-dispatch', data: { name: 'other' } },
    op('screenshot', { zoom: {} }, true), click, crop, op('click', { zoom: {} }, true),
    op('getState', {}), op('click', { zoom: {} }), crop, click, click,
    crop, op('screenshot', {}), click, crop, op('scroll', {}), click,
    crop, op('click', { elementId: 'a' }), crop, op('click', { x: 1, y: 1, relative: true }),
  ]
  assert.deepEqual(measureZoom(events), { zooms: 6, localClicks: 1, rejectedLocalClicks: 1, fullClicksAfterZoom: 1 })
})

test('repeated zooms cannot inflate adoption and failed rounds remain in the denominator', () => {
  const trial = { scene: 'dense', target: 39, calls: 4, errors: 0, outputTokens: 500, seconds: 1,
    reached: true, passed: true, firstHit: true, zooms: 3, localClicks: 2, rejectedLocalClicks: 0, fullClicksAfterZoom: 0 }
  const other = { ...trial, target: 44, zooms: 0, localClicks: 0 }
  const stats = stability([{ ...trial, round: 1 }, { ...other, round: 1 }, { ...other, round: 2 },
    { ...trial, round: 2, firstHit: false, passed: false, stopped: 'step limit', localClicks: 0, fullClicksAfterZoom: 1 }])
  assert.deepEqual(stats.rounds.map(r => r.passed), [2, 1])
  assert.equal(stats.tasks, 4)
  assert.equal(stats.passed, 3)
  assert.equal(stats.alwaysPassed, 1)
  assert.equal(stats.inconsistent, 1)
  assert.equal(stats.zoomedTrials, 2)
  assert.equal(stats.localTrials, 1)
  assert.equal(stats.localClicks, 2)
  assert.equal(stats.firstHits, 3)
})

test('offline comparison pairs reordered results and rejects missing, duplicate or incompatible trials', () => {
  const base = { model: 'test', reasoningEffort: 'high', round: 1, scene: 'grid', target: 6, passed: true, reached: true,
    calls: 1, errors: 0, outputTokens: 10, seconds: 1, wrong: 0, zooms: 1, localClicks: 0, rejectedLocalClicks: 0, fullClicksAfterZoom: 1 }
  const fail = { ...base, passed: false, round: 2 }
  const control = [base, fail]
  const change = compareRuns(control, [{ ...fail, passed: true }, { ...base, passed: false }])
  assert.deepEqual(change.improved, ['2/grid/6'])
  assert.deepEqual(change.regressed, ['1/grid/6'])
  assert.deepEqual(change.after.rounds.map(r => r.passed), [0, 1])
  assert.throws(() => compareRuns(control, [base, base]), /Duplicate/)
  assert.throws(() => compareRuns(control, [fail]), /Incomplete/)
  assert.throws(() => compareRuns(control, [base]), /Round counts/)
  assert.throws(() => compareRuns(control, [base, { ...fail, model: 'other' }]), /Model settings/)
  assert.throws(() => compareRuns(control, [base, { ...fail, scene: 'retina' }]), /Missing trial/)
  assert.throws(() => compareRuns(control, [base, { ...fail, localClicks: -1 }]), /Invalid result/)
})

test('repeated observations exclude readbacks after an input, a new page or a changed value', () => {
  const tree = { method: 'getState', page: 0, after: 0 }
  const image = { ...tree, method: 'screenshot' }
  const trace = [tree, image, { method: 'listWindows' }, tree, { method: 'listActions' }, image,
    { method: 'click' }, tree, image, { ...tree, after: 1 }, { ...image, page: 1 }, { method: 'scroll' }, image]
  assert.deepEqual(measureReads(trace), { trees: 4, screenshots: 5, repeatedTrees: 1, repeatedScreenshots: 1 })
})
