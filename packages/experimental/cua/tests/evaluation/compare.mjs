/** Compare two complete evaluation outputs offline, ignoring concurrent workers' completion order. */
import { readFile } from 'node:fs/promises'
import { compareRuns } from './repeat.mjs'

const files = process.argv.slice(2)
if (files.length !== 2) throw new Error('Usage: node compare.mjs control.jsonl candidate.jsonl')
const [before, after] = await Promise.all(files.map(async path =>
  (await readFile(path, 'utf8')).split('\n').filter(line => line.trim()).map(line => JSON.parse(line))))
console.log(JSON.stringify(compareRuns(before, after), null, 2))
