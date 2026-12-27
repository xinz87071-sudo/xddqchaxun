import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

type ObjectValue = Record<string, unknown>
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_model')
  return value as ObjectValue
}
function validBundle(raw: unknown,scopeKey: string,day: string): ObjectValue {
  const b=object(raw), approval=object(b.approval), v=object(b.validation), g=object(b.growth), r=object(b.rating), rules=object(b.rules)
  const approvalDay = typeof approval.at === 'string' && Number.isFinite(Date.parse(approval.at))
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(approval.at)) : ''
  const validDay=(x:unknown) => typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && new Date(x).toISOString().slice(0,10)===x
  if (b.schemaVersion!==1 || b.status!=='validated' || b.enabled!==true || b.eligibleForPlanner!==true || b.source!=='site-only'
      || typeof b.version!=='string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(b.version)
      || !Array.isArray(b.scopeKeys) || !b.scopeKeys.length
      || !b.scopeKeys.every(x => typeof x==='string' && x.length>0 && x.length<=80)
      || !(b.scopeKeys.includes('*') || b.scopeKeys.includes(scopeKey)) || approval.confirmed!==true
      || typeof approval.at!=='string' || !Number.isFinite(Date.parse(approval.at)) || !/(Z|[+-]\d{2}:\d{2})$/.test(approval.at)
      || ![v.trainEnd,v.testStart,v.testEnd].every(validDay)
      || !(String(v.trainEnd)<String(v.testStart) && String(v.testStart)<=String(v.testEnd) && String(v.testEnd)<day)
      || approvalDay<String(v.testEnd) || approvalDay>day
      || typeof v.reportSha256!=='string' || !/^[a-f0-9]{64}$/.test(v.reportSha256)
      || g.kind!=='exact-day-power-bands-v1' || !Array.isArray(g.bands) || !g.bands.length || g.bands.length>100
      || r.kind!=='explicit-rank-prefixes-v1' || !Array.isArray(r.prefixes) || r.prefixes.length!==4
      || !r.prefixes.every((x,i,a) => Number.isSafeInteger(x) && x>=0 && (!i || x>=a[i-1]))
      || !Array.isArray(rules.baseQuotas) || rules.baseQuotas.length!==4
      || !rules.baseQuotas.every(x => Number.isSafeInteger(x) && x>=0 && x<=200)
      || !(rules.baseQuotas.reduce((a,b)=>a+b,0)>0 && rules.baseQuotas.reduce((a,b)=>a+b,0)<=200)
      || rules.cloudRetirement!==true || rules.settlement!=='month-first' || (typeof rules.version!=='string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(rules.version))) throw Error('invalid_model')
  let previous=-1n
  for (const rawBand of g.bands) {
    const band=object(rawBand), factors=object(band.factors)
    if (typeof band.lower!=='string' || typeof band.upper!=='string'
        || !/^(0|[1-9][0-9]{0,79})$/.test(band.lower) || !/^(0|[1-9][0-9]{0,79})$/.test(band.upper)
        || BigInt(band.lower)<previous || BigInt(band.upper)<=BigInt(band.lower) || !Object.keys(factors).length) throw Error('invalid_model')
    previous=BigInt(band.upper)
    for (const [days,factor] of Object.entries(factors)) {
      if (!/^[1-9][0-9]?$/.test(days) || Number(days)>62 || typeof factor!=='string'
          || !/^[0-9]+(?:\.[0-9]{1,12})?$/.test(factor) || Number(factor)<1 || Number(factor)>100) throw Error('invalid_model')
    }
  }
  return b
}

/** Read only explicitly approved, hash-bound bundles. Absence is normal. */
export async function readPlannerModelBundle(configFile: string,modelRoot: string,scopeKey: string,day: string): Promise<{ bundle: ObjectValue; sha256: string } | null> {
  try {
    const configStat=await lstat(configFile)
    if (!configStat.isFile() || configStat.isSymbolicLink() || configStat.size>65536) return null
    const manifest=object(JSON.parse(await readFile(configFile,'utf8'))), entry=object(manifest.activeBundle)
    if (manifest.schemaVersion!==1 || typeof entry.file!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.json$/.test(entry.file)
        || typeof entry.sha256!=='string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) return null
    const root=await realpath(modelRoot), file=path.join(root,entry.file), before=await lstat(file)
    if (!before.isFile() || before.isSymbolicLink() || before.size>2097152 || path.dirname(await realpath(file))!==root) return null
    const bytes=await readFile(file), sha256=createHash('sha256').update(bytes).digest('hex'), after=await lstat(file)
    if (sha256!==entry.sha256 || before.size!==after.size || before.mtimeMs!==after.mtimeMs) return null
    return { bundle:validBundle(JSON.parse(bytes.toString('utf8')),scopeKey,day),sha256 }
  } catch { return null }
}
