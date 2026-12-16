import {
  formatJiuyouPredictionPower,
  jiuyouPredictionFilename,
  predictionNotes,
  type JiuyouPosterData,
  type JiuyouPosterGroup,
} from './predict'

const WIDTH = 1600
const PADDING = 56
const COLUMN_GAP = 28
const COLUMNS = 2

const COLORS = {
  background: '#0b1220',
  backgroundAccent: '#111d33',
  card: '#152236',
  cardBorder: '#2c3f61',
  headerBand: '#1c2d4a',
  title: '#f8fafc',
  subtitle: '#cbd5e1',
  meta: '#8fa3c2',
  divineLabel: '#f6c453',
  eliteLabel: '#8ecbff',
  memberName: '#eef3fb',
  power: '#9fb6d8',
  seed: '#7186a8',
  promotedMark: '#f6c453',
  footer: '#6f84a5',
}

interface CardMetrics {
  headerHeight: number
  rowHeight: number
  bottomPadding: number
}

const DIVINE_METRICS: CardMetrics = { headerHeight: 66, rowHeight: 42, bottomPadding: 16 }
const ELITE_METRICS: CardMetrics = { headerHeight: 58, rowHeight: 36, bottomPadding: 14 }

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0 || ctx.measureText(text).width <= maxWidth) return text
  const chars = Array.from(text)
  while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) chars.pop()
  return chars.join('') + '…'
}

function cardHeight(group: JiuyouPosterGroup): number {
  const metrics = group.tier === 'divine' ? DIVINE_METRICS : ELITE_METRICS
  const maxRows = Math.max(1, group.members.length)
  return metrics.headerHeight + maxRows * metrics.rowHeight + metrics.bottomPadding
}

function layoutGroups(groups: JiuyouPosterGroup[]) {
  const cardWidth = (WIDTH - PADDING * 2 - COLUMN_GAP * (COLUMNS - 1)) / COLUMNS
  const rows: { group: JiuyouPosterGroup; x: number; y: number }[] = []
  let y = 0
  for (let index = 0; index < groups.length; index += COLUMNS) {
    const slice = groups.slice(index, index + COLUMNS)
    const height = Math.max(...slice.map(cardHeight))
    slice.forEach((group, column) => {
      rows.push({ group, x: PADDING + column * (cardWidth + COLUMN_GAP), y })
    })
    y += height + COLUMN_GAP
  }
  return { cardWidth, rows, contentHeight: Math.max(0, y - COLUMN_GAP) }
}

function drawGroupCard(
  ctx: CanvasRenderingContext2D,
  group: JiuyouPosterGroup,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const metrics = group.tier === 'divine' ? DIVINE_METRICS : ELITE_METRICS
  roundedRectPath(ctx, x, y, width, height, 18)
  ctx.fillStyle = COLORS.card
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = COLORS.cardBorder
  ctx.stroke()

  // 卡片标题栏
  ctx.save()
  roundedRectPath(ctx, x, y, width, height, 18)
  ctx.clip()
  ctx.fillStyle = COLORS.headerBand
  ctx.fillRect(x, y, width, metrics.headerHeight)
  ctx.restore()

  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = group.tier === 'divine' ? COLORS.divineLabel : COLORS.eliteLabel
  ctx.font = `700 ${group.tier === 'divine' ? 28 : 25}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`
  ctx.fillText(group.label, x + 22, y + metrics.headerHeight / 2 + 1)

  ctx.textAlign = 'right'
  ctx.fillStyle = COLORS.meta
  ctx.font = '400 18px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText(`${group.members.length} 盟`, x + width - 22, y + metrics.headerHeight / 2 + 1)

  // 成员行
  const rowStartY = y + metrics.headerHeight + 6
  const powerColumnWidth = metrics.rowHeight >= 40 ? 150 : 136
  const nameFontSize = metrics.rowHeight >= 40 ? 21 : 19
  group.members.forEach((member, index) => {
    const rowY = rowStartY + index * metrics.rowHeight + metrics.rowHeight / 2
    if (index % 2 === 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.035)'
      ctx.fillRect(x + 10, rowY - metrics.rowHeight / 2, width - 20, metrics.rowHeight)
    }
    // 种子
    ctx.textAlign = 'right'
    ctx.fillStyle = COLORS.seed
    ctx.font = `600 ${metrics.rowHeight >= 40 ? 20 : 18}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`
    ctx.fillText(String(member.seed), x + 46, rowY + 1)

    // 晋升标记
    let nameLeft = x + 64
    if (member.source === '精锐晋升') {
      ctx.textAlign = 'left'
      ctx.fillStyle = COLORS.promotedMark
      ctx.font = `700 ${nameFontSize}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`
      ctx.fillText('↑', x + 58, rowY + 1)
      nameLeft = x + 84
    }

    // 名称
    ctx.textAlign = 'left'
    ctx.fillStyle = COLORS.memberName
    ctx.font = `500 ${nameFontSize}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`
    const maxNameWidth = width - (nameLeft - x) - powerColumnWidth - 28
    ctx.fillText(fitText(ctx, member.name, maxNameWidth), nameLeft, rowY + 1)

    // 战力
    ctx.textAlign = 'right'
    ctx.fillStyle = COLORS.power
    ctx.font = `400 ${metrics.rowHeight >= 40 ? 18 : 17}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`
    ctx.fillText(formatJiuyouPredictionPower(member.power), x + width - 22, rowY + 1)
  })
}

export interface JiuyouPredictionPosterOptions {
  generatedAt?: Date
}

