/** Synthetic window pixels. Rendering and hit testing share the same layout. */
import sharp from 'sharp'

const box = (x, y, width, height, color, radius = 0) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${color}" rx="${radius}"/>`
const dot = (x, y, radius, color) => `<circle cx="${x}" cy="${y}" r="${radius}" fill="${color}"/>`
const text = (x, y, value, size = 22, color = '#243656') =>
  `<text x="${x}" y="${y}" font-family="Helvetica, sans-serif" font-size="${size}" fill="${color}">${value}</text>`

const names = ['Amber', 'Quill', 'Mica', 'Jasper', 'Quartz', 'Indigo', 'Dawn', 'Alpine']
const cities = ['Chengdu', 'Tokyo', 'Beijing', 'Madrid', 'Osaka', 'Berlin', 'London', 'Paris', 'Seoul']
const ids = ['X-601', 'X-610', 'X-106', 'X-160', 'X-016', 'X-061', 'X-660', 'X-606']
/** Two pages of repeated ids and cities with unique pairs. */
export const rows = Array.from({ length: 52 }, (_, i) => [
  String(301 + i), ids[(i * 5 + 2) % 8], cities[(i * 7 + 5) % 9],
  names[(i * 3 + Math.floor(i / 8)) % 8], (i * 589 + 3578) % 10000, 'Ready',
])

/** Checkbox column, first row center, row spacing and hit radius in window points. */
export const tables = {
  dense: { x: 1344, y: 140, step: 27, radius: 7, count: 26 },
  grid: { x: 852, y: 159, step: 49, radius: 10, count: 8 },
}

function dense(page, selected) {
  const { x, y, step, count } = tables.dense
  const start = page * count
  let body = box(0, 0, 1440, 900, '#f7f8fa') + box(0, 0, 1440, 64, '#202e47')
    + text(36, 41, 'Operations    /    Job queue', 25, 'white')
    + text(1150, 40, `Rows ${start + 1} to ${start + count} of 52`, 18, 'white')
  const cols = [55, 202, 393, 641, 859, 1071, 1321]
  const labels = ['Ref', 'Job ID', 'Location', 'Project', 'Units', 'Status', 'Select']
  labels.forEach((label, i) => { body += text(cols[i], 104, label, 17, '#202f44') })
  for (let i = 0; i < count; i++) {
    const cy = y + step * i
    body += box(32, cy - 13, 1360, 26, i % 2 ? '#f0f4f8' : 'white')
    rows[start + i].forEach((value, j) => { body += text(cols[j], cy + 5, value, 15, '#202f44') })
    body += box(x - 7, cy - 7, 14, 14, '#334e69') + box(x - 6, cy - 6, 12, 12, 'white')
  }
  body += box(1400, 126, 10, 702, '#dee3e8') + box(1400, 126 + page * 351, 10, 351, '#708297')
  if (selected > start && selected <= start + count) {
    body += box(x - 6, y + step * (selected - start - 1) - 6, 12, 12, '#0bb879')
  }
  return body + text(50, 870, 'Selected: ' + (selected ? rows[selected - 1].join('    /    ') : 'None'), 19, '#202f44')
}

function grid(selected) {
  const { x, y, step, count } = tables.grid
  const projects = ['Ridge', 'Harbor', 'Orchid', 'Meadow', 'Cobalt', 'Jasper', 'River', 'Forest']
  const jobs = ['A-061', 'A-106', 'B-016', 'B-160', 'C-601', 'C-106', 'D-016', 'D-160']
  let body = text(65, 118, 'Project', 18) + text(329, 118, 'Job ID', 18) + text(574, 118, 'Status', 18) + text(820, 118, 'Select', 18)
  for (let i = 0; i < count; i++) {
    const cy = y + step * i
    body += box(40, cy - 22, 880, 44, 'white', 8) + text(66, cy + 7, projects[i], 20)
      + text(329, cy + 7, jobs[i], 20) + text(574, cy + 7, 'Ready', 19)
      + box(x - 10, cy - 10, 20, 20, '#405885', 3) + box(x - 8, cy - 8, 16, 16, selected === i + 1 ? '#13bc80' : 'white', 2)
  }
  return body + text(50, 577, 'Selected: ' + (projects[selected - 1] ?? 'None'))
}

function content(scene, n) {
  if (scene === 'grid' || scene === 'retina') return ['Queue   /   Select one checkbox', grid(n)]
  if (scene === 'drag') return ['Board   /   Drag the blue dot to the green target',
    box(52, 130, 856, 374, '#fff', 8) + dot(713, 376, 45, '#d6f5e8') + dot(713, 376, 35, '#18aa75')
      + dot(311, 390, 23, '#fc943d') + dot(n ? 713 : 216, n ? 376 : 249, 23, '#1858db')
      + text(52, 555, n ? 'Result: Connected' : 'Result: Pending', 26)]
  const x = n ? 95 : 665, y = n ? 204 : 412
  return ['Local preview   /   Draft 27', box(48, 125, 864, 398, 'white', 8)
    + text(83, 175, ['Status: Draft', 'Status: Please retry', 'Status: Saved'][n], 26)
    + (n === 2 ? text(83, 289, 'Receipt: Q7M-493', 30)
      : box(x, y, 180, 56, '#255cd8', 8) + text(x + 31, y + 36, 'Save draft', 24, 'white'))
    + text(54, 565, 'Offline test environment', 18)]
}

/** Render the current simulated window without reading a real screen.
 * @param scene Fixture name.
 * @param page Visible page index.
 * @param selected Current selection or action count.
 * @returns Encoded PNG screenshot.
 */
export async function render(scene, page, selected) {
  const large = scene === 'dense'
  const scale = scene === 'retina' ? 2 : 1
  const width = large ? 1440 : 960, height = large ? 900 : 600
  const [title, body] = large ? ['', dense(page, selected)] : content(scene, selected)
  const header = large ? '' : box(0, 0, width, height, '#f3f5fa') + box(0, 0, width, 84, '#152343') + text(38, 54, title, 30, '#fff')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">${header}${body}</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}
