// 更换群码时与网页 AccountCommunity 一起更新；当天北京时间 0 点起失效。
const expiryDate = '2026-12-24'
const expiresAt = Date.parse(expiryDate + 'T00:00:00+08:00')
const [, month, day] = expiryDate.split('-').map(Number)

Component({
  data: {
    visible: true, expired: true, failed: false, enlarged: false,
    expiryLabel: month + '月' + day + '日前有效',
  },
  lifetimes: {
    attached() { this.checkExpiry() },
    detached() { clearTimeout(this.expiryTimer) },
  },
  pageLifetimes: {
    show() { this.checkExpiry() },
  },
  methods: {
    checkExpiry() {
      clearTimeout(this.expiryTimer)
      const remaining = expiresAt - Date.now()
      if (!(remaining > 0)) {
        this.setData({ expired: true, enlarged: false })
        return
      }
      this.setData({ expired: false })
      this.expiryTimer = setTimeout(() => this.checkExpiry(), Math.min(remaining, 86400000))
    },
    toggleSize() {
      if (Date.now() >= expiresAt) return this.checkExpiry()
      this.setData({ enlarged: !this.data.enlarged })
    },
    imageFailed() { this.setData({ failed: true, enlarged: false }) },
    retry() {
      this.checkExpiry()
      this.setData({ failed: false })
    },
    close() { this.setData({ visible: false }) },
    afterClose() { this.triggerEvent('close') },
    noop() {},
  },
})
