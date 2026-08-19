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
  },
})
