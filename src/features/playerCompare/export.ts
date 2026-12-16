import { COLORS, deltaSign, formatDelta, formatValue, historyDelta, timeLabel, type ComparePlayer, type ComparisonView } from './model'

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const safe = (value: unknown) => String(value).replace(/[&<>"']/g, (character) => entities[character])

// D template from the standalone prototype. No AI raster or third-party font dependencies.
export function buildComparisonSvg(snapshot: ComparisonView, exportedAt = new Date().toISOString()) {
    const players = snapshot.stats.players;
    const history = Boolean(snapshot.historyPair);
    const width = 1280;
    const left = 54, right = width - 54, tableWidth = right - left;
    const labelWidth = 190, tableY = 192, headerHeight = 110, rowHeight = 62;
    const dataY = tableY + headerHeight;
    const bottom = dataY + snapshot.attrs.length * rowHeight;
    const height = bottom + 112;
    const columns = players.length + (history ? 1 : 0);
    const colWidth = (tableWidth - labelWidth) / columns;
    const palette = COLORS;
    const hue = (player: ComparePlayer) => palette[player.colorIndex] || palette[0];
    const text = (x: number, y: number, content: unknown, size = 20, fill = '#202328', extra = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${extra}>${safe(content)}</text>`;
    const fitText = (x: number, y: number, content: unknown, maxWidth: number, size = 18, fill = '#202328', extra = '') => {
      const estimatedWidth = [...String(content)].reduce((sum, character) => sum + (character.charCodeAt(0) > 255 ? size : size * .62), 0);
      return text(x, y, content, size, fill, `${extra}${estimatedWidth > maxWidth ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"` : ''}`);
    };
    const line = (x1: number, y1: number, x2: number, y2: number, stroke = '#d1d3d6', strokeWidth = 1) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
    const groupName = snapshot.groupName;
    const summary = `${history ? '同一玩家历史对比' : '玩家属性对比'} · ${groupName} · ${snapshot.attrs.length} 项属性`;
    const numeralStyle = 'font-family="Arial, Segoe UI, Microsoft YaHei, sans-serif" style="font-variant-numeric:tabular-nums" text-anchor="middle"';
    // Keep source timestamps in the non-visual description, not as repeated header rows.
    const recordDetails = players.map((player) => {
      const capturedAt = player.capturedAt;
      return `${player.name}：${capturedAt ? timeLabel(capturedAt) : '采集时间未提供'}；${history ? '数据库历史记录' : '已采集数据'}`;
    }).join('。');
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${safe(summary)}"><title>玩家属性对比</title><desc>${safe(summary)}。数据来自已采集记录；缺失值显示 —。历史变化为 B − A，百分比差值为百分点。${safe(recordDetails)}</desc><rect width="100%" height="100%" fill="#fcfcfa"/><g font-family="Noto Serif CJK SC, SimSun, Songti SC, Microsoft YaHei, serif">`;
    svg += text(left, 108, '玩家属性对比', 72, '#171a1e', 'font-weight="900" stroke="#171a1e" stroke-width="0.65" paint-order="stroke fill" stroke-linejoin="round"');
    svg += line(left, 150, left + 160, 150, '#171a1e', 6);
    svg += text(left + 188, 158, `${history ? '历史对比 · ' : ''}${groupName}`, 20, '#666c73');
    svg += line(left, tableY, right, tableY, '#aeb3b8', 1.2);
    svg += text(left + 12, tableY + headerHeight / 2 + 8, '属性', 24, '#202328', 'font-weight="700"');

    players.forEach((player, index) => {
      const x = left + labelWidth + index * colWidth;
      const center = x + colWidth / 2;
      const maxWidth = colWidth - 24;
      const tone = hue(player);
      const nameSize = players.length > 2 ? 22 : 26;
      svg += `<g data-export-player="${safe(player.id)}" data-export-color="${tone}">`;
      svg += fitText(center, tableY + 34, player.name, maxWidth, nameSize, tone, 'text-anchor="middle" font-weight="700"');
      svg += fitText(center, tableY + 59, [player.server || '区服未提供', player.guild].filter(Boolean).join(' · '), maxWidth, 17, '#5a626b', 'text-anchor="middle"');
      svg += fitText(center, tableY + 82, `LV ${player.level ?? '—'} · 战力 ${player.power || '—'}`, maxWidth, 15, '#6b727a', numeralStyle);
      svg += '</g>';
    });
    if (history) {
      const center = left + labelWidth + (columns - .5) * colWidth;
      svg += text(center, tableY + headerHeight / 2 + 8, '变化 B − A', 22, '#4a5159', 'text-anchor="middle" font-weight="600"');
    }
    for (let index = 0; index < columns; index += 1) {
      const x = left + labelWidth + index * colWidth;
      svg += line(x, tableY, x, bottom);
    }
    svg += line(left, dataY, right, dataY, '#202328', 1.8);

    snapshot.attrs.forEach((attr, rowIndex) => {
      const y = dataY + rowIndex * rowHeight;
      const row = snapshot.stats.ranks[rowIndex];
      svg += text(left + 12, y + 40, attr.name, 24, '#202328', 'font-weight="600"');
      players.forEach((player, index) => {
        const value = player.values[attr.key];
        const winner = !history && row.winnerIds.includes(player.id);
        const tone = hue(player);
        const center = left + labelWidth + (index + .5) * colWidth;
        svg += fitText(center, y + 40, formatValue(value, attr), colWidth - 26, players.length > 2 ? 26 : 30, value != null ? tone : '#8b9096', `${numeralStyle} font-weight="${winner ? 700 : 600}"`);
      });
      if (snapshot.historyPair) {
        const delta = historyDelta(snapshot.historyPair, attr);
        const center = left + labelWidth + (columns - .5) * colWidth;
        svg += fitText(center, y + 40, formatDelta(delta, attr), colWidth - 24, 22, deltaSign(delta) > 0 ? palette[0] : deltaSign(delta) < 0 ? palette[1] : '#7c838a', `${numeralStyle} font-weight="600"`);
      }
      svg += line(left, y + rowHeight, right, y + rowHeight, rowIndex === snapshot.attrs.length - 1 ? '#aeb3b8' : '#d1d3d6', rowIndex === snapshot.attrs.length - 1 ? 1.2 : 1);
    });
    svg += text(width / 2, bottom + 47, history ? '问鼎台 · 数据库历史' : '问鼎台', 17, '#676e76', 'text-anchor="middle"');
    svg += text(width / 2, bottom + 77, `导出 ${timeLabel(exportedAt)}`, 13, '#838990', numeralStyle);
    return { svg: svg + '</g></svg>', width, height };
  }

export function exportCsv(view: ComparisonView) {
  const players = view.stats.players
  const escapeCell = (value: unknown) => {
    // Do not turn imported/local nicknames into spreadsheet formulas.
    const text = String(value)
    return `"${(/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`
  }
  const rows = [['属性', ...players.map((player) => player.name), ...(view.historyPair ? ['变化 B − A'] : [])],
    ...view.attrs.map((attr) => [attr.name, ...players.map((player) => formatValue(player.values[attr.key], attr)),
      ...(view.historyPair ? [formatDelta(historyDelta(view.historyPair, attr), attr)] : [])])]
  return '\ufeff' + rows.map((row) => row.map(escapeCell).join(',')).join('\r\n')
}
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  let anchor: HTMLAnchorElement | undefined
  try {
    anchor = document.createElement('a'); anchor.href = url; anchor.download = filename
    document.body.appendChild(anchor); anchor.click()
  } finally {
    anchor?.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
  }
}

function imageFromUrl(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const finish = (error?: Error) => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort)
      image.onload = null; image.onerror = null
      if (error) reject(error)
      else resolve(image)
    }
    const abort = () => finish(new DOMException('图片导出已取消', 'AbortError'))
    const timer = setTimeout(() => finish(new Error('图片加载超时')), 15_000)
    image.onload = () => finish()
    image.onerror = () => finish(new Error('浏览器无法解码导出图片'))
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener('abort', abort, { once: true })
    image.src = url
  })
}

