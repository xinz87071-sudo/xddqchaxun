const { buildRadarModel, compareDecimalValues, decimalRatio } = require('../../services/playerCompareChart')

Component({
  properties: {
    players: { type: Array, value: [], observer: 'refresh' },
    rows: { type: Array, value: [], observer: 'refresh' },
    historyMode: { type: Boolean, value: false, observer: 'refresh' },
  },
  data: { tableRows: [] },
  lifetimes: {
    ready() { this.refresh() },
  },
  methods: {
    refresh() {
      const players = this.data.players || []
      const rows = this.data.rows || []
      const tableRows = rows.map((row) => {
        const maximum = row.values.reduce((best, value) => (
          value.raw != null && (best == null || compareDecimalValues(value.raw, best) > 0) ? value.raw : best
        ), null)
        return {
          ...row,
          values: row.values.map((value) => ({
            ...value,
            ratio: maximum == null ? 0 : decimalRatio(value.raw, maximum) || 0,
            focused: players.find((player) => player.key === value.key)?.focused || false,
          })),
        }
      })
      this.setData({ tableRows }, () => {
        if (this.data.rows.length >= 3 && this.data.rows.length <= 12) this.drawRadar()
      })
    },
    focusPlayer(event) {
      this.triggerEvent('focus', { key: event.currentTarget.dataset.key })
    },
    drawRadar() {
      wx.createSelectorQuery().in(this).select('#radarCanvas').fields({ node: true, size: true }).exec((result) => {
        const field = result?.[0]
        if (!field?.node || !field.width || !field.height) return
        const canvas = field.node
        const context = canvas.getContext('2d')
        const ratio = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 1
        canvas.width = Math.round(field.width * ratio)
        canvas.height = Math.round(field.height * ratio)
        context.scale(ratio, ratio)
        context.clearRect(0, 0, field.width, field.height)
        const model = buildRadarModel(this.data.rows || [], this.data.players || [], field.width, field.height)
        if (model.mode !== 'radar') return
        context.lineWidth = 1
        context.strokeStyle = '#d3dde0'
        model.rings.forEach((ring, index) => {
          context.beginPath()
          ring.forEach((point, pointIndex) => pointIndex ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y))
          context.closePath()
          context.fillStyle = index === 0 ? '#e9eff1' : 'transparent'
          if (index === 0) context.fill()
          context.stroke()
        })
        model.axes.forEach((axis) => {
          context.beginPath()
          context.moveTo(axis.start.x, axis.start.y)
          context.lineTo(axis.end.x, axis.end.y)
          context.stroke()
          context.fillStyle = '#465a60'
          context.font = '11px sans-serif'
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillText(axis.label, axis.text.x, axis.text.y)
        })
        model.series.filter((series) => !series.focused).concat(model.series.filter((series) => series.focused)).forEach((series) => {
          const valid = series.points.filter(Boolean)
          if (!valid.length) return
          context.save()
          context.globalAlpha = series.focused ? 1 : 0.3
          context.strokeStyle = series.color
          context.fillStyle = series.color
          context.lineWidth = 2
          if (valid.length === series.points.length) {
            context.beginPath()
            series.points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y))
            context.closePath()
            context.globalAlpha *= 0.13
            context.fill()
            context.globalAlpha = series.focused ? 1 : 0.3
            context.stroke()
          } else {
            series.points.forEach((point, index) => {
              const previous = series.points[(index + series.points.length - 1) % series.points.length]
              if (!point || !previous) return
              context.beginPath()
              context.moveTo(previous.x, previous.y)
              context.lineTo(point.x, point.y)
              context.stroke()
            })
          }
          series.points.filter(Boolean).forEach((point) => {
            context.beginPath()
            context.arc(point.x, point.y, 3, 0, Math.PI * 2)
            context.fill()
          })
          context.restore()
        })
      })
    },
  },
})
