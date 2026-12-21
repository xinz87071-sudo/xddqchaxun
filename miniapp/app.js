const auth = require('./services/auth')
const theme = require('./services/theme')

App({
  globalData: {
    authState: null,
    theme: 'light',
  },
  onLaunch() {
    this.globalData.authState = auth.readStoredIdentity()
    this.globalData.theme = theme.applyTheme(theme.readTheme())

    // WeChat checks and downloads automatically. Only restart a ready package.
    if (typeof wx.getUpdateManager !== 'function') return
    const manager = wx.getUpdateManager()
    if (!manager || !manager.onUpdateReady || !manager.applyUpdate) return
    this._updateManager = manager
    this._updateState = 'waiting'
    manager.onUpdateReady(() => {
      if (this._updateState === 'prompting' || this._updateState === 'applying') return
      this._updateState = 'ready'
      this.showPendingUpdate()
    })
    manager.onUpdateFailed?.(() => {
      if (this._updateState !== 'waiting') return
      this._updateState = 'failed'
      this.showPendingUpdate()
    })
  },
  onShow() {
    this._foreground = true
    this.showPendingUpdate()
  },
  onHide() {
    this._foreground = false
  },
  showPendingUpdate() {
    if (!this._foreground) return
    if (this._updateState === 'failed') {
      this._updateState = 'notified'
      wx.showModal({
        title: '新版下载失败',
        content: '请检查网络，稍后重新打开小程序。',
        showCancel: false,
        confirmText: '知道了',
      })
      return
    }
    if (this._updateState !== 'ready') return
    this._updateState = 'prompting'
    wx.showModal({
      title: '新版本已就绪',
      content: '重启小程序即可使用最新版本。',
      showCancel: false,
      confirmText: '立即重启',
      success: ({ confirm }) => {
        if (!confirm) {
          this._updateState = 'ready'
          return
        }
        this._updateState = 'applying'
        this._updateManager.applyUpdate()
      },
      fail: () => { this._updateState = 'ready' },
    })
  },
})
