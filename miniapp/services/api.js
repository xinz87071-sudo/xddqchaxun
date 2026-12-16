const { API_BASE_URL } = require('./config')

const TOKEN_KEY = 'wendingtai_mini_token'
const MAX_STREAM_LINE_BYTES = 2 * 1024 * 1024
const MAX_BUFFERED_BODY_BYTES = 4 * 1024 * 1024
function newVisit() {
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(12, '0').slice(0, 12)}`
}

function pointsError(error) {
  return error?.response?.data?.error === 'personal_points_exhausted'
    ? '今日积分已用完，北京时间明天 0 点恢复。' : ''
}

// Only the server can issue a receipt; repeated reads return no marker.
function currentPage() {
  const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  return stack[stack.length - 1]
}

function reportPoints(page, accessToken, status, headers, body) {
  if (!page || page !== currentPage() || !accessToken || accessToken !== token()) return
  const marker = headerValue(headers, 'x-wendingtai-points')
  let notice
  if (status === 429 && (marker === 'exhausted' || body?.error === 'personal_points_exhausted')) {
    const ads = Number(headerValue(headers, 'x-wendingtai-points-ads'))
    notice = { kind: 'exhausted', ads: Number.isSafeInteger(ads) && ads > 0 ? ads : 0 }
  } else if (status === 200 && marker === 'charged') {
    const remaining = headerValue(headers, 'x-wendingtai-points-remaining')
    if (!/^[0-9]{1,5}$/.test(remaining)) return
    notice = { kind: 'charged', remaining: Number(remaining) }
  }
  if (!notice) return
  try { page.selectComponent?.('#points-notice')?.show(notice) } catch { /* page was detached */ }
}

function token() {
  return wx.getStorageSync(TOKEN_KEY) || ''
}

function clearUnauthorizedSession() {
  saveToken('')
  wx.removeStorageSync('wendingtai_mini_identity')
}

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.header || {}) }
    if (options.visit) headers['x-wendingtai-visit'] = options.visit
    const accessToken = token()
    const page = options.visit ? currentPage() : null
    if (accessToken && !options.anonymous) headers.Authorization = `Bearer ${accessToken}`
    const task = wx.request({
      url: `${API_BASE_URL}${path}`,
      method: options.method || 'GET',
      data: options.data,
      header: headers,
      timeout: options.timeout || 15000,
      success(response) {
        if (typeof options.isCanceled === 'function' && options.isCanceled()) return
        const body = response.data || {}
        if (page) reportPoints(page, accessToken, response.statusCode, responseHeaders(response), body)
        const rejectedPassword = path === '/api/mini/auth/login-account'
          && body.error === 'invalid_credentials'
        if (response.statusCode === 401 && !options.anonymous && !rejectedPassword && accessToken === token()) {
          clearUnauthorizedSession()
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(body)
          return
        }
        reject({ response: { status: response.statusCode, data: body } })
      },
      fail(error) {
        if (typeof options.isCanceled === 'function' && options.isCanceled()) return
        reject(error)
      },
    })
    if (typeof options.onRequestTask === 'function') options.onRequestTask(task)
  })
}

function get(path, options) {
  return request(path, { ...options, method: 'GET' })
}

function getCancelable(path, options = {}) {
  let task = null
  let canceled = false
  let settled = false
  let rejectAbort
  const promise = new Promise((resolve, reject) => {
    rejectAbort = reject
    get(path, {
      ...options,
      isCanceled: () => canceled,
      onRequestTask(value) {
        task = value
        if (typeof options.onRequestTask === 'function') options.onRequestTask(value)
        if (canceled && task && typeof task.abort === 'function') task.abort()
      },
    }).then(value => {
      if (canceled) return
      settled = true
      resolve(value)
    }, error => {
      if (canceled) return
      settled = true
      reject(error)
    })
  })
  return {
    promise,
    abort() {
      if (settled || canceled) return
      canceled = true
      if (task && typeof task.abort === 'function') task.abort()
      rejectAbort(makeAbortError())
    },
  }
}

function post(path, data, options) {
  return request(path, { ...options, method: 'POST', data, header: { 'content-type': 'application/json', ...(options && options.header) } })
}

function download(path) {
  return new Promise((resolve, reject) => {
    const headers = {}
    const accessToken = token()
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    wx.downloadFile({
      url: `${API_BASE_URL}${path}`,
      header: headers,
      timeout: 30000,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.tempFilePath)
          return
        }
        reject({ response: { status: response.statusCode } })
      },
      fail: reject,
    })
  })
}

function saveToken(value) {
  if (value) wx.setStorageSync(TOKEN_KEY, value)
  else wx.removeStorageSync(TOKEN_KEY)
}

function makeAbortError() {
  return { name: 'AbortError', canceled: true, errMsg: 'request:fail abort' }
}

function httpError(status, body) {
  if (status === 401) clearUnauthorizedSession()
  return { response: { status, data: body || {} } }
}

function withoutStreamParam(path) {
  const splitAt = path.indexOf('?')
  if (splitAt < 0) return path
  const pathname = path.slice(0, splitAt)
  const query = path.slice(splitAt + 1).split('&').filter(part => part && !/^stream=1(?:=|$)/.test(part))
  return query.length ? `${pathname}?${query.join('&')}` : pathname
}

function byteArray(value) {
  if (typeof value === 'string') {
    const bytes = []
    for (let index = 0; index < value.length; index += 1) {
      let point = value.charCodeAt(index)
      if (point >= 0xd800 && point <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          point = 0x10000 + ((point - 0xd800) << 10) + (next - 0xdc00)
          index += 1
        }
      }
      if (point >= 0xd800 && point <= 0xdfff) point = 0xfffd
      if (point < 0x80) bytes.push(point)
      else if (point < 0x800) bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f))
      else if (point < 0x10000) bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f))
      else bytes.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 0x3f), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f))
    }
    return new Uint8Array(bytes)
  }
  if (value && Object.prototype.toString.call(value) === '[object ArrayBuffer]') return new Uint8Array(value)
  if (value && value.buffer && Object.prototype.toString.call(value.buffer) === '[object ArrayBuffer]') {
    return new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength)
  }
  if (value && value.data != null && value.data !== value) return byteArray(value.data)
  throw new Error('搜索返回格式无效')
}

function decodeUtf8(bytes) {
  let result = ''
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index]
    let point = 0
    let count = 0
    if (first < 0x80) { point = first; count = 1 }
    else if (first >= 0xc2 && first <= 0xdf) { point = first & 0x1f; count = 2 }
    else if (first >= 0xe0 && first <= 0xef) { point = first & 0x0f; count = 3 }
    else if (first >= 0xf0 && first <= 0xf4) { point = first & 0x07; count = 4 }
    else throw new Error('搜索结果编码无效')
    if (index + count > bytes.length) throw new Error('搜索结果编码不完整')
    for (let offset = 1; offset < count; offset += 1) {
      const next = bytes[index + offset]
      if ((next & 0xc0) !== 0x80) throw new Error('搜索结果编码无效')
      point = (point << 6) | (next & 0x3f)
    }
    if ((count === 3 && point < 0x800) || (count === 4 && point < 0x10000)
      || (point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff) throw new Error('搜索结果编码无效')
    if (point <= 0xffff) result += String.fromCharCode(point)
    else {
      point -= 0x10000
      result += String.fromCharCode(0xd800 + (point >> 10), 0xdc00 + (point & 0x3ff))
    }
    index += count
  }
  return result
}

function joinByteParts(parts, length) {
  const joined = new Uint8Array(length)
  let offset = 0
  parts.forEach(part => { joined.set(part, offset); offset += part.length })
  return joined
}

function responseHeaders(event) {
  return (event && (event.header || event.headers)) || {}
}

function headerValue(headers, name) {
  const key = Object.keys(headers || {}).find(candidate => candidate.toLowerCase() === name.toLowerCase())
  return key ? String(headers[key] ?? '') : ''
}

function isSearchResponse(body) {
  return !!body && typeof body === 'object' && !Array.isArray(body)
    && (Array.isArray(body.alliances) || Array.isArray(body.members) || Array.isArray(body.regions))
}

function parseJsonBody(data) {
  if (data && typeof data === 'object' && Object.prototype.toString.call(data) !== '[object ArrayBuffer]'
    && !(data.buffer && Object.prototype.toString.call(data.buffer) === '[object ArrayBuffer]')) return data
  if (typeof data === 'string') return JSON.parse(data)
  return JSON.parse(decodeUtf8(byteArray(data)))
}

function normalizedMeta(body, requested) {
  const scope = ['all', 'members', 'alliances', 'regions'].includes(body.scope) ? body.scope
    : (requested && ['all', 'members', 'alliances', 'regions'].includes(requested.scope) ? requested.scope : 'all')
  return {
    type: 'meta',
    q: typeof body.q === 'string' ? body.q : String((requested && requested.q) || ''),
    scope,
    offset: Number.isInteger(body.offset) ? body.offset : Number((requested && requested.offset) || 0),
    limit: Number.isInteger(body.limit) ? body.limit : Number((requested && requested.limit) || 50),
  }
}

function emitJsonSearch(body, requested, onChunk) {
  if (!isSearchResponse(body)) throw new Error('搜索返回格式无效')
  onChunk(normalizedMeta(body, requested))
  ;['regions', 'alliances', 'members'].forEach(type => {
    if (Array.isArray(body[type])) onChunk({ type, rows: body[type] })
  })
  const members = Array.isArray(body.members) ? body.members : []
  const total = Number.isInteger(body.memberTotal) && body.memberTotal >= 0 ? body.memberTotal : members.length
  onChunk({ type: 'member-total', total })
  onChunk({ type: 'done' })
  return body
}

function progressiveSearch(path, options = {}) {
  const onChunk = typeof options.onChunk === 'function' ? options.onChunk : () => {}
  const requestedMeta = options.meta || {}
  let task = null
  let settled = false
  let canceled = false
  let fallbackStarted = false
  let rejectPromise
  let resolvePromise
  let mode = 'waiting-headers'
  const page = options.visit ? currentPage() : null
  const accessToken = token()
  let receiptHeaders = {}
  let responseStatus = null
  let responseContentType = ''
  let preHeaderParts = []
  let preHeaderLength = 0
  let pendingParts = []
  let pendingLength = 0
  let jsonParts = []
  let jsonLength = 0
  let sawMeta = false
  let sawDone = false
  let onHeadersListener = null
  let onChunkListener = null

  const promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject })
  const cleanup = () => {
    if (task && onHeadersListener && typeof task.offHeadersReceived === 'function') task.offHeadersReceived(onHeadersListener)
    if (task && onChunkListener && typeof task.offChunkReceived === 'function') task.offChunkReceived(onChunkListener)
  }
  const rejectOnce = error => {
    if (settled) return
    settled = true
    cleanup()
    rejectPromise(error)
  }
  const resolveOnce = value => {
    if (settled) return
    settled = true
    cleanup()
    if (!fallbackStarted) reportPoints(page, accessToken, responseStatus, receiptHeaders)
    resolvePromise(value)
  }
  const statusError = (status, body) => {
    reportPoints(page, accessToken, status, receiptHeaders, body)
    return httpError(status, body)
  }
  const validateChunk = chunk => {
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw new Error('搜索结果格式无效')
    if (chunk.type === 'meta' && typeof chunk.q === 'string'
      && ['all', 'members', 'alliances', 'regions'].includes(chunk.scope)
      && Number.isInteger(chunk.offset) && Number.isInteger(chunk.limit)) return chunk
    if (['alliances', 'members', 'regions'].includes(chunk.type) && Array.isArray(chunk.rows)) return chunk
    if (chunk.type === 'member-total' && Number.isInteger(chunk.total) && chunk.total >= 0) return chunk
    if (chunk.type === 'done' || (chunk.type === 'error' && typeof chunk.message === 'string')) return chunk
    throw new Error('搜索结果格式无效')
  }
  const consumeLine = bytes => {
    const line = decodeUtf8(bytes).trim()
    if (!line) return
    let chunk
    try { chunk = validateChunk(JSON.parse(line)) } catch (error) {
      if (!sawMeta && line === '{') {
        mode = 'json'
        jsonParts = [byteArray('{')]
        jsonLength = 1
        return
      }
      throw error
    }
    if (chunk.type === 'error') throw new Error(chunk.message || '搜索未完成')
    if (!sawMeta) {
      if (chunk.type !== 'meta') throw new Error('搜索结果缺少起始信息')
      sawMeta = true
    } else if (chunk.type === 'meta') throw new Error('搜索结果重复开始')
    if (sawDone) throw new Error('搜索结果已经结束')
    if (chunk.type === 'done') sawDone = true
    onChunk(chunk)
  }
  const appendJsonBytes = bytes => {
    jsonLength += bytes.length
    if (jsonLength > MAX_BUFFERED_BODY_BYTES) throw new Error('搜索结果批次过大')
    jsonParts.push(bytes)
  }
  const processBytes = bytes => {
    if (mode === 'json') { appendJsonBytes(bytes); return }
    let start = 0
    for (let index = 0; index < bytes.length; index += 1) {
      if (bytes[index] !== 0x0a) continue
      const part = bytes.subarray(start, index)
      if (part.length) {
        pendingLength += part.length
        if (pendingLength > MAX_STREAM_LINE_BYTES) throw new Error('搜索结果行过大')
        pendingParts.push(part)
      }
      const lineBytes = joinByteParts(pendingParts, pendingLength)
      pendingParts = []
      pendingLength = 0
      consumeLine(lineBytes)
      if (mode === 'json') {
        appendJsonBytes(byteArray('\n'))
        if (index + 1 < bytes.length) appendJsonBytes(bytes.subarray(index + 1))
        return
      }
      start = index + 1
    }
    if (start < bytes.length) {
      const part = bytes.subarray(start)
      pendingLength += part.length
      if (pendingLength > MAX_STREAM_LINE_BYTES) throw new Error('搜索结果行过大')
      pendingParts.push(part)
    }
  }
  const flushPreHeader = () => {
    const bytes = joinByteParts(preHeaderParts, preHeaderLength)
    preHeaderParts = []
    preHeaderLength = 0
    if (bytes.length) processBytes(bytes)
  }
  const configureResponseMode = () => {
    if (responseContentType.indexOf('application/json') >= 0 || responseContentType.indexOf('text/json') >= 0) {
      mode = 'json'
      if (preHeaderLength) appendJsonBytes(joinByteParts(preHeaderParts, preHeaderLength))
      preHeaderParts = []
      preHeaderLength = 0
    } else {
      mode = 'ndjson'
      flushPreHeader()
    }
  }
  const handleChunk = event => {
    if (settled || canceled || fallbackStarted) return
    try {
      const bytes = byteArray(event && event.data)
      if (mode === 'waiting-headers') {
        preHeaderLength += bytes.length
        if (preHeaderLength > MAX_BUFFERED_BODY_BYTES) throw new Error('搜索结果批次过大')
        preHeaderParts.push(bytes)
      } else processBytes(bytes)
    } catch (error) {
      rejectOnce(error)
      if (task && typeof task.abort === 'function') task.abort()
    }
  }
  const emitJsonBuffer = () => {
    const body = parseJsonBody(decodeUtf8(joinByteParts(jsonParts, jsonLength)))
    return emitJsonSearch(body, requestedMeta, onChunk)
  }
  const startFallback = (abortCurrent, bodyFromCurrent) => {
    if (settled || canceled || fallbackStarted) return
    fallbackStarted = true
    if (abortCurrent && task && typeof task.abort === 'function') task.abort()
    cleanup()
    task = null
    mode = 'fallback'
    if (typeof options.onFallback === 'function') options.onFallback()
    if (bodyFromCurrent) {
      try { resolveOnce(emitJsonSearch(bodyFromCurrent, requestedMeta, onChunk)) } catch (error) { rejectOnce(error) }
      return
    }
    request(withoutStreamParam(path), {
      method: 'GET',
      timeout: options.timeout || 120000,
      visit: options.visit,
      isCanceled: () => canceled,
      onRequestTask(requestTask) {
        task = requestTask
        if (canceled && task && typeof task.abort === 'function') task.abort()
      },
    }).then(body => {
      if (settled || canceled) return
      resolveOnce(emitJsonSearch(body, requestedMeta, onChunk))
    }).catch(rejectOnce)
  }
  const success = response => {
    if (settled || canceled || fallbackStarted) return
    receiptHeaders = { ...receiptHeaders, ...responseHeaders(response) }
    const status = Number(response && response.statusCode) || responseStatus || 0
    if (!status) { rejectOnce(new Error('搜索响应状态无效')); return }
    if (status && (status < 200 || status >= 300)) {
      let body
      try { body = parseJsonBody(response?.data) } catch { body = null }
      rejectOnce(statusError(status, body))
      return
    }
    try {
      if (!responseStatus && status) responseStatus = status
      // Some WeChat DevTools builds omit statusCode from onHeadersReceived. Keep chunks
      // bounded until success supplies the authoritative status, then parse them.
      if (mode === 'waiting-headers') configureResponseMode()
      if (mode === 'json') {
        let body
        try { body = parseJsonBody(response && response.data) } catch {
          body = parseJsonBody(decodeUtf8(joinByteParts(jsonParts, jsonLength)))
        }
        resolveOnce(emitJsonSearch(body, requestedMeta, onChunk))
        return
      }
      if (!sawMeta && response && response.data != null) {
        let parsed = null
        try { parsed = parseJsonBody(response.data) } catch {}
        if (isSearchResponse(parsed)) { resolveOnce(emitJsonSearch(parsed, requestedMeta, onChunk)); return }
        if (typeof response.data === 'string') processBytes(byteArray(response.data))
        else if (Object.prototype.toString.call(response.data) === '[object ArrayBuffer]') processBytes(byteArray(response.data))
      }
      if (mode === 'json') { resolveOnce(emitJsonBuffer()); return }
      if (pendingLength) {
        const finalLine = joinByteParts(pendingParts, pendingLength)
        pendingParts = []
        pendingLength = 0
        if (!sawMeta) {
          let parsed = null
          try { parsed = JSON.parse(decodeUtf8(finalLine)) } catch {}
          if (isSearchResponse(parsed)) { resolveOnce(emitJsonSearch(parsed, requestedMeta, onChunk)); return }
          if (parsed && typeof parsed === 'object' && parsed.type === 'meta') consumeLine(finalLine)
          else throw new Error('搜索结果格式无效')
        } else consumeLine(finalLine)
      }
      if (!sawDone) throw new Error('搜索连接中断，已收到的结果保留，请重试')
      resolveOnce(response && response.data)
    } catch (error) { rejectOnce(error) }
  }
  const fail = error => {
    if (settled || canceled || fallbackStarted) return
    rejectOnce(error || new Error('network error'))
  }
  const start = () => {
    if (typeof wx.canIUse === 'function') {
      try {
        if (!wx.canIUse('request.enableChunked')) { startFallback(false); return }
      } catch { /* Capability probing is advisory; RequestTask is authoritative. */ }
    }
    const headers = options.visit ? { 'x-wendingtai-visit': options.visit } : {}
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    let createdTask
    try {
      createdTask = wx.request({
        url: `${API_BASE_URL}${path}`,
        method: 'GET',
        header: headers,
        timeout: options.timeout || 120000,
        enableChunked: true,
        dataType: 'text',
        success,
        fail,
      })
    } catch { startFallback(false); return }
    task = createdTask
    if (!task || typeof task.onChunkReceived !== 'function' || typeof task.onHeadersReceived !== 'function') {
      startFallback(true)
      return
    }
    onHeadersListener = event => {
      if (settled || canceled || fallbackStarted) return
      receiptHeaders = responseHeaders(event)
      const status = Number(event && event.statusCode)
      if (Number.isInteger(status) && status > 0) responseStatus = status
      const exhausted = headerValue(receiptHeaders, 'x-wendingtai-points') === 'exhausted'
      if (exhausted && !responseStatus) responseStatus = 429
      if (responseStatus && (responseStatus < 200 || responseStatus >= 300)) {
        rejectOnce(statusError(responseStatus, exhausted ? { error: 'personal_points_exhausted' } : null))
        if (task && typeof task.abort === 'function') task.abort()
        return
      }
      const headers = responseHeaders(event)
      responseContentType = headerValue(headers, 'content-type').toLowerCase()
      const hasHttpSuccess = !!(responseStatus && responseStatus >= 200 && responseStatus < 300)
      const hasAuthorizedStreamMarker = responseContentType.indexOf('application/x-ndjson') >= 0
        && headerValue(headers, 'x-wendingtai-stream-status') === '200'
      // The HTTP statusCode, when present, always wins. Some official WeChat DevTools
      // builds omit it from the early headers event, so only the server's 200-only
      // marker combined with the NDJSON media type permits pre-success rendering.
      if (hasHttpSuccess || (!responseStatus && hasAuthorizedStreamMarker)) {
        try { configureResponseMode() } catch (error) {
          rejectOnce(error)
          if (task && typeof task.abort === 'function') task.abort()
        }
      }
    }
    onChunkListener = handleChunk
    try {
      task.onHeadersReceived(onHeadersListener)
      task.onChunkReceived(onChunkListener)
    } catch { startFallback(true) }
  }

  const abort = () => {
    if (settled || canceled) return
    canceled = true
    if (task && typeof task.abort === 'function') task.abort()
    rejectOnce(makeAbortError())
  }

  start()
  return { promise, abort }
}

module.exports = { TOKEN_KEY, download, get, getCancelable, getProgressiveSearch: progressiveSearch, newVisit, pointsError, post, request, saveToken, token }
