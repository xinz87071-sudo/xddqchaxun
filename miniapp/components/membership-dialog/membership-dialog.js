const MEMBERSHIP_WECHAT = 'a19308005193'

Component({
  properties: {
    active: { type: Boolean, value: false },
  },

  methods: {
    noop() {},

    close() {
      this.triggerEvent('close')
    },

    copyWechat() {
      wx.setClipboardData({
        data: MEMBERSHIP_WECHAT,
        success: () => wx.showToast({ title: '微信号已复制', icon: 'success' }),
      })
    },
  },
})
