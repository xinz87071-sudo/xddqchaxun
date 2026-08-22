const { API_BASE_URL } = require('./config')

const TOKEN_KEY = 'wendingtai_mini_token'

function token() {
  return wx.getStorageSync(TOKEN_KEY) || ''
}

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.header || {}) }
    const accessToken = token()
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    wx.request({
      url: `${API_BASE_URL}${path}`,
      method: options.method || 'GET',
      data: options.data,
      header: headers,
      timeout: options.timeout || 15000,
      success(response) {
        const body = response.data || {}
        if (response.statusCode === 401) {
          saveToken('')
          wx.removeStorageSync('wendingtai_mini_identity')
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(body)
          return
        }
        reject({ response: { status: response.statusCode, data: body } })
      },
      fail(error) {
        reject(error)
      },
    })
  })
}

function get(path, options) {
  return request(path, { ...options, method: 'GET' })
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

module.exports = { TOKEN_KEY, download, get, post, request, saveToken, token }
