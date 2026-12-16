const api = require('./api')
const scopes = { self: '本盟', current: '当前合区', next: '下一档合区' }

function encodeCsv(rows) {
  return '\ufeff' + rows.map(row => row.map(value => {
    let text = value == null ? '' : String(value)
    if (typeof value === 'string' && (/^\s*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text))) text = "'" + text
    return '"' + text.replace(/"/g, '""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
}

function safeName(name, extension) {
  const stem = String(name || '问鼎台').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().replace(/[. ]+$/, '')
  return (stem.replace(new RegExp(`\\.${extension}$`, 'i'), '').slice(0, 80) || '问鼎台') + '.' + extension
}

function shareFile(filePath, fileName) {
  if (typeof wx.shareFileMessage === 'function') {
    return new Promise((resolve, reject) => wx.shareFileMessage({ filePath, fileName, success: resolve, fail: reject }))
  }
  return Promise.reject(new Error('当前微信版本不支持转发文件'))
}

function canceled(error) {
  return /\bcancel(?:led|ed)?\b/i.test(error?.errMsg || error?.message || '')
}

function localPath(fileName) {
  if (typeof wx.getFileSystemManager !== 'function' || !wx.env?.USER_DATA_PATH) throw new Error('当前微信版本不支持生成文件')
  return `${wx.env.USER_DATA_PATH}/wendingtai-${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${fileName}`
}

async function withLocalFile(fileName, data, encoding, action) {
  const filePath = localPath(fileName)
  const fs = wx.getFileSystemManager()
  try {
    await new Promise((resolve, reject) => fs.writeFile({ filePath, data, encoding, success: resolve, fail: reject }))
    return await action(filePath)
  } finally {
    if (typeof fs.unlink === 'function') fs.unlink({ filePath, fail() {} })
  }
}

async function shareCsv(fileName, rows) {
  const name = safeName(fileName, 'csv')
  try {
    return await withLocalFile(name, encodeCsv(rows), 'utf8', path => shareFile(path, name))
  } catch (error) {
    if (canceled(error)) throw error
    if (typeof wx.showModal !== 'function' || typeof wx.setClipboardData !== 'function') throw new Error('文件转发失败，当前环境也不支持复制')
    const choice = await new Promise((resolve, reject) => wx.showModal({
      title: '无法转发 CSV', content: '可复制表格后粘贴到 Excel 或其他表格应用。',
      confirmText: '复制表格', success: resolve, fail: reject,
    }))
    if (!choice.confirm) return
    const data = rows.map(row => row.map(value => {
      const text = String(value ?? '').replace(/[\t\r\n]+/g, ' ')
      return typeof value === 'string' && /^\s*[=+\-@＝＋－＠]/u.test(text) ? "'" + text : text
    }).join('\t')).join('\n')
    await new Promise((resolve, reject) => wx.setClipboardData({ data, success: resolve, fail: reject }))
  }
}

function guildExportOptions(access) {
  if (access?.canExportMembers !== true || !Array.isArray(access.exportOptions)) return []
  const seen = new Set()
  return access.exportOptions.flatMap(option => {
    const scope = option?.scope
    if (!Object.prototype.hasOwnProperty.call(scopes, scope) || seen.has(scope)) return []
    seen.add(scope)
    return [{ scope, label: option.label === '导出本盟' ? '本盟' : String(option.label || scopes[scope]) }]
  })
}

async function shareGuildMembers(regionId, unionId, scope, options, guildName) {
  const option = options.find(entry => entry.scope === scope)
  if (!option || !Object.prototype.hasOwnProperty.call(scopes, scope) || !/^[1-9]\d*$/.test(String(regionId)) || !/^[A-Za-z0-9._~-]{1,128}$/.test(String(unionId))) {
    throw new Error('当前账号不能导出这个范围')
  }
  const path = await api.download(`/api/mini/data/cross/${regionId}/union/${encodeURIComponent(unionId)}/export?scope=${scope}`)
  const name = safeName(`${guildName || '妖盟'}-${option.label}`, 'xlsx')
  try {
    return await shareFile(path, name)
  } catch (error) {
    if (canceled(error)) throw error
    if (typeof wx.openDocument !== 'function') throw new Error('当前微信版本不支持转发或打开成员表')
    const filePath = localPath(name)
    const fs = wx.getFileSystemManager()
    // Leave time for the document viewer to use the file. Clean up older
    // copies on a later export instead of deleting the file while it is open.
    fs.readdir?.({ dirPath: wx.env.USER_DATA_PATH, success: ({ files }) => {
      for (const file of files) {
        const match = /^wendingtai-(\d{13})-[a-z0-9]{1,8}-[^/\\]+\.xlsx$/i.exec(file)
        if (match && Date.now() - Number(match[1]) > 86_400_000) {
          fs.unlink?.({ filePath: `${wx.env.USER_DATA_PATH}/${file}`, fail() {} })
        }
      }
    }, fail() {} })
    try {
      await new Promise((resolve, reject) => fs.copyFile({ srcPath: path, destPath: filePath, success: resolve, fail: reject }))
      return await new Promise((resolve, reject) => wx.openDocument({ filePath, fileType: 'xlsx', showMenu: true, success: resolve, fail: reject }))
    } catch (failure) {
      fs.unlink?.({ filePath, fail() {} })
      throw failure
    }
  }
}

async function imageAction(path) {
  if (typeof wx.showShareImageMenu === 'function') {
    try { return await new Promise((resolve, reject) => wx.showShareImageMenu({ path, success: resolve, fail: reject })) }
    catch (error) { if (canceled(error)) throw error }
  }
  if (typeof wx.previewImage !== 'function') throw new Error('当前微信版本不支持分享或预览图片')
  return new Promise((resolve, reject) => wx.previewImage({ urls: [path], success: resolve, fail: reject }))
}

async function shareComparisonImage(title, headers, rows) {
  if (typeof wx.canvasToTempFilePath !== 'function' || typeof wx.createSelectorQuery !== 'function') {
    throw new Error('当前微信版本不支持生成图片，请使用导出数据')
  }
  const columns = headers.length
  const columnWidth = 200
  const width = columnWidth * columns + 32
  const height = 94 + (rows.length + 1) * 48
  const canvas = await new Promise((resolve, reject) => {
    const query = wx.createSelectorQuery()
    query.select('#comparison-export-canvas').fields({ node: true }, result => {
      if (result?.node) resolve(result.node)
      else reject(new Error('未能初始化导出画布，请重试'))
    })
    query.exec()
  })
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('未能初始化导出画布，请重试')
  ctx.fillStyle = '#f3f6f7'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#264844'
  ctx.font = 'bold 28px sans-serif'
  ctx.fillText(String(title || '属性对比'), 16, 46, width - 32)
  ;[headers, ...rows].forEach((row, index) => {
    const top = 68 + index * 48
    ctx.fillStyle = index === 0 ? '#dcece7' : index % 2 ? '#ffffff' : '#eef5f3'
    ctx.fillRect(16, top, width - 32, 48)
    ctx.fillStyle = '#203b37'
    ctx.font = `${index === 0 ? 'bold ' : ''}20px sans-serif`
    for (let i = 0; i < columns; i += 1) {
      const value = String(row[i] ?? '—').replace(/\s+/g, ' ')
      ctx.fillText(value, 26 + i * columnWidth, top + 31, columnWidth - 20)
    }
  })
  const imagePath = await new Promise((resolve, reject) => wx.canvasToTempFilePath({
    canvas, width, height, destWidth: width, destHeight: height, fileType: 'png',
    success: result => result.tempFilePath ? resolve(result.tempFilePath) : reject(new Error('未能生成图片，请重试')),
    fail: reject,
  }))
  return imageAction(imagePath)
}

module.exports = { encodeCsv, shareCsv, guildExportOptions, shareGuildMembers, shareComparisonImage }
