const api = require('./api')
const root = '/api/mini/data/alliance-planner'
const timeout = 38000
const errors = {
  authentication_required:'请先登录', membership_required:'请绑定有效会员账号后使用合盟规划',
  guild_not_found:'没有找到该妖盟', guild_target_required:'请先选择妖盟', invalid_guild_target:'区服或妖盟编号无效',
  planner_busy:'合盟规划队列已满，请稍后重试', planner_timeout:'规划超时，请稍后重试',
  planner_user_busy:'当前账号还有一份规划在处理，请等它完成或先取消。',
  planner_snapshot_changed:'数据已更新，请重新预检', planner_invalid_input:'请检查人数、名额和容量',
  planner_job_not_found:'任务已过期或账号已变更', planner_unavailable:'规划服务暂不可用',
  planner_input_limit:'请求过大，请减少选中人数', planner_output_limit:'结果过大，请分批规划',
  planner_invalid_result:'方案未通过校验', rate_limited:'请求过于频繁，请稍后再试',
}
function message(error) {
  const body = error?.response?.data || error || {}
  return errors[body.error] || body.message || api.pointsError(error) || '请求未完成，请稍后重试'
}
function member(identity) {
  return !!(identity?.bound && !identity.reviewAccess && ['member','admin'].includes(identity.siteUser?.role))
}
function query(target, quota) {
  if (!target) return ''
  const params = ['regionId=' + encodeURIComponent(target.regionId), 'unionId=' + encodeURIComponent(target.unionId)]
  if (target.mergeDate) params.push('mergeDate=' + encodeURIComponent(target.mergeDate))
  else if (target.mergeMonth) params.push('mergeMonth=' + encodeURIComponent(target.mergeMonth))
  if (quota) params.push('quota=' + quota.join(','))
  return '?' + params.join('&')
}
function simulation(region,peer,selection) {
  const url = '/api/mini/data/cross/merge-simulation?regionId='+encodeURIComponent(region)+'&peerId='+encodeURIComponent(peer)
  return selection ? api.post(url,selection,{timeout,visit:api.newVisit()}) : api.get(url,{timeout})
}
module.exports = {
  member, message, query, simulation,
  search: q => api.get('/api/mini/data/search?scope=alliances&selection=1&q='+encodeURIComponent(q)),
  saved: target => api.get(root+'/saved'+query(target),{timeout}).then(data=>data.job),
  members: (target,quota) => api.getCancelable(root+'/members'+query(target,quota),{timeout}),
  start: (target,input) => api.post(root+'/jobs'+query(target),input,{timeout}),
  job: (target,id,cancel) => api.request(root+'/jobs/'+encodeURIComponent(id)+query(target),{method:cancel?'DELETE':'GET',timeout}),
}
