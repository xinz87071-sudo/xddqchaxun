try {
  const saved = localStorage.getItem('wendingtai.theme')
  document.documentElement.dataset.theme = saved === 'light' || saved === 'dark' ? saved : 'light'
} catch {
  document.documentElement.dataset.theme = 'light'
}
