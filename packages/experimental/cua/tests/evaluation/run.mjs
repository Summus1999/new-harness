/** Opt-in real-model evaluation. Each trial owns a fresh headless profile and an empty working directory. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { glob, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { score, summarize } from './cases.mjs'
import { measureZoom, planTrials, stability } from './repeat.mjs'
import baseline from './baseline.json' with { type: 'json' }

const here = import.meta.dirname
const root = resolve(here, '../../../../..')
const lines = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))

async function run(trial) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-cua-eval-'))
  try {
    const cwd = join(home, 'workspace')
    await mkdir(cwd)
    await writeFile(join(home, 'actions.jsonl'), '')
    const launch = resolveExampleLaunch({
      mode: 'lib', srcBin: join(root, 'apps/cli/src/bin.ts'),
      configArgs: ['headless', '--patch', join(here, 'profile.yml'), '--json', '--approval-policy', 'never', trial.task],
    })
    const child = spawn(launch.command, launch.args, {
      cwd, env: { ...process.env, ...launch.env, DSH_HOME: home, DSH_CUA_SCENE: trial.scene, DSH_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const closed = once(child, 'close')
    const events = []
    let stopped
    let kill
    function stop(reason) {
      if (stopped) return
      stopped = reason
      child.kill()
      kill = setTimeout(() => child.kill('SIGKILL'), 5000)
    }
    const deadline = setTimeout(() => stop('deadline'), baseline.timeoutSeconds * 1000)
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        const event = JSON.parse(line)
        if (event.type === 'thinking') continue
        if (event.phase === 'step_start' && event.step > baseline.maxSteps) stop('step limit')
        events.push(event)
      }
      const [code, signal] = await closed
      if (!stopped && (code !== 0 || signal)) stopped = signal ?? `exit ${code}`
    } finally {
      if (child.exitCode === null && child.signalCode === null) stop('interrupted')
      try { await closed } finally { clearTimeout(deadline); clearTimeout(kill) }
    }
    const actions = lines(await readFile(join(home, 'actions.jsonl'), 'utf8'))
    const session = await Array.fromAsync(glob('**/session.v*.jsonl', { cwd: join(home, 'sessions') }))
    if (session.length !== 1) throw new Error('Expected one isolated root session' + (stopped ? ' (' + stopped + ')' : ''))
    const log = lines(await readFile(join(home, 'sessions', session[0]), 'utf8'))
    const config = log.find(e => e.type === 'request/header')?.data.header.config
    const seconds = (log.at(-1).time - log[0].createdAt) / 1000
    const calls = events.filter(e => e.type === 'tool_call')
    const firstRead = log.find(e => e.type === 'tool/ptc-dispatch' && e.data.name === 'cua'
      && !e.data.isError && ['getState', 'screenshot'].includes(e.data.arguments.method))
    const firstReadCall = calls.findIndex(e => e.callId === firstRead?.data.rootCallId) + 1
    return { ...score(trial, actions, events), firstReadCall: firstReadCall || null, ...stopped && { stopped, passed: false }, model: config?.model,
      reasoningEffort: config?.reasoningEffort, seconds, ...measureZoom(log), actions }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const { selected, rounds, jobs } = planTrials(process.argv.slice(2))
if (!process.env.DEEPSEEK_API_KEY) throw new Error('Set DEEPSEEK_API_KEY to run this paid evaluation')
const results = []
for (let round = 1; round <= rounds; round++) {
  const queue = selected.values()
  async function worker() {
    for (const trial of queue) {
      const result = { round, ...await run(trial) }
      results.push(result)
      console.log(JSON.stringify(result))
      if (!result.passed) process.exitCode = 1
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker))
}
const matched = baseline.trials.filter(trial => selected.some(c => c.scene === trial.scene))
const sameModel = results.every(r => r.model === baseline.model && r.reasoningEffort === baseline.reasoningEffort)
console.error(JSON.stringify({ sameModel, singleRoundBaseline: summarize(matched), current: stability(results) }))
