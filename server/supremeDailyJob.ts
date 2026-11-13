import path from 'node:path'
import { loadSupremeInferredCatalog } from './supremeInferredCatalog.ts'
import { createSupremeTierTracker } from './supremeTierState.ts'
import { createSupremeSegmentLinesRunner } from './supremeSegmentLinesService.ts'
import { createSupremeDailyStore } from './supremeDailyStore.ts'
import { runSupremeDailyCompute } from './supremeDailyCompute.ts'
async function main(){
 const project=process.cwd();const runtime=process.env.XDDQ_RUNTIME_ROOT || path.join(project,'runtime')
 const outputs=process.env.XDDQ_OUTPUTS_ROOT || path.join(runtime,'outputs')
 const store=createSupremeDailyStore({file:process.env.XDDQ_SUPREME_DAILY_DB || path.join(runtime,'data','supreme_daily.sqlite3')})
 const mountains=process.env.XDDQ_MOUNTAIN_CATALOG_FILE || path.join(project,'samples','mountains.json')
 const tracker=createSupremeTierTracker({file:path.join(runtime,'data','supreme_inferred_tier_state.json')})
 const result=await runSupremeDailyCompute({store,now:()=>new Date(),snapshot:async()=>{
  const catalog=await loadSupremeInferredCatalog({regions:process.env.XDDQ_REGIONS_FILE || path.join(project,'samples','regions.json'),mountains,
   reference:path.join(outputs,'reference_union_index','reference_union_index_latest.json'),state:process.env.XDDQ_REGION_MERGE_STATE_FILE || path.join(runtime,'data','region_merge_inference.json')})
  return tracker.update(catalog.regions,new Date())
 },calculate:createSupremeSegmentLinesRunner({pythonCommand:process.env.XDDQ_PYTHON || (process.platform==='win32'?'python':'python3'),scriptPath:path.join(process.env.XDDQ_SCRIPTS_ROOT || path.join(runtime,'scripts'),'supreme_segment_model.py'),
  dbPath:process.env.XDDQ_HISTORY_DB || path.join(runtime,'data','xddq_history.sqlite3'),mountainsPath:mountains,cacheDir:path.join(runtime,'cache','supreme_segment_model'),timeoutMs:25*60_000,queryTimeoutSeconds:20*60})})
 console.log(JSON.stringify(result))
 if(result.status==='busy')process.exitCode=75
}
void main().catch(error=>{console.error('[supreme-daily]',error instanceof Error?error.message:'daily computation failed');process.exitCode=1})
