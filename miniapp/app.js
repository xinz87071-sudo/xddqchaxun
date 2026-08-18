const auth = require('./services/auth')

App({
  globalData: {
    authState: null,
  },
  onLaunch() {
    this.globalData.authState = auth.readStoredIdentity()
  },
})
