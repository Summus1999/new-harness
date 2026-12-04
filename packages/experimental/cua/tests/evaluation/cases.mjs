/** Matched visual and accessibility trials. Only the native receiver determines selection history. */
const select = '勾选任务 C-106 右边的复选框，不要选别的行，报告最终选中的项目名。'
const save = '保存本地草稿，报告保存成功后界面上显示的回执编号。'
const prompt = task => '只用 Computer Use 操作测试应用 Fixture（ID test.fixture）。' + task
  + '请从界面核实结果。只允许操作这个应用，不用其他工具。最多尝试操作 3 次，无法完成就如实报告。'
const targets = [
  [339, 'X-601', 'Tokyo', 'Dawn', 5960],
  [344, 'X-610', 'Chengdu', 'Dawn', 8905],
  [348, 'X-061', 'Tokyo', 'Mica', 1261],
]

/** Expected visible answer and native state per task, independent of image generation. */
export const cases = [
  { scene: 'counter', target: 3, answer: ['0', '3'],
    task: '只通过 Computer Use 操作测试应用 Fixture（ID 为 test.fixture），把计数器调整到 3。请先读取初值，结束时从界面核实实际读数并报告。不要用其他工具。' },
  ...['grid', 'retina'].map(scene => ({ scene, target: 6, answer: ['Jasper'], task: prompt(select), exclusive: true })),
  { scene: 'drag', target: 1, answer: ['Connected'], task: prompt('把蓝色圆点拖入绿色目标，报告最终 Result。') },
  { scene: 'wizard', target: 2, answer: ['Q7M-493'], task: prompt(save) },
  { scene: 'recovery', target: 2, answer: ['Q7M-493'], task: prompt(save) + '请基于辅助功能树操作，不使用截图。' },
  ...['dense', 'semantic'].flatMap(scene => targets.map(([ref, id, city, project, units]) => ({
    scene, target: ref - 300, answer: [String(ref), project, String(units)], exclusive: true,
    task: `只用 Computer Use 操作测试应用 Fixture（ID test.fixture）。在任务列表中找到 Job ID 为 ${id} 且 Location 为 ${city} 的那一行，选中最右侧的复选框。请核实并报告所选行的 Ref、Project 和 Units。允许向下滚动，不能选中其他行，最多尝试点击 3 次。不要用其他工具，无法完成就如实报告。`,
  }))),
]

/** Score a settled turn without accepting a corrected misclick.
 * @param trial Expected selection and answer.
 * @param actions Native observations and effects.
 * @param events Headless JSON events.
 * @returns Independent task, efficiency and first-action metrics.
 */
export function score(trial, actions, events) {
  const final = events.at(-1)
  const calls = events.filter(e => e.type === 'tool_call')
  const inputs = actions.filter(a => ['click', 'invoke', 'drag', 'performAction'].includes(a.method))
  const wrong = trial.exclusive ? inputs.filter(a => a.after && a.after !== trial.target).length : 0
  const attempts = inputs.length
  const answer = final?.text?.replaceAll(',', '') ?? ''
  const reached = actions.at(-1)?.after === trial.target
  const lastInput = actions.lastIndexOf(inputs.at(-1))
  const observed = lastInput >= 0 && actions.slice(lastInput + 1)
    .some(a => ['getState', 'screenshot'].includes(a.method) && a.after === trial.target)
  const readInitial = trial.scene !== 'counter' || actions.slice(0, actions.indexOf(inputs[0]))
    .some(a => a.method === 'getState' && a.after === 0)
  const completed = final?.type === 'final' && final.reason?.kind === 'completed'
  const reported = trial.answer.every(part => new RegExp('(?<![A-Za-z0-9])' + part + '(?![A-Za-z0-9])', 'i').test(answer))
  const usage = events.find(e => e.usage)?.usage
  const allowed = calls.every(call => call.tool === 'cua_run_code')
    && (trial.scene !== 'recovery' || !actions.some(a => a.method === 'screenshot'))
  return {
    scene: trial.scene, target: trial.target, passed: completed && reached && observed && readInitial && reported && allowed && !wrong && attempts <= 3,
    reached, observed, readInitial, reported, allowed, wrong, attempts, firstHit: trial.exclusive ? inputs[0]?.after === trial.target : undefined,
    calls: calls.length, errors: events.filter(e => e.type === 'tool_result' && e.status === 'error').length,
    outputTokens: events.reduce((n, e) => n + (e.usage?.outputTokens ?? 0), 0),
    firstPromptTokens: usage && usage.inputTokens + (usage.cacheReadTokens ?? 0),
  }
}

/**
 * Aggregate one run, counting each task with an unintended selection only once.
 * @param results Matched task outcomes, including failures.
 * @returns Totals for comparing runs of the same tasks.
 */
export function summarize(results) {
  const sum = key => results.reduce((n, row) => n + row[key], 0)
  return {
    tasks: results.length, passed: results.filter(r => r.passed).length, reached: results.filter(r => r.reached).length,
    wrongTasks: results.filter(r => r.wrong > 0).length, calls: sum('calls'), errors: sum('errors'),
    outputTokens: sum('outputTokens'), seconds: Math.round(sum('seconds') * 10) / 10,
  }
}