function canvasPng(canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const finish = (blob: Blob | null, error?: Error) => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else if (blob?.type === 'image/png') resolve(blob)
      else reject(new Error('浏览器未能生成 PNG'))
    }
    const abort = () => finish(null, new DOMException('图片导出已取消', 'AbortError'))
    const timer = setTimeout(() => finish(null, new Error('图片编码超时')), 15_000)
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener('abort', abort, { once: true })
    try { canvas.toBlob((blob) => finish(blob), 'image/png') } catch { finish(null, new Error('图片编码失败')) }
  })
}

export async function downloadComparisonPng(view: ComparisonView, signal?: AbortSignal) {
  if (view.stats.players.length < 2 || !view.attrs.length) throw new Error('请先选择对比玩家与属性')
  // Freeze before the first await; changes to the UI cannot change an in-progress report.
  const frozen = JSON.parse(JSON.stringify(view)) as ComparisonView
  const card = buildComparisonSvg(frozen)
  const url = URL.createObjectURL(new Blob([card.svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = await imageFromUrl(url, signal)
    if (signal?.aborted) throw new DOMException('图片导出已取消', 'AbortError')
    // Full reports exceed common mobile canvas limits at 2x. Keep short reports sharp.
    const scale = Math.max(card.width, card.height) <= 2048 ? 2 : 1
    const canvas = document.createElement('canvas')
    canvas.width = card.width * scale
    canvas.height = card.height * scale
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器不支持 Canvas 图片导出')
    context.scale(scale, scale); context.drawImage(image, 0, 0, card.width, card.height)
    const png = await canvasPng(canvas, signal)
    if (signal?.aborted) throw new DOMException('图片导出已取消', 'AbortError')
    downloadBlob(png, frozen.historyPair ? '玩家属性对比_历史.png' : '玩家属性对比.png')
  } finally { URL.revokeObjectURL(url) }
}
