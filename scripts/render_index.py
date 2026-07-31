# -*- coding: utf-8 -*-
from __future__ import annotations

import json
import pathlib
import time
from typing import Any, Dict, List

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs"
INDEX = ROOT / "index.html"
ATTR_KEYS = ["增伤", "减伤", "强疗", "弱疗", "强灵", "弱灵"]


def read_json(path: pathlib.Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def prepare_plane() -> Dict[str, Any]:
    path = OUT / "cross_top3_union_member_attrs_latest.json"
    if not path.exists():
        return {
            "available": False,
            "createdAt": "",
            "serverRange": "-",
            "serverCount": 0,
            "unionCount": 0,
            "myUnionRank": "",
            "topUnions": [],
            "memberCount": 0,
            "okCount": 0,
            "flatRows": [],
        }

    data = read_json(path, {})
    cross_servers = [int(x) for x in (data.get("crossServers") or [])]
    server_range = f"{min(cross_servers)} - {max(cross_servers)}" if cross_servers else "-"

    top_unions: List[Dict[str, Any]] = []
    for u0 in data.get("topUnions") or []:
        union_id = u0.get("unionId", "")
        member_rows = [r for r in (data.get("flatRows") or []) if str(r.get("unionId", "")) == str(union_id)]
        top_unions.append({
            "union_rank": u0.get("union_rank", ""),
            "union_name": u0.get("union_name", ""),
            "unionId": union_id,
            "serverId": u0.get("serverId", ""),
            "server_text": u0.get("server_text", ""),
            "union_fight_text": u0.get("union_fight_text", ""),
            "union_fight_raw": u0.get("union_fight_raw", ""),
            "amount": u0.get("amount", ""),
            "leaderName": u0.get("leaderName", ""),
            "okCount": sum(1 for r in member_rows if r.get("ok")),
        })

    rows: List[Dict[str, Any]] = []
    for r0 in data.get("flatRows") or []:
        row = {
            "union_rank": r0.get("union_rank", ""),
            "union_name": r0.get("union_name", ""),
            "unionId": r0.get("unionId", ""),
            "member_rank": r0.get("member_rank", ""),
            "name": r0.get("name", ""),
            "server_text": r0.get("server_text") or str(r0.get("serverId") or ""),
            "serverId": r0.get("serverId", ""),
            "fight_text": r0.get("fight_text", ""),
            "fight_raw": r0.get("fight_raw", ""),
            "fight_value": r0.get("fight_value", ""),
            "playerId": r0.get("playerId", ""),
            "ok": bool(r0.get("ok")),
            "ret": r0.get("ret", ""),
            "error": r0.get("error", ""),
        }
        for k in ATTR_KEYS:
            row[k] = r0.get(k, "")
        rows.append(row)

    return {
        "available": True,
        "createdAt": data.get("createdAt", ""),
        "serverRange": server_range,
        "serverCount": data.get("crossServerCount", len(cross_servers)),
        "unionCount": data.get("unionCount", 0),
        "myUnionRank": data.get("myUnionRank", ""),
        "topN": data.get("topN", len(top_unions)),
        "topUnions": top_unions,
        "memberCount": data.get("memberCount", len(rows)),
        "okCount": data.get("okCount", sum(1 for r in rows if r.get("ok"))),
        "flatRows": rows,
        "sourceJson": path.name,
        "sourceCsv": "cross_top3_union_member_attrs_latest.csv",
        "unionCsv": "cross_top3_unions_latest.csv",
    }


def build_page(payload: Dict[str, Any]) -> str:
    js = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    template = r'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>本位面妖盟排行查询</title>
<style>
:root{--bg:#0b1018;--panel:#151d2a;--panel2:#1c2636;--text:#f4efe2;--muted:#9aa8bd;--line:#2d3a4e;--gold:#d8b56d;--gold2:#f4d58d;--green:#78d9a3;--red:#f38b8b;--shadow:0 18px 60px rgba(0,0,0,.35);--radius:18px}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;color:var(--text);font-family:"Microsoft YaHei",Inter,system-ui,sans-serif;background:radial-gradient(circle at 20% -10%,rgba(216,181,109,.16),transparent 35%),linear-gradient(135deg,#090d14,#101722 48%,#15110b)}a{color:inherit;text-decoration:none}.num{font-family:Consolas,Menlo,monospace}.muted{color:var(--muted)}.ok{color:var(--green);font-weight:700}.err{color:var(--red)}.power{color:#ffdf91;font-weight:900}.rank{color:var(--gold2);font-weight:900}.name{color:#fff;font-weight:800}
.topbar{position:sticky;top:0;z-index:50;background:rgba(11,16,24,.9);border-bottom:1px solid var(--line);backdrop-filter:blur(14px)}.nav{max-width:1280px;margin:0 auto;padding:12px 22px;display:flex;align-items:center;gap:12px}.brand{font-weight:900;color:#e8d9b5}.nav-meta{margin-left:auto;color:var(--muted);font-size:13px}.wrap{max-width:1280px;margin:0 auto;padding:22px 22px 44px}
.searchbar{display:flex;gap:10px;align-items:center;margin:8px 0 18px}.searchbar input{flex:1;height:44px;border-radius:999px;border:1px solid var(--line);background:rgba(21,29,42,.9);color:var(--text);padding:0 18px;font-size:15px}.btn{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);background:rgba(21,29,42,.85);color:var(--text);border-radius:12px;padding:10px 13px;cursor:pointer;white-space:nowrap}.btn:hover{border-color:var(--gold);color:#fff}.btn.primary{background:linear-gradient(135deg,#d8b56d,#8f6a2e);color:#15100a;border:0;font-weight:800}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:10px 0 14px}h1{margin:0;font-size:26px;color:#e8d9b5;font-family:Georgia,"Noto Serif SC",serif}.sub{color:var(--muted);font-size:13px}.cards{display:grid;grid-template-columns:repeat(3,minmax(180px,1fr));gap:14px;margin-bottom:16px}.union-card{background:linear-gradient(180deg,rgba(28,38,54,.92),rgba(17,24,39,.9));border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:18px;cursor:pointer;transition:.16s transform,.16s border-color,.16s background}.union-card:hover{transform:translateY(-2px);border-color:var(--gold)}.union-card.active{border-color:var(--gold2);background:linear-gradient(180deg,rgba(63,51,27,.95),rgba(28,38,54,.92))}.union-card .label{font-size:13px;color:#b9c7dc}.union-card .title{font-size:24px;font-weight:900;color:#fff;margin:8px 0}.union-card .small{font-size:13px;color:#c7d3e4;line-height:1.75}.union-card .hint{display:inline-block;margin-top:10px;color:var(--gold2);font-size:12px}
.panel{background:linear-gradient(180deg,rgba(28,38,54,.9),rgba(17,24,39,.88));border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:16px}.toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}.toolbar input,.toolbar select{height:36px;border-radius:10px;border:1px solid var(--line);background:#0d1420;color:var(--text);padding:0 11px}.toolbar input{min-width:260px}.summary{margin-left:auto;color:var(--muted);font-size:13px}.table-wrap{overflow:auto;border:1px solid var(--line);border-radius:14px;background:rgba(10,15,23,.62)}table{width:100%;border-collapse:collapse;min-width:980px}th,td{padding:10px 12px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th{font-size:12px;color:#d8c79c;background:#0d1420;position:sticky;top:57px;z-index:5;cursor:pointer}td{font-size:13px}tr:hover td{background:rgba(216,181,109,.055)}.downloads{display:flex;gap:8px;flex-wrap:wrap}.empty{padding:28px;text-align:center;color:var(--muted)}@media(max-width:900px){.cards{grid-template-columns:1fr}.nav{padding:12px 14px}.wrap{padding:16px 14px 34px}.nav-meta{display:none}.searchbar{flex-direction:column}.searchbar input,.searchbar .btn{width:100%}.summary{width:100%;margin-left:0}.toolbar input{min-width:190px}th,td{padding:8px}}
</style>
</head>
<body>
<header class="topbar"><nav class="nav"><div class="brand">本位面妖盟排行查询</div><div class="nav-meta" id="navMeta"></div></nav></header>
<main class="wrap">
  <div class="section-head"><h1>常规妖盟总战力前三</h1><div class="downloads"><a class="btn" href="outputs/cross_top3_unions_latest.csv">下载排名 CSV</a><a class="btn" href="outputs/cross_top3_union_member_attrs_latest.csv">下载成员 CSV</a></div></div>
  <div class="searchbar"><input id="globalSearch" placeholder="查询成员 / 妖盟 / 区服 / playerId / 属性数值"/><button class="btn primary" id="searchBtn">查询</button><button class="btn" id="clearBtn">清空</button></div>
  <section class="cards" id="unionCards"></section>
  <section class="panel" id="membersPanel">
    <div class="toolbar">
      <select id="unionSelect"><option value="">全部三个妖盟</option></select>
      <select id="serverSelect"><option value="">全部区服</option></select>
      <button class="btn" id="showAllBtn">显示全部</button>
      <span class="summary" id="memberSummary"></span>
    </div>
    <div class="table-wrap"><table id="memberTable"><thead><tr>
      <th data-key="union_rank">妖盟排名</th><th data-key="union_name">妖盟</th><th data-key="member_rank">成员排名</th><th data-key="name">昵称</th><th data-key="serverId">区服</th><th data-key="fight_value">战力</th><th data-key="增伤">增伤</th><th data-key="减伤">减伤</th><th data-key="强疗">强疗</th><th data-key="弱疗">弱疗</th><th data-key="强灵">强灵</th><th data-key="弱灵">弱灵</th><th data-key="playerId">playerId</th><th data-key="ok">状态</th>
    </tr></thead><tbody></tbody></table></div>
  </section>
</main>
<script>
const DATA=__DATA_JSON__;
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const nval=v=>{const n=parseFloat(String(v??'').replace('%',''));return Number.isFinite(n)?n:-Infinity};
let selectedUnionId='';
let sortKey='union_rank';
let sortDir=1;
function cmp(a,b,k){if(['union_rank','member_rank','serverId','fight_value','playerId','增伤','减伤','强疗','弱疗','强灵','弱灵','ok'].includes(k))return nval(a[k])-nval(b[k]);return String(a[k]??'').localeCompare(String(b[k]??''),'zh-Hans-CN')}
function topUnions(){return (DATA.plane&&DATA.plane.topUnions)||[]}
function rows(){return (DATA.plane&&DATA.plane.flatRows)||[]}
function renderCards(){const cards=topUnions().map(u=>`<article class="union-card ${String(u.unionId)===String(selectedUnionId)?'active':''}" data-union="${esc(u.unionId)}"><div class="label">常规榜 #${esc(u.union_rank)}</div><div class="title">${esc(u.union_name)}</div><div class="small">区服：${esc(u.server_text||u.serverId)}<br>总战力：<b class="power">${esc(u.union_fight_text)}</b><br>成员：${esc(u.amount)} / 属性 ok：${esc(u.okCount)}<br>盟主：${esc(u.leaderName)}</div><span class="hint">点击查看全妖盟成员属性</span></article>`).join('');$('unionCards').innerHTML=cards;document.querySelectorAll('.union-card').forEach(el=>el.addEventListener('click',()=>selectUnion(el.dataset.union,true)))}
function initFilters(){topUnions().forEach(u=>{$('unionSelect').innerHTML+=`<option value="${esc(u.unionId)}">#${esc(u.union_rank)} ${esc(u.union_name)}</option>`});const servers=[...new Set(rows().map(r=>r.server_text||String(r.serverId||'')).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-Hans-CN'));servers.forEach(s=>{$('serverSelect').innerHTML+=`<option value="${esc(s)}">${esc(s)}</option>`})}
function selectUnion(id,scroll){selectedUnionId=String(id||'');$('unionSelect').value=selectedUnionId;renderCards();renderTable();if(scroll)document.getElementById('membersPanel').scrollIntoView({behavior:'smooth',block:'start'})}
function filteredRows(){const q=($('globalSearch').value||'').trim().toLowerCase(), uf=selectedUnionId, sf=$('serverSelect').value;return rows().filter(r=>(!uf||String(r.unionId)===uf)&&(!sf||String(r.server_text||r.serverId)===sf)&&(!q||[r.union_name,r.name,r.server_text,r.serverId,r.playerId,r.fight_text,r.fight_raw,r['增伤'],r['减伤'],r['强疗'],r['弱疗'],r['强灵'],r['弱灵']].some(x=>String(x??'').toLowerCase().includes(q))))}
function renderTable(){let view=filteredRows();view.sort((a,b)=>cmp(a,b,sortKey)*sortDir||cmp(a,b,'member_rank'));const selected=topUnions().find(u=>String(u.unionId)===String(selectedUnionId));$('memberSummary').textContent=`${selected?selected.union_name:'全部三个妖盟'}：${view.length} 人`;$('memberTable tbody').innerHTML=view.length?view.map(r=>`<tr><td class="rank">#${esc(r.union_rank)}</td><td class="name">${esc(r.union_name)}</td><td class="rank">#${esc(r.member_rank)}</td><td class="name">${esc(r.name)}</td><td>${esc(r.server_text||r.serverId)}</td><td class="power">${esc(r.fight_text)}</td><td>${esc(r['增伤'])}</td><td>${esc(r['减伤'])}</td><td>${esc(r['强疗'])}</td><td>${esc(r['弱疗'])}</td><td>${esc(r['强灵'])}</td><td>${esc(r['弱灵'])}</td><td class="num">${esc(r.playerId)}</td><td class="${r.ok?'ok':'err'}">${r.ok?'ok':esc(r.error||'fail')}</td></tr>`).join(''):`<tr><td colspan="14"><div class="empty">没有匹配成员</div></td></tr>`}
function wire(){ $('searchBtn').onclick=renderTable; $('globalSearch').addEventListener('input',renderTable); $('globalSearch').addEventListener('keydown',e=>{if(e.key==='Enter')renderTable()}); $('clearBtn').onclick=()=>{$('globalSearch').value='';$('serverSelect').value='';selectUnion('',false)}; $('showAllBtn').onclick=()=>selectUnion('',false); $('unionSelect').addEventListener('change',e=>selectUnion(e.target.value,false)); $('serverSelect').addEventListener('change',renderTable); document.querySelectorAll('th[data-key]').forEach(th=>th.addEventListener('click',()=>{const k=th.dataset.key;if(sortKey===k)sortDir*=-1;else{sortKey=k;sortDir=1}renderTable()})); }
function init(){const p=DATA.plane||{};$('navMeta').textContent=`区服 ${p.serverRange||'-'} · 妖盟 ${p.unionCount||0} · 成员 ${p.memberCount||0}/${p.okCount||0}`;renderCards();initFilters();wire();renderTable()}
init();
</script>
</body>
</html>
'''
    return template.replace("__DATA_JSON__", js)


def main() -> None:
    plane = prepare_plane()
    payload = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "plane": plane,
    }
    INDEX.write_text(build_page(payload), encoding="utf-8")
    print("rendered", INDEX)
    print("planeServers", plane.get("serverCount", 0))
    print("topUnions", len(plane.get("topUnions") or []))
    print("members", plane.get("memberCount", 0), "ok", plane.get("okCount", 0))


if __name__ == "__main__":
    main()
