const api = require('./api')

function readStoredIdentity() {
  return wx.getStorageSync('wendingtai_mini_identity') || null
}

function saveIdentity(identity) {
  wx.setStorageSync('wendingtai_mini_identity', identity || null)
  const app = getApp()
  if (app && app.globalData) app.globalData.authState = identity || null
}

function login() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(loginResult) {
        if (!loginResult.code) {
          reject(new Error('微信登录凭证为空'))
          return
        }
        api.post('/api/mini/auth/login', { code: loginResult.code })
          .then((result) => {
            api.saveToken(result.token)
            saveIdentity(result.identity)
            resolve(result.identity)
          })
          .catch(reject)
      },
      fail: reject,
    })
  })
}

function ensureLogin() {
  if (!api.token()) return login()
  return refreshIdentity().catch((error) => {
    if (error && error.response && error.response.status === 401) return login()
    throw error
  })
}

function refreshIdentity() {
  return api.get('/api/mini/me')
    .then((result) => {
      saveIdentity(result.identity)
      return result.identity
    })
    .catch((error) => {
      if (error && error.response && error.response.status === 401) {
        api.saveToken('')
        saveIdentity(null)
      }
      throw error
    })
}

module.exports = { ensureLogin, login, readStoredIdentity, refreshIdentity, saveIdentity }
