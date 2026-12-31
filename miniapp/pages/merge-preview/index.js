const api = require('../../services/api')
const auth = require('../../services/auth')
const planner = require('../../services/plannerApi')
const model = require('../../services/plannerModel')
const merge = require('../../services/miniMerge')
const { formatPower } = require('../../services/format')
const share = require('../../services/share')
Page({
  ...model.pickerActions,
  data:{
    loading:true,busy:false,view:'board',title:'合区预览',sides:[],board:[],error:'',scope:0,initial:0,
    top:'65',valid:true,manual:false,loaded:false,canSimulate:false,picker:null,summary:null,
    analyzed:false,forecast:false,day:'',listed:0,available:0,missing:0,line:'',
    guildIds:[],guildNames:'',guildPicker:null,lineInput:'',editingLine:false,linePlaceholder:'',editable:false,invalidLine:false,hasLine:false,
  },
  onShareAppMessage(){return share.createShareMessage()},
  onLoad(opts){this._id=Number(opts.regionId);return this.loadPair()},
  onUnload(){this._dead=true},
  onShow(){
    if (this._token && this._token!==api.token()) {
      this._dead=true
      this.setData({summary:null,picker:null,guildPicker:null})
      wx.navigateBack()
    }
  },
  async loadPair(){
    this.setData({loading:true,error:''})
    try {
      const identity=await auth.ensureLogin()
      const pair=await api.get('/api/mini/data/cross/regions?pairId='+this._id)
      if(this._dead) return
      if(!pair.sides || pair.sides.length!==2) throw new Error('合区范围已更新，请刷新跨服列表')
      this._token=api.token()
      this._pair=pair
      const initial=pair.sides.findIndex(s=>s.id===this._id)
      if(initial<0) throw new Error('位面已变更，请重新选择')
      this.setData({loading:false,board:merge.mergeBoard(pair),title:pair.label,
        sides:pair.sides.map(s=>s.label),scope:initial,initial,canSimulate:!!identity && !identity.reviewAccess})
    } catch(error){if(!this._dead) this.setData({loading:false,error:planner.message(error)})}
  },
  openGuild(e){
    const row=this.data.board[e.currentTarget.dataset.index]
    wx.navigateTo({url:'/pages/guild-detail/index?regionId='+row.regionId+'&unionId='+encodeURIComponent(row.id)})
  },
  switchView(e){
    const view=e.currentTarget.dataset.view
    if(this.data.busy || (view==='sim'&&!this.data.canSimulate)) return
    this.setData({view,error:''})
    if(view==='sim'&&!this._roster) return this.loadTeam()
  },
  async loadTeam(){
    if(this.data.busy) return
    this.setData({busy:true,error:'',loaded:false,summary:null})
    this._manual=null;this._paid=null;this._roster=null
    const [a,b]=this._pair.sides
    try {
      const roster=await planner.simulation(a.id,b.id)
      if(this._dead) return
      this._roster=roster
      this._players=merge.players(this.data.board,roster,this.data.initial)
      const counts=new Map()
      for(const m of this._players) counts.set(m.unionId,(counts.get(m.unionId) || 0)+1)
      this._options=this.data.board.filter(g=>counts.has(g.id)).map(g=>({
        id:g.id,name:g.name,side:g.side,count:counts.get(g.id),
      }))
      this.setData({day:roster.day,busy:false,loaded:true,guildIds:[],guildPicker:null})
      this.refresh()
    } catch(error){if(!this._dead) this.setData({busy:false,error:planner.message(error)})}
  },
  refresh(){
    const {scope,top,board,guildIds,lineInput}=this.data
    const selected=new Set(guildIds)
    const inScope=(id,side)=>selected.size?selected.has(id):scope===2 || side===scope
    this._pool=this._players.filter(m=>inScope(m.unionId,m.side))
    const valid=/^\d+$/.test(top) && +top>=1 && +top<=200
    const team=merge.teamFor(this._pool,valid?+top:0,this._manual)
    this._ids=team.map(m=>m.id)
    const key=[...this._ids].sort().join(',')
    if(this._paid?.key!==key) this._paid=null
    this._analysis=this._roster.analysis || this._paid?.data
    const analysis=this._analysis
    const editable=!!analysis?.allowCustomLine && this._pair.sides.every(s=>s.size===32)
    this._customLine=editable?merge.parseSimulationLine(lineInput):undefined
    const forecast=!!analysis?.forecast || editable
    this.setData({valid,manual:!!this._manual,error:'',analyzed:!!analysis,forecast,editable,
      invalidLine:!!(editable && lineInput.trim() && !this._customLine),hasLine:!!(analysis?.supremeLine || this._customLine),
      guildNames:this._options.filter(g=>selected.has(g.id)).map(g=>(g.side?'B · ':'A · ')+g.name).join('、'),
      line:analysis?.supremeLine?formatPower(analysis.supremeLine):'',missing:analysis?.missingMembers || 0,
      available:this._pool.length,
      listed:board.filter(g=>inScope(g.id,g.side)).reduce((n,g)=>n+Number(g.count||0),0),
      summary:merge.summarize(team,analysis,this._forecast && forecast,this._customLine)})
  },
  selectScope(e){
    if(this.data.busy) return
    this._manual=null;this.setData({scope:Number(e.currentTarget.dataset.scope),guildIds:[]});this.refresh()
  },
  restoreTop(){if(!this.data.busy){this._manual=null;this.refresh()}},
  openGuildFilter(){
    if(this.data.busy) return
    const selected=new Set(this.data.guildIds)
    this.setData({guildPicker:this._options.map(g=>({...g,checked:selected.has(g.id)}))})
  },
  toggleGuild(e){
    const index=Number(e.currentTarget.dataset.index)
    const guildPicker=this.data.guildPicker.map((g,i)=>i===index?{...g,checked:!g.checked}:g)
    this.setData({guildPicker})
  },
  closeGuildFilter(){this.setData({guildPicker:null})},
  confirmGuilds(){
    const ids=this.data.guildPicker.filter(g=>g.checked).map(g=>g.id)
    this.closeGuildFilter()
    if(ids.length===this.data.guildIds.length && ids.every(id=>this.data.guildIds.includes(id))) return
    this._manual=null
    this.setData({guildIds:ids})
    this.refresh()
  },
  clearGuilds(){
    if(this.data.busy) return
    this._manual=null
    this.setData({guildIds:[]})
    this.refresh()
  },
  setTop(e){if(!this.data.busy){this._manual=null;this.setData({top:e.detail.value});this.refresh()}},
  selectPlayers(){
    if(this.data.busy) return
    const members=this._pool.map(m=>{
      const v=this._analysis?.values[m.id]
      return {...m,rate:merge.simulationRate(v,m.power,this.data.summary.merged,this._customLine)}
    })
    model.showPicker(this,'team',members,this._ids)
  },
  acceptSelection(kind,ids){this._manual=ids;this.refresh()},
  remove(e){if(!this.data.busy) this.acceptSelection('team',this._ids.filter(id=>id!==e.currentTarget.dataset.id))},
  clear(){if(!this.data.busy) this.acceptSelection('team',[])},
  changeRating(e){
    this.finishLine()
    this._forecast=e.currentTarget.dataset.value==='forecast'
    this.refresh()
  },
  editLine(){
    const {lineInput,line}=this.data
    this._beforeEdit=lineInput
    this.setData({editingLine:true,linePlaceholder:line.endsWith('万亿')?line.slice(0,-2):'请输入'})
  },
  finishLine(){
    if(!this.data.editingLine) return
    const {invalidLine,lineInput}=this.data
    const next=invalidLine?this._beforeEdit:lineInput.trim()?String(Number(lineInput)):''
    this.setData({editingLine:false,lineInput:next})
    if(next!==lineInput) this.refresh()
  },
  setLine(e){this.setData({lineInput:e.detail.value});this.refresh()},
  resetLine(){this.setData({lineInput:'',editingLine:false});this.refresh()},
  async analyze(){
    if(!this._ids.length || this.data.busy || this._analysis) return
    const [a,b]=this._pair.sides
    this.setData({busy:true,error:''})
    try {
      const data=await planner.simulation(a.id,b.id,{version:this._roster.version,ids:this._ids})
      if(this._dead) return
      this._paid={key:[...this._ids].sort().join(','),data}
      this.refresh()
    } catch(error){if(!this._dead) this.setData({error:planner.message(error)})}
    finally {if(!this._dead) this.setData({busy:false})}
  },
})
