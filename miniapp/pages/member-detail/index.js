const memberDetail = require('./model')
const share = require('../../services/share')

Page({
  ...memberDetail,
  onShareAppMessage() {
    return share.createShareMessage()
  },
})
