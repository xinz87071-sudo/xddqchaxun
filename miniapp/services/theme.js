const STORAGE_KEY = 'wendingtai_mini_theme'
const THEMES = ['light', 'dark']

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : 'light'
}

function readTheme() {
  return normalizeTheme(wx.getStorageSync(STORAGE_KEY))
}

function applyTheme(theme) {
  const next = normalizeTheme(theme)
  const app = getApp()
  if (app && app.globalData) app.globalData.theme = next
  try {
    wx.setNavigationBarColor({
      frontColor: next === 'dark' ? '#f1f4f8' : '#182326',
      backgroundColor: next === 'dark' ? '#11161f' : '#f8faf9',
    })
    wx.setTabBarStyle({
      color: next === 'dark' ? '#8994a8' : '#708187',
      selectedColor: next === 'dark' ? '#8aa4ff' : '#246b63',
      backgroundColor: next === 'dark' ? '#11161f' : '#ffffff',
      borderStyle: next === 'dark' ? 'black' : 'white',
    })
  } catch {
    // Navigation and tab bar APIs are unavailable in some unit-test runtimes.
  }
  return next
}

function updatePages(theme) {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  pages.forEach((page) => {
    if (page && typeof page.setData === 'function') page.setData({ theme })
  })
}

function saveTheme(theme) {
  const next = normalizeTheme(theme)
  wx.setStorageSync(STORAGE_KEY, next)
  applyTheme(next)
  updatePages(next)
  return next
}

function toggleTheme() {
  return saveTheme(readTheme() === 'dark' ? 'light' : 'dark')
}

function syncPage(page) {
  const theme = applyTheme(readTheme())
  if (page && typeof page.setData === 'function') page.setData({ theme })
  return theme
}

module.exports = { STORAGE_KEY, applyTheme, normalizeTheme, readTheme, saveTheme, syncPage, toggleTheme }
