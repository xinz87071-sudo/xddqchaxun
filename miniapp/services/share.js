const SHARE_TITLE = '一键查询·洞悉妖盟战力风云'
const SHARE_PATH = '/pages/index/index'
const SHARE_IMAGE_URL = '/assets/share-card.jpg'

function createShareMessage() {
  return {
    title: SHARE_TITLE,
    path: SHARE_PATH,
    imageUrl: SHARE_IMAGE_URL,
  }
}

module.exports = { createShareMessage }
