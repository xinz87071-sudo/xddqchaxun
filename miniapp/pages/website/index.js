const share = require('../../services/share')

Page({
  onShareAppMessage() {
    return share.createShareMessage()
  },
})
