import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { decodeSupremeLines, unavailableSupremeLines } from './supremeLinesService.ts'
import type { SupremeScope } from './supremeLinesService.ts'
import { supremeTierKey, type SupremeTierSnapshot } from './supremeTierState.ts'
import { TtlCache } from './ttlCache.ts'

type Mountain = { sid:number; bid:number; eid:number }
const execFileAsync=promisify(execFile)
const dayOf=(now:Date)=>new Date(now.getTime()+8*3600_000).toISOString().slice(0,10)

export function buildSupremeModelCatalog(snapshot:SupremeTierSnapshot,mountains:Mountain[]) {
  const mountainAt=(server:number)=>{
    const matches=mountains.filter(m=>m.bid<=server&&server<=m.eid)
    return matches.length===1?matches[0].sid:null
  }
  return {regions:snapshot.regions.flatMap(scope=>{
    const firstMountain=mountainAt(scope.bid),lastMountain=mountainAt(scope.eid)
    const originMountain=mountainAt(Number(scope.sequenceKey.split(':').at(-1)))
    if(firstMountain===null||lastMountain===null||originMountain===null)return []
    return [{...scope,firstMountain,lastMountain,originMountain,
      expanded:snapshot.expandedKeys.has(supremeTierKey(scope))}]
  })}
}

export function createSupremeSegmentLinesRunner(options:{pythonCommand:string;scriptPath:string;dbPath:string;mountainsPath:string;cacheDir:string; timeoutMs?:number; queryTimeoutSeconds?:number}) {
  return async(snapshot:SupremeTierSnapshot,now:Date):Promise<unknown>=>{
    const mountains=JSON.parse(await fs.readFile(options.mountainsPath,'utf8')) as {mountains:Mountain[]}
    const input=buildSupremeModelCatalog(snapshot,mountains.mountains)
    await fs.mkdir(options.cacheDir,{recursive:true})
    const file=path.join(options.cacheDir,`input-${randomUUID()}.json`)
    await fs.writeFile(file,JSON.stringify(input),'utf8')
    try {
      const {stdout}=await execFileAsync(options.pythonCommand,['-B',options.scriptPath,'--db-path',options.dbPath,
        '--catalog-path',file,'--as-of',now.toISOString(),
        ...(options.queryTimeoutSeconds ? ['--query-timeout-seconds',String(options.queryTimeoutSeconds)] : [])],{timeout:options.timeoutMs ?? 150_000,maxBuffer:8*1024*1024,windowsHide:true,encoding:'utf8',
        env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'}})
      const result:unknown=JSON.parse(stdout)
      // Derived diagnostic cache, never overwrite ratings/history or a frozen prediction.
      const temporary=path.join(options.cacheDir,`result-${randomUUID()}.json`)
      await fs.writeFile(temporary,stdout,'utf8')
      await fs.rename(temporary,path.join(options.cacheDir,'latest.json'))
      return result
    } finally {await fs.rm(file,{force:true})}
  }
}

export function decodeSupremeSegmentLines(value:unknown,scope:SupremeScope,now:Date):GuildSupremeLinesData {
  const row=value as Record<string,unknown>
  const model=row?.model as Record<string,unknown>|undefined
  if(model?.method!=='shared_segments_v1')throw new Error('unexpected prediction model')
  const result=decodeSupremeLines(value,scope,now,true)
  result.model={method:'shared_segments_v1',
    segment:Array.isArray(model.segment)?model.segment.filter((v):v is number=>Number.isSafeInteger(v)):[],
    flags:Array.isArray(model.flags)?model.flags.filter((v):v is string=>typeof v==='string').slice(0,64):[],
    balancedError:typeof model.balancedError==='number'&&Number.isFinite(model.balancedError)?model.balancedError:null,
    localSampleCount:Number.isSafeInteger(model.localSampleCount)?Number(model.localSampleCount):0,
    anchorBackcastCount:Number.isSafeInteger(model.anchorBackcastCount)?Number(model.anchorBackcastCount):0}
  return result
}

export function createSupremeSegmentLinesService(options:{version:()=>unknown;calculate:(snapshot:SupremeTierSnapshot,now:Date)=>Promise<unknown>}) {
  const cache=new TtlCache<unknown>(5*60_000)
  return {async read(snapshot:SupremeTierSnapshot,scope:SupremeScope|null,now=new Date()):Promise<GuildSupremeLinesData> {
    if(!scope)return unavailableSupremeLines(now,null,'未取得可用的自推跨服范围。')
    const matches=snapshot.regions.filter(r=>r.id===scope.id&&r.bid===scope.bid&&r.eid===scope.eid&&r.mergeSize===scope.mergeSize)
    if(matches.length!==1)return unavailableSupremeLines(now,scope,'自推范围无法唯一确定。')
    const topology=JSON.stringify([snapshot.regions,[...snapshot.expandedKeys].sort()])
    const version=JSON.stringify([dayOf(now),options.version(),createHash('sha256').update(topology).digest('hex')])
    try {
      const batch=await cache.getOrLoad('all-segments',version,()=>options.calculate(snapshot,now)) as {byScope?:Record<string,unknown>}
      const value=batch?.byScope?.[String(scope.id)] as Record<string,unknown>|undefined
      if(!value)return unavailableSupremeLines(now,scope,'当前范围尚无可识别的模型参考。')
      return decodeSupremeSegmentLines(value,scope,now)
    } catch(error) {
      console.error('[supreme-segment-model]',error instanceof Error?error.message:'model read failed')
      return unavailableSupremeLines(now,scope,'模型计算暂未完成，请稍后重试。')
    }
  }}
}
