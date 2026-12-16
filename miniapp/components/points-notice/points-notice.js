Component({
  data: { mode: '', remaining: 0, ads: 0 },
  lifetimes: {
    detached() { clearTimeout(this._timer) },
  },
  pageLifetimes: {
    hide() { this.close() },
  },
  methods: {
    noop() {},
    close() {
      clearTimeout(this._timer)
      this.setData({ mode: '' })
    },
    show(notice) {
      clearTimeout(this._timer)
      if (notice.kind === 'exhausted') {
        const ads = typeof wx.createRewardedVideoAd === 'function' ? notice.ads : 0
        this.setData({ mode: 'exhausted', ads })
        return
      }
      if (this.data.mode === 'exhausted' || this.data.mode === 'membership') return
      let first = false
      try {
        const id = wx.getStorageSync('wendingtai_mini_identity')?.identityId
        const key = `wendingtai_points_rules_v1_${id}`
        first = Boolean(id && !wx.getStorageSync(key))
        if (first) wx.setStorageSync(key, true)
      } catch { /* A storage error must not hide the debit. */ }
      const mode = first || this.data.mode === 'rules' ? 'rules' : 'toast'
      this.setData({ mode, remaining: notice.remaining })
      if (mode === 'toast') this._timer = setTimeout(() => this.close(), notice.remaining <= 1 ? 3000 : 2000)
    },
    openRewards() {
      this.close()
      wx.switchTab({ url: '/pages/profile/index' })
    },
    openMembership() { this.setData({ mode: 'membership' }) },
  },
})
