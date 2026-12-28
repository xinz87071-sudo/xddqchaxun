const { normalizeCrossRegion } = require('../../services/crossRegionCards')

Component({
  properties: {
    region: {
      type: Object,
      value: null,
      observer(value) {
        this.setData({ card: normalizeCrossRegion(value) })
      },
    },
  },
  data: { card: null },
  methods: {
    preview() {
      const card=this.data.card
      if (card?.nextRegionId && card.mergePreviewLabel) wx.navigateTo({url:'/pages/merge-preview/index?regionId='+card.id})
    },
    openGuild(event) {
      const row = event.currentTarget.dataset.alliance || {}
      if (!Number.isSafeInteger(row.regionId) || row.regionId < 1 || !/^[A-Za-z0-9._~-]{1,128}$/.test(row.unionId)) return
      this.triggerEvent('openguild', { row })
    },
  },
})