export function createJiuyouPredictionPosterCanvas(
  prediction: JiuyouPosterData,
  options: JiuyouPredictionPosterOptions = {},
): HTMLCanvasElement {
  if (typeof document === 'undefined') throw new Error('当前环境不支持生成图片')
  const generatedAt = options.generatedAt ?? new Date()

  const notes = predictionNotes(prediction)
  const headerHeight = 218 + notes.length * 30
  const sectionTitleHeight = 62
  const footerHeight = 84
  const divineGroups = prediction.groups.filter((group) => group.tier === 'divine')
  const eliteGroups = prediction.groups.filter((group) => group.tier === 'elite')
  const divineLayout = layoutGroups(divineGroups)
  const eliteLayout = layoutGroups(eliteGroups)
  const gapBetweenSections = 34

  const divineSectionHeight = sectionTitleHeight + divineLayout.contentHeight
  const eliteSectionHeight = sectionTitleHeight + eliteLayout.contentHeight
  const height = Math.ceil(
    headerHeight
    + divineSectionHeight
    + gapBetweenSections
    + eliteSectionHeight
    + gapBetweenSections
    + footerHeight,
  )

  const canvas = document.createElement('canvas')
  // Produce the same 1600 px file on high-density phones and desktops.
  canvas.width = WIDTH
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D，无法生成预测图')

  // 背景
  ctx.fillStyle = COLORS.background
  ctx.fillRect(0, 0, WIDTH, height)
  const glow = ctx.createLinearGradient(0, 0, WIDTH, headerHeight)
  glow.addColorStop(0, COLORS.backgroundAccent)
  glow.addColorStop(1, COLORS.background)
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, WIDTH, headerHeight)

  // 顶部标题区
  const halfText = prediction.half === 'upper' ? '上半区' : '下半区'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = COLORS.divineLabel
  ctx.font = '700 22px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText('九幽争霸 · 下周分组预测', PADDING, 58)

  ctx.fillStyle = COLORS.title
  ctx.font = '800 54px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText(`第 ${prediction.targetWeek} 周分组预测`, PADDING, 122)

  ctx.fillStyle = COLORS.subtitle
  ctx.font = '600 26px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText(`${prediction.eventMonth} · 第 ${prediction.zone} 战区 · ${halfText}`, PADDING + 430, 126)

  const generatedText = `${generatedAt.getFullYear()}-${String(generatedAt.getMonth() + 1).padStart(2, '0')}-${String(generatedAt.getDate()).padStart(2, '0')} ${String(generatedAt.getHours()).padStart(2, '0')}:${String(generatedAt.getMinutes()).padStart(2, '0')}`
  ctx.fillStyle = COLORS.meta
  ctx.font = '400 20px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  const method = prediction.promotionMode === 'preslotted' ? '按占位名次估算' : '按精锐周榜推算'
  const metaLine = `依据第 ${prediction.fromWeek} 周快照 · ${method} · 神威 ${prediction.divineGroupCount} 组 / 精锐 ${prediction.eliteGroupCount} 组`
  ctx.fillText(metaLine, PADDING, 174)
  ctx.textAlign = 'right'
  ctx.fillText(`生成 ${generatedText}`, WIDTH - PADDING, 174)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#f0b48a'
  notes.forEach((note, index) => ctx.fillText(note, PADDING, 207 + index * 30))

  ctx.textAlign = 'left'
  ctx.fillStyle = '#33496f'
  ctx.fillRect(PADDING, headerHeight - 14, WIDTH - PADDING * 2, 2)

  // 神威区
  let cursorY = headerHeight
  ctx.fillStyle = COLORS.divineLabel
  ctx.font = '700 32px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText(`神威组 · ${divineGroups.length} 组`, PADDING, cursorY + 28)
  cursorY += sectionTitleHeight
  for (const row of divineLayout.rows) {
    const cardH = cardHeight(row.group)
    drawGroupCard(ctx, row.group, row.x, cursorY + row.y, divineLayout.cardWidth, cardH)
  }
  cursorY += divineLayout.contentHeight + gapBetweenSections

  // 精锐区
  ctx.fillStyle = COLORS.eliteLabel
  ctx.font = '700 32px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.fillText(`精锐组 · ${eliteGroups.length} 组`, PADDING, cursorY + 28)
  cursorY += sectionTitleHeight
  for (const row of eliteLayout.rows) {
    const cardH = cardHeight(row.group)
    drawGroupCard(ctx, row.group, row.x, cursorY + row.y, eliteLayout.cardWidth, cardH)
  }
  cursorY += eliteLayout.contentHeight + gapBetweenSections

  // 页脚
  ctx.fillStyle = COLORS.footer
  ctx.font = '400 20px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText('问鼎台 · 根据上周快照推算，实际分组以游戏内为准', PADDING, cursorY + 30)
  ctx.textAlign = 'right'
  ctx.fillText('↑ 标记为预计晋升神威的 12 盟', WIDTH - PADDING, cursorY + 30)

  return canvas
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('生成预测图失败：浏览器未返回图片数据'))
      }, 'image/png')
    } catch (reason) {
      reject(reason instanceof Error ? reason : new Error('生成预测图失败'))
    }
  })
}

export async function createJiuyouPredictionPosterBlob(
  prediction: JiuyouPosterData,
  options?: JiuyouPredictionPosterOptions,
): Promise<{ blob: Blob; filename: string }> {
  const canvas = createJiuyouPredictionPosterCanvas(prediction, options)
  try {
    return { blob: await canvasToPngBlob(canvas), filename: jiuyouPredictionFilename(prediction) }
  } finally {
    // Release the backing buffer before rendering the next half.
    canvas.width = 0
    canvas.height = 0
  }
}
