import type { IBufferCell, IBufferLine, ITheme, Terminal } from '@xterm/xterm'

const PADDING = 12
/** Render at twice the size so the image stays sharp when pasted on HiDPI screens */
const SCALE = 2
/** Narrowest image, in columns, so a lone prompt doesn't make a sliver */
const MIN_COLS = 20

const ANSI_KEYS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const

/** The xterm 256-colour palette: the theme's 16 ANSI colours, a 6x6x6 cube, then 24 greys */
function palette(theme: ITheme) {
  const colors = ANSI_KEYS.map((k) => theme[k] ?? '#808080')
  const level = (v: number) => (v ? v * 40 + 55 : 0)
  for (let i = 0; i < 216; i++) {
    colors.push(`rgb(${level(Math.floor(i / 36))},${level(Math.floor(i / 6) % 6)},${level(i % 6)})`)
  }
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10
    colors.push(`rgb(${v},${v},${v})`)
  }
  return colors
}

const rgb = (c: number) => `rgb(${(c >> 16) & 255},${(c >> 8) & 255},${c & 255})`

function cellColors(cell: IBufferCell, theme: ITheme, colors: string[]) {
  let fg = theme.foreground ?? '#000'
  if (cell.isFgRGB()) fg = rgb(cell.getFgColor())
  else if (cell.isFgPalette()) {
    const i = cell.getFgColor()
    // Like xterm's drawBoldTextInBrightColors
    fg = colors[cell.isBold() && i < 8 ? i + 8 : i]
  }
  let bg: string | null = null
  if (cell.isBgRGB()) bg = rgb(cell.getBgColor())
  else if (cell.isBgPalette()) bg = colors[cell.getBgColor()]
  if (cell.isInverse()) [fg, bg] = [bg ?? theme.background ?? '#fff', fg]
  return { fg, bg }
}

/** Columns up to the last one showing text or a background colour */
function usedColumns(line: IBufferLine, cols: number, cell: IBufferCell) {
  for (let x = cols - 1; x >= 0; x--) {
    if (!line.getCell(x, cell)) continue
    if (cell.getChars().trim() || !cell.isBgDefault()) return x + cell.getWidth()
  }
  return 0
}

/** Draws the terminal's visible screen, trimmed of trailing blank lines and columns, as a PNG */
export function snapshotTerminal(term: Terminal, theme: ITheme): Promise<Blob> {
  const buffer = term.buffer.active
  const fontSize = term.options.fontSize ?? 14
  const fontFamily = term.options.fontFamily ?? 'monospace'
  const colors = palette(theme)

  const lines = []
  for (let y = 0; y < term.rows; y++) lines.push(buffer.getLine(buffer.viewportY + y))
  while (lines.length > 1 && !lines[lines.length - 1]?.translateToString(true).trim()) lines.pop()
  const cell = buffer.getNullCell()
  const cols = Math.min(term.cols, Math.max(MIN_COLS, ...lines.map((l) => (l ? usedColumns(l, term.cols, cell) : 0))))

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  ctx.font = `${fontSize}px ${fontFamily}`
  const cellW = ctx.measureText('W').width
  const cellH = Math.ceil(fontSize * 1.25)
  canvas.width = Math.ceil((PADDING * 2 + cellW * cols) * SCALE)
  canvas.height = Math.ceil((PADDING * 2 + cellH * lines.length) * SCALE)

  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = theme.background ?? '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.textBaseline = 'middle'

  lines.forEach((line, y) => {
    if (!line) return
    const top = PADDING + y * cellH
    for (let x = 0; x < cols; x++) {
      if (!line.getCell(x, cell) || cell.getWidth() === 0) continue
      const left = PADDING + x * cellW
      const width = cellW * cell.getWidth()
      const { fg, bg } = cellColors(cell, theme, colors)
      if (bg) {
        ctx.fillStyle = bg
        ctx.fillRect(left, top, width, cellH)
      }
      const chars = cell.getChars()
      if (!chars.trim() || cell.isInvisible()) continue
      ctx.font = `${cell.isItalic() ? 'italic ' : ''}${cell.isBold() ? 'bold ' : ''}${fontSize}px ${fontFamily}`
      ctx.globalAlpha = cell.isDim() ? 0.5 : 1
      ctx.fillStyle = fg
      ctx.fillText(chars, left, top + cellH / 2)
      if (cell.isUnderline()) ctx.fillRect(left, top + cellH - 2, width, 1)
      ctx.globalAlpha = 1
    }
  })

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the screenshot'))), 'image/png'),
  )
}

/** Puts a PNG on the system clipboard */
export async function copyImage(blob: Blob) {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
