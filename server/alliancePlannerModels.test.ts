import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { expect,it } from 'vitest'
import { readPlannerModelBundle } from './alliancePlannerModels.ts'

function bundle() {
  return { schemaVersion:1,version:'synthetic',status:'validated',enabled:true,eligibleForPlanner:true,source:'site-only',scopeKeys:['synthetic'],
    approval:{confirmed:true,at:'2026-10-02T00:00:00+08:00'},validation:{trainEnd:'2026-08-31',testStart:'2026-09-01',testEnd:'2026-09-30',reportSha256:'a'.repeat(64)},
    growth:{kind:'exact-day-power-bands-v1',bands:[{lower:'0',upper:'100000000000000000000',factors:{'28':'1.10','30':'1.10','31':'1.10'}}]},
    rating:{kind:'explicit-rank-prefixes-v1',prefixes:[1,2,3,4]},rules:{version:'synthetic-rule',baseQuotas:[1,1,1,1],cloudRetirement:true,settlement:'month-first'} }
}
it('reads an approved hash-bound bundle and rejects wrong scope, temporal leakage and long rule identifiers',async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),'planner-model-positive-'))
  try {
    const config=path.join(root,'models.json'), models=path.join(root,'models'); await mkdir(models)
    const put=async (b:unknown) => { const encoded=JSON.stringify(b),sha256=createHash('sha256').update(encoded).digest('hex')
      await writeFile(path.join(models,'approved.json'),encoded);await writeFile(config,JSON.stringify({schemaVersion:1,activeBundle:{file:'approved.json',sha256}}));return sha256 }
    const b=bundle(), sha256=await put(b)
    expect((await readPlannerModelBundle(config,models,'synthetic','2026-11-04'))?.sha256).toBe(sha256)
    expect(await readPlannerModelBundle(config,models,'foreign','2026-11-04')).toBeNull()
    await put({...b,approval:{confirmed:true,at:'2026-11-04T23:00:00-10:00'}})
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    await put({...b,rules:{...b.rules,version:'x'.repeat(81)}})
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    await put({...b,validation:{...b.validation,testStart:b.validation.trainEnd}})
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    await put({...b,scopeKeys:['*']})
    expect((await readPlannerModelBundle(config,models,'any-other-scope','2026-11-04'))?.sha256).toBeTruthy()
  } finally { await rm(root,{recursive:true,force:true}) }
})

it('does not activate missing, candidate, tampered or escaped model files',async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),'planner-models-'))
  try {
    const config=path.join(root,'models.json'), models=path.join(root,'models')
    await mkdir(models)
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    const encoded=JSON.stringify({status:'candidate',enabled:false})
    await writeFile(path.join(models,'candidate.json'),encoded)
    const manifest={schemaVersion:1,activeBundle:{file:'candidate.json',sha256:createHash('sha256').update(encoded).digest('hex')}}
    await writeFile(config,JSON.stringify(manifest))
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    await writeFile(config,JSON.stringify({...manifest,activeBundle:{...manifest.activeBundle,file:'../private.json'}}))
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
    await writeFile(config,JSON.stringify({...manifest,activeBundle:{...manifest.activeBundle,sha256:'0'.repeat(64)}}))
    expect(await readPlannerModelBundle(config,models,'synthetic','2026-11-04')).toBeNull()
  } finally { await rm(root,{recursive:true,force:true}) }
})
