const { data, onLoad, onUnload, onShow: _onShow, ...actions } = require('../../pages/member-detail/model')

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { target: Object },
  data: { ...data, embedded: true, visible: true },
  lifetimes: {
    attached() { onLoad.call(this, this.properties.target) },
    ready() { if (this.data.member) this.drawActiveHistory() },
    detached() { onUnload.call(this) },
  },
  methods: {
    ...actions,
    close() { this.setData({ visible: false }) },
    afterClose() { this.triggerEvent('close') },
    noop() {},
  },
})
