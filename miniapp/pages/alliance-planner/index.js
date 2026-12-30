const auth = require('../../services/auth')
const api = require('../../services/plannerApi')
const model = require('../../services/plannerModel')
const share = require('../../services/share')
const blank = () => ({release:{},releaseLimit:3,releaseOpen:false,ready:null,quota:['','','',''],manual:false,dirty:false,protectedIds:[],named:[],counts:[0,0,0,0,0]})
const dateFor = t => t?.mergeDate || (t?.mergeMonth ? t.mergeMonth+'-01' : '')
function targetOf(region,union) {
  if (!Number.isSafeInteger(+region) || +region<=0 || !/^[\w.~-]{1,128}$/.test(String(union || ''))) return null
  return {regionId:+region,unionId:String(union)}
}
Page({
  ...model.pickerActions,
  data:{
    ...blank(),loading:true,busy:false,allowed:false,query:'',options:[],searching:false,searched:false,error:'',
    grades:model.tiers,quotaGrades:model.tiers.slice(0,4),mode:'named',future:false,dates:model.dateChoices(),date:'',capacity:'65',hold:'1.5',
    target:null,title:'',result:null,view:'plan',picker:null,details:false,form:{},jobStatus:'',
  },
  onShareAppMessage(){return share.createShareMessage()},
  async onLoad(options) {
    this._members=[]
    this._seq=0
    this._search=0
    try {
      const identity=await auth.ensureLogin()
      if (this._dead) return
      if (!api.member(identity)) return this.setData({loading:false,allowed:false})
      const user=identity.siteUser
      this._uid=user.id
      this.setData({allowed:true})
      let target=targetOf(options.regionId,options.unionId)
      const own=targetOf(user.region_id,user.union_id)
      let last
      if (!target) {
        try {last=await api.saved()} catch {last=undefined}
        if (this._dead) return
        target=last?.target || own
      }
      const date=dateFor(target)
      if (!target) return this.update({loading:false})
      const isOwn=own && own.unionId===target.unionId && own.regionId===target.regionId
      return this.choose(target,options.name || (isOwn ? user.alliance_name : ''),date,last)
    } catch (error) {if (!this._dead) this.setData({loading:false,error:api.message(error)})}
  },
  onShow(){
    this._hidden=false
    if (!this._uid) return
    const identity=auth.readStoredIdentity()
    if (!api.member(identity) || identity.siteUser.id!==this._uid) {
      this._dead=true
      this._preflight?.abort()
      this.setData({allowed:false,result:null,picker:null})
      return wx.switchTab({url:'/pages/profile/index'})
    }
    this.schedule()
  },
  onHide(){this._hidden=true;clearTimeout(this._timer)},
  onUnload(){this._dead=true;this._seq++;this._search++;this._preflight?.abort();clearTimeout(this._timer);clearTimeout(this._searchTimer)},
  profile(){wx.switchTab({url:'/pages/profile/index'})},
  update(patch){
    if (this._dead) return
    const data={...this.data,...patch}
    this.setData({...patch,form:model.planState(data,this._members)})
  },
  inputQuery(e) {
    if (this.data.busy) return
    const query=e.detail.value
    this.setData({query,options:[],searched:false,searching:false})
    clearTimeout(this._searchTimer)
    this._search++
    if(query.trim()) this._searchTimer=setTimeout(()=>this.search(),300)
  },
  async search(){
    clearTimeout(this._searchTimer)
    const q=this.data.query.trim(), id=++this._search
    if (!q || this.data.busy) return
    this.setData({searching:true,error:''})
    try {
      const result=await api.search(q)
      if (id===this._search) this.setData({searching:false,searched:true,options:(result.alliances || []).slice(0,20)})
    } catch(error) {if(id===this._search) this.setData({searching:false,error:api.message(error)})}
  },
  chooseOption(e) {
    const g=this.data.options[e.currentTarget.dataset.index]
    if (!g || this.data.busy) return
    const target=targetOf(g.regionId,g.unionId)
    if(target) this.choose(target,g.name,this.data.future?this.data.date:'')
  },
  choose(base,title,date,last) {
    const target=targetOf(base.regionId,base.unionId)
    if (!target || this.data.busy) return
    clearTimeout(this._timer);clearTimeout(this._searchTimer);this._search++
    if(date) {
      target.mergeMonth=date.slice(0,7)
      if(!date.endsWith('-01')) target.mergeDate=date
    }
    // Date-only changes keep selections that still appear in the new roster.
    const keep=!!date && this.data.future && target.regionId===this.data.target?.regionId &&
      target.unionId===this.data.target?.unionId
    const selections=keep?{named:this.data.named,protectedIds:this.data.protectedIds}:{}
    this._members=[];this._saved=null;this._siteQuota=null;this._job=null
    this.update({...blank(),...selections,siteQuota:false,target,title:title || '妖盟 '+target.unionId,future:!!date,date,mode:'named',
      options:[],query:'',searched:false,searching:false,result:null,view:'plan',jobStatus:'',error:'',picker:null,details:false})
    return this.preflight(false,last)
  },
  setRange(e){
    const future=e.currentTarget.dataset.value==='future'
    if(!this.data.target || future===this.data.future || this.data.loading || this.data.busy) return
    this.choose(this.data.target,this.data.title,future?this.data.dates.initial:'')
  },
  setDate(e){if(!this.data.loading && e.detail.value!==this.data.date) this.choose(this.data.target,this.data.title,e.detail.value)},
  setMode(e){if (!this.data.busy && !this.data.future) this.update({mode:e.currentTarget.dataset.value})},
  toggleRelease(){this.update({releaseOpen:!this.data.releaseOpen})},
  moreRelease(){this.update({releaseLimit:this.data.releaseLimit+3})},
  autoRelease(){if(!this.data.busy) this.update({release:{}})},
  setRelease(e){
    if(!this.data.busy) this.update({release:{...this.data.release,[e.currentTarget.dataset.day]:e.detail.value}})
  },
  field(e){
    const {key,index}=e.currentTarget.dataset
    if (this.data.busy) return
    if(key==='capacity'||key==='hold') return this.update({[key]:e.detail.value})
    const values=this.data[key].slice()
    values[index]=e.detail.value
    this.update({[key]:values,...(key==='quota'?{dirty:true}:{})})
  },
  toggleQuota(){
    if(this.data.manual && this._siteQuota) {
      this.update({manual:false,quota:this._siteQuota,dirty:false})
      this.preflight(false)
    } else this.update({manual:true})
  },
  retry(){if(!this.data.loading && !this.data.busy) this.preflight(this.data.manual)},
  async preflight(manual,last){
    const target=this.data.target
    if(!target) return
    const seq=++this._seq, valid=()=>!this._dead && seq===this._seq
    this._preflight?.abort()
    this.update({loading:true,error:'',jobStatus:'',ready:null,retrying:false})
    const quota=manual?this.data.quota.map(Number):undefined
    const read=()=>{
      this._preflight=api.members(target,quota)
      return this._preflight.promise
    }
    if (last===undefined && !this._saved) api.saved(target).then(job=>{
      if(valid() && job && !this._job) this.restore(job)
    }).catch(()=>{})
    else if(last) this.restore(last)
    try {
      let data
      try {
        data=await read()
      } catch(error) {
        if(!valid()) return
        const timeout=error.response?.data?.error==='planner_timeout' || /timeout/i.test(error.errMsg || '')
        if(!target.mergeMonth || !timeout) throw error
        this.update({retrying:true})
        data=await read()
      }
      if(!valid()) return
      const ready=data.readiness
      this._members=[...(data.members || [])].sort(model.byPower)
      const own=this._members.find(m=>m.own)
      const ids=new Set(this._members.filter(m=>!m.own).map(m=>m.id))
      const ownIds=new Set(this._members.filter(m=>m.own).map(m=>m.id))
      if (!manual) this._siteQuota=data.currentQuota?.map(String) || null
      const needs=!data.currentQuota && (ready.dataState==='ready' || (ready.issues?.length>0 && ready.issues.every(i=>i.code==='quota_unknown')))
      this.update({ready,loading:false,dirty:false,manual:manual || !!needs,siteQuota:!!this._siteQuota,
        quota:(data.currentQuota || quota || ['','','','']).map(String),dates:model.dateChoices(ready.asOfDay),
        named:this.data.named.filter(id=>ids.has(id)),protectedIds:this.data.protectedIds.filter(id=>ownIds.has(id)),
        title:own?.unionName || this.data.title,
        result:this._saved?model.planResult(this._saved,this._members):this.data.result})
      this.schedule()
    } catch(error) {if(valid()) this.update({loading:false,error:api.message(error)})}
    finally {if(valid()) this._preflight=null}
  },
  restore(job) {
    const t=this.data.target
    if (!job || !t || String(job.target.unionId)!==t.unionId || job.target.regionId!==t.regionId || dateFor(job.target)!==dateFor(t)) return
    if (!job.result?.complete) return
    this._saved=job
    this.update({result:model.planResult(job,this._members)})
    this.schedule()
  },
  openPicker(e) {
    if(this.data.busy || this.data.loading || !this.data.ready) return
    const protect=e.currentTarget.dataset.kind==='protect'
    model.showPicker(this,protect?'protect':'named',this._members.filter(m=>m.own===protect),protect?this.data.protectedIds:this.data.named)
  },
  acceptSelection(kind,ids){this.update({[kind==='protect'?'protectedIds':'named']:ids})},
  remove(e){
    const field=e.currentTarget.dataset.kind==='protect'?'protectedIds':'named'
    if(!this.data.busy) this.update({[field]:this.data[field].filter(id=>id!==e.currentTarget.dataset.id)})
  },
  async start() {
    if(this.data.form.reason || this.data.busy) return
    const body=model.planBody(this.data)
    clearTimeout(this._timer)
    this._seq++
    this.update({busy:true,error:'',jobStatus:'正在提交…'})
    try {
      const job=await api.start(this.data.target,body)
      if(!this._dead) this.receive(job)
    } catch(error) {this.update({busy:false,error:api.message(error),jobStatus:''});this.schedule()}
  },
  receive(job){
    this._job=job
    const busy=job.status==='running'
    const progress=job.queuePosition?'正在排队，第 '+job.queuePosition+' 位，轮到后自动开始':'正在推演…'
    let status=busy?progress:job.status==='cancelled'?'已取消本次规划':job.result?.reason || job.issues?.[0]?.message || ''
    if (job.error) status=api.message(job)
    if (!status && !job.result?.complete) status='本次未找到完整方案，请调整招募人数或名额。'
    const patch={busy,jobStatus:status,error:'',canCancel:busy}
    if(job.result?.complete) {
      this._saved=job
      Object.assign(patch,{result:model.planResult(job,this._members),view:'plan',details:false})
    }
    this.update(patch);this.schedule()
  },
  schedule(){
    clearTimeout(this._timer)
    if (this._dead || this._hidden || this.data.loading) return
    if(this._job?.status==='running') this._timer=setTimeout(()=>this.poll(false),2000)
    else if(this._saved && !this._saved.saveFailed && !this.data.busy) {
      const seq=this._seq
      this._timer=setTimeout(async()=>{
        try {
          const job=await api.saved(this.data.target)
          if(!this._dead && this._seq===seq && job?.id===this._saved?.id) this.restore(job)
        } catch { /* Keep the last successful plan while offline. */ }
        this.schedule()
      },15*60000)
    }
  },
  async poll(cancel){
    const id=this._job?.id
    if (!id || !this.data.busy || this._dead) return
    clearTimeout(this._timer)
    const ticket=(this._ticket || 0)+1
    this._ticket=ticket
    try {
      const job=await api.job(this.data.target,id,cancel)
      if(!this._dead && this._ticket===ticket) this.receive(job)
    } catch(error) {
      if (this._dead || this._ticket!==ticket) return
      if ([401,403,404].includes(error.response?.status)) {
        this._job=null
        this.update({busy:false,canCancel:false,error:api.message(error),jobStatus:''})
      } else {
        this.update({error:api.message(error),jobStatus:'正在重新获取进度…'})
        this.schedule()
      }
    }
  },
  cancel(){this.poll(true)},
  changeView(e){this.setData({view:e.currentTarget.dataset.view})},
  toggleDetail(){this.setData({details:!this.data.details})},
})
