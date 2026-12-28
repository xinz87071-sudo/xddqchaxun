// Each stop is a planning period, including a possible mid-month reassessment.
// Keep unreported periods on the axis but never connect a line across a gap.
function draw(plot, data) {
  const {ctx, width, height, left, right} = plot
  const {points, selected, focus, legend} = data
  if (points.length < 2) return
  const last = points.length - 1
  const merge = points.findIndex(p => p.merge)
  const top = merge < 0 ? 14 : 24
  const bottom = height - 25
  const peak = Math.max(1, ...points.flatMap(p => p.grades.map(g => g.count)))
  const step = [1,2,3,5,10,15,20,25,30,40,50].find(n => n * 5 >= peak) || Math.ceil(peak / 5)
  const ticks = Math.max(2, Math.ceil(peak / step))
  const x = i => left + (right - left) * i / last
  const y = n => bottom - (bottom - top) * n / (ticks * step)
  ctx.clearRect(0, 0, width, height)
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 1
  ctx.fillStyle = '#657b7d'
  ctx.strokeStyle = '#e4edeb'
  for (let i = 0; i <= ticks; i++) {
    const at = y(i * step)
    ctx.fillText(String(i * step), left - 9, at)
    ctx.beginPath()
    ctx.moveTo(left, at)
    ctx.lineTo(right, at)
    ctx.stroke()
  }
  ctx.textAlign = 'center'
  const slots = Math.max(1, Math.floor((right - left) / 52))
  const stride = Math.ceil(last / slots)
  const labels = [0, last]
  if (merge >= 0) {
    ctx.fillStyle = '#21695e'
    ctx.fillText('合区', x(merge), 9)
  }
  // Give the merge date priority without colliding with the first/last label.
  const addLabel = i => {
    if (i >= 0 && labels.every(j => Math.abs(x(i) - x(j)) >= 44)) labels.push(i)
  }
  addLabel(merge)
  for (let i = stride; i < last; i += stride) addLabel(i)
  for (const i of labels) {
    ctx.fillStyle = i === selected || i === merge ? '#21695e' : '#657b7d'
    ctx.fillText(points[i].axis, x(i), bottom + 16)
  }
  ctx.setLineDash([3, 3])
  for (const i of new Set([merge, selected])) {
    if (i < 0) continue
    ctx.strokeStyle = i === selected ? '#67958e' : '#b6d4ce'
    ctx.beginPath()
    ctx.moveTo(x(i), top - 5)
    ctx.lineTo(x(i), bottom)
    ctx.stroke()
  }
  ctx.setLineDash([])
  // Draw the highlighted tier last so equal values can still be inspected.
  const order = legend.map((_, i) => i).filter(i => i !== focus)
  if (focus >= 0) order.push(focus)
  for (const tier of order) {
    const color = legend[tier].color
    ctx.globalAlpha = focus < 0 || tier === focus ? 1 : 0.16
    ctx.strokeStyle = color
    ctx.lineWidth = tier === focus ? 2.6 : 2
    ctx.lineJoin = 'round'
    ctx.beginPath()
    points.forEach((p, i) => {
      if (!p.grades.length) return
      const value = y(p.grades[tier].count)
      if (points[i-1]?.grades.length) ctx.lineTo(x(i), value)
      else ctx.moveTo(x(i), value)
    })
    ctx.stroke()
    points.forEach((p, i) => {
      if (!p.grades.length) return
      const active = i === selected
      ctx.beginPath()
      ctx.arc(x(i), y(p.grades[tier].count), active ? 3.6 : last > 12 ? 1.7 : 2.6, 0, Math.PI * 2)
      ctx.fillStyle = active ? color : '#fff'
      ctx.fill()
      ctx.strokeStyle = active ? '#fff' : color
      ctx.lineWidth = active ? 1 : 1.6
      ctx.stroke()
    })
  }
  ctx.globalAlpha = 1
}

Component({
  properties: {points: {type: Array, value: [], observer: 'refresh'}},
  data: {selected:0, focus:-1, legend:[], dates:[]},
  lifetimes: {
    ready() {
      this._ready = true
      this.refresh()
      this.measure()
    },
    detached() {
      this._ready = false
      this._plot = null
    },
  },
  pageLifetimes: {resize() { this.measure() }},
  methods: {
    refresh() {
      const {points} = this.data
      if (!this._ready || !points.length) return
      const legend = points.find(p => p.grades.length)?.grades || []
      const dates = points.map(p => p.date + ' · ' + p.label)
      this.setData({legend, dates, selected:points.length - 1, focus:-1}, () => this.paint())
    },
    measure() {
      wx.createSelectorQuery().in(this).select('#gradeTrend').fields({node:true, size:true, rect:true}).exec(res => {
        const field = res?.[0]
        if (!this._ready || !field?.node || !field.width || !field.height) return
        const {node, width, height} = field
        const ratio = wx.getWindowInfo?.().pixelRatio || 1
        node.width = Math.round(width * ratio)
        node.height = Math.round(height * ratio)
        const ctx = node.getContext('2d')
        ctx.scale(ratio, ratio)
        this._plot = {ctx, width, height, offset:field.left || 0, left:32, right:width - 20}
        this.paint()
      })
    },
    paint() {
      if (this._plot) draw(this._plot, this.data)
    },
    select(index) {
      if (!this.data.points[index] || index === this.data.selected) return
      this.setData({selected:index}, () => this.paint())
    },
    onPick(e) { this.select(Number(e.detail.value)) },
    onTouch(e) {
      const touch = e.touches?.[0]
      if (!touch || !this._plot) return
      const {offset, left, right} = this._plot
      const x = touch.x ?? touch.clientX - offset
      const fraction = Math.max(0, Math.min(1, (x - left) / (right - left)))
      this.select(Math.round(fraction * (this.data.points.length - 1)))
    },
    onFocus(e) {
      const tier = Number(e.currentTarget.dataset.index)
      this.setData({focus:this.data.focus === tier ? -1 : tier}, () => this.paint())
    },
  },
})
