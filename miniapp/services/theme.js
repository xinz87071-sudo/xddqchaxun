function normalizeTheme() {
  return 'light'
}

function readTheme() {
  return 'light'
}

function applyTheme() {
  const next = 'light'
  const app = getApp()
  if (app && app.globalData) app.globalData.theme = next
  try {
    wx.setNavigationBarColor({
      frontColor: '#182326',
      backgroundColor: '#f8faf9',
    })
    wx.setTabBarStyle({
      color: '#708187',
      selectedColor: '#246b63',
      backgroundColor: '#ffffff',
      borderStyle: 'white',
    })
  } catch {
    // Navigation and tab bar APIs are unavailable in some unit-test runtimes.
  }
  return next
}

function syncPage(page) {
  const theme = applyTheme(readTheme())
  if (page && typeof page.setData === 'function') page.setData({ theme })
  return theme
}

module.exports = { applyTheme, normalizeTheme, readTheme, syncPage }
