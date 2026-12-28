const { byPower, tally, tagged, distribution } = require('./plannerModel')
const { formatPower } = require('./format')
const keys = ['damageBuff','damageReduction','strongHeal','weakHeal']
const titles = ['平均增伤','平均减伤','平均强疗','平均弱疗']
function mergeBoard(pair) {
  const seen=new Set()
  return pair.sides.flatMap((r,side)=>r.alliances.map(g=>({
    id:String(g.unionId),name:g.name,regionId:g.sourceRegionId || r.id,side,power:g.totalPower || '0',
    powerText:formatPower(g.totalPower),count:g.memberCount,
  }))).sort(byPower).filter(row=>{
    if(seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}
function players(board,roster,initial) {
  const guilds=new Map(board.map(g=>[g.id,g]))
  const seen=new Set()
  return roster.members.flatMap(m=>{
    const g=guilds.get(m.unionId)
    if(!g || seen.has(m.id)) return []
    seen.add(m.id)
    return [{...m,side:g.side,unionName:g.name,peer:g.side!==initial}]
  }).sort(byPower)
}
function teamFor(pool,scope,top,manual) {
  const selected = manual && new Set(manual)
  return selected ? pool.filter(m=>selected.has(m.id)) :
    pool.filter(m=>scope===2 || m.side===scope).slice(0,top)
}
function summarize(rows,analysis,forecast) {
  const total=tally(rows)
  const values=rows.map(m=>analysis?.values[m.id])
  const merged=!!(forecast && analysis?.forecast)
  const counts=[0,0,0,0,0]
  const members=rows.map((m,i)=>{
    const rate=merged?values[i]?.mergedRate:values[i]?.rate
    if(rate!=null) counts[4-rate]++
    return {...tagged(m,rate ?? null),side:m.side}
  })
  const metrics=keys.map((key,i)=>{
    const paid=analysis?.averages?.find(a=>a.key===key)
    const valid=values.map(v=>v?.[key]).filter(n=>n!=null)
    // Selection responses already contain percentages; raw member values are in tenths.
    const mean=paid ? paid.mean : valid.length?valid.reduce((a,b)=>a+b,0)/(valid.length*10):null
    return {title:titles[i],value:mean==null?'—':mean.toFixed(2)+'%',count:paid?paid.count:valid.length}
  })
  return {members,metrics,merged,grades:distribution(counts),unknown:rows.length-counts.reduce((a,b)=>a+b,0),
    total:formatPower(String(total)),average:rows.length?formatPower(String(total/BigInt(rows.length))):'—',
    a:rows.filter(m=>!m.side).length,b:rows.filter(m=>m.side).length}
}
module.exports={mergeBoard,players,teamFor,summarize}
