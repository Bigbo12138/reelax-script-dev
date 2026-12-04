// ==UserScript==
// @name         Reelax 保底显示 + 运气加成分析
// @namespace    reelax-pity-display
// @version      2.1.0
// @description  在「自动钓鱼」面板标题后显示保底进度（奥秘/奇异 百分比 + 距硬保底剩余时间）+ 有效运气；商店 buff 按「启用的天气」自动购买（可勾选全部9种天气，默认仅奥秘涌流，全不勾=不买）。
// @match        https://reelax.cn/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  if (window.__reelaxPityDisplay__) return;
  window.__reelaxPityDisplay__ = true;

  const API_BASE = location.origin; // 目标网址页面内运行，origin 即游戏站点
  const REFRESH_MS = 60 * 1000;
  const RENDER_MS = 2000;
  const LUCK_BOOST_PCT = 0.25;
  const REMIND_UNDER_MS = 2 * 60 * 60 * 1000;
  const LUCK_BOOST_PRODUCT = 'relic-luck-ii';
  const LUCK_BOOST_PRICE = 150;

  // ---------- 商店遗物加成（自动购买改为「勾选才买」，全部默认不勾） ----------
  // 购买 = POST /api/shop/purchases  { productId }
  // 生效态：GET /api/fishing/state → activeBuffs[].{productId,buffType,endsAt,bonusBasisPoints}
  // 同一组（experience/strength/luck/fragment）同一时刻只能有一个生效，买了新的会顶掉旧的。
  const BUFF = {
    'relic-xp-i':          { name: '经验 +30%',   price: 75,  group: 'experience', currency: 'relics' },
    'relic-xp-ii':         { name: '经验 +75%',   price: 150, group: 'experience', currency: 'relics' },
    'relic-strength-i':    { name: '力量 +10%',   price: 75,  group: 'strength',   currency: 'relics' },
    'relic-strength-ii':   { name: '力量 +25%',   price: 150, group: 'strength',   currency: 'relics' },
    'relic-luck-i':        { name: '运气 +10%',   price: 75,  group: 'luck',       currency: 'relics' },
    'relic-luck-ii':       { name: '运气 +25%',   price: 150, group: 'luck',       currency: 'relics' },
    'fragment-personal-xp':{ name: '碎光顿悟 +25%经验', price: 20, group: 'fragment', currency: 'fragments' },
  };
  const BUFF_GROUPS = [
    ['experience', '经验加成（遗物）'],
    ['strength',   '力量加成（遗物）'],
    ['luck',       '运气加成（遗物）'],
    ['fragment',   '经验加成（奥秘碎片）'],
  ];
  // 购买同一组后的冷却，避免反复刷新同一 buff
  const BUFF_COOLDOWN_MS = 25 * 60 * 1000;
  const BUFF_POLL_MS = 1 * 60 * 1000;
  const BUFF_CFG_KEY = 'r1cm-buff-cfg-v1';
  // 全部 9 种天气（id → 中文名），供面板勾选「启用 buff 的天气」
  const WEATHER_LIST = [
    ['clear', '晴朗'],
    ['rain', '雨幕'],
    ['gale', '强风'],
    ['mist', '浓雾'],
    ['heatwave', '热浪'],
    ['tempest', '雷暴'],
    ['wither_tide', '枯潮'],
    ['gilded_current', '金风'],
    ['arcane_surge', '奥秘涌流'],
  ];
  const DEFAULT_WEATHERS = ['arcane_surge']; // 默认勾选「奥秘涌流」
  // 命中勾选天气时的剩余时间门槛（分钟，对所有天气一致）：
  //   遗物币 buff（relics）：当前天气剩余 < 20 分钟 → 不买
  //   奥秘碎片 buff（fragments）：当前天气剩余 < 90 分钟 → 不买
  const SURGE_RELIC_MIN = 20;
  const SURGE_FRAGMENT_MIN = 90;
  let buffChecked = new Set();   // 用户勾选要自动买的 productId（默认全空）
  let buffWeathers = new Set(DEFAULT_WEATHERS); // 启用购买 buff 的天气 id 白名单（默认仅奥秘涌流）
  let buffGroupActiveAt = {};    // group -> 上次买到的时间戳（冷却防抖）
  function loadBuffChecked() {
    try {
      const o = JSON.parse(localStorage.getItem(BUFF_CFG_KEY));
      if (o && Array.isArray(o.buy) && o.buy.length) buffChecked = new Set(o.buy.filter((k) => BUFF[k]));
      if (o && Array.isArray(o.weathers)) {
        buffWeathers = new Set(o.weathers.filter((w) => WEATHER_LIST.some((x) => x[0] === w)));
      } else if (o && o.surgeOnly === true) {
        // 旧配置迁移：仅在奥秘涌流 → 天气白名单 = 奥秘涌流
        buffWeathers = new Set(['arcane_surge']);
      }
    } catch (_e) {}
  }
  function saveBuffChecked() {
    try { localStorage.setItem(BUFF_CFG_KEY, JSON.stringify({ buy: [...buffChecked], weathers: [...buffWeathers] })); } catch (_e) {}
  }
  loadBuffChecked();

  // 当前天气 id + 剩余分钟（用于「按天气启用 buff」）。
  // 数据来源：
  //   1) 奥秘涌流：/api/fishing/state 的 arcaneSacrifice.surge（{isActive, endsAt}）。
  //   2) 普通天气：/api/biomes 里 isCurrent===true 的图的 weather（{id|weatherId, endsAt}）。
  //      注意：/api/fishing/state 不含地图天气，普通天气必须从 /api/biomes 取，否则永远读不到。
  // 返回 { weatherId, remainMin }；无法判定时 weatherId=null。
  function weatherFromBiomesData(d) {
    const list = d && (Array.isArray(d.biomes) ? d.biomes : null);
    if (!list) return null;
    const cur = list.find((x) => x && x.isCurrent === true) || null;
    if (!cur || !cur.weather) return null;
    const w = cur.weather;
    const wid = w.weatherId || w.id || null;
    if (!wid) return null;
    let remainMin = null;
    if (w.endsAt) { try { remainMin = (new Date(w.endsAt).getTime() - Date.now()) / 60000; } catch (_e) {} }
    return { weatherId: wid, remainMin };
  }
  function surgeFromState(d) {
    if (!d) return null;
    const surgeCandidates = [d.surge, d.arcaneSacrifice && d.arcaneSacrifice.surge];
    for (const s of surgeCandidates) {
      if (!s || !s.endsAt) continue;
      const wid = s.weatherId || s.id;
      if (wid === 'arcane_surge' || s.isActive === true || s.isActive === undefined) {
        try {
          const r = (new Date(s.endsAt).getTime() - Date.now()) / 60000;
          if (r > 0) return { weatherId: 'arcane_surge', remainMin: r };
        } catch (_e) {}
      }
    }
    return null;
  }
  function currentWeatherFromState(d) {
    if (!d) return { weatherId: null, remainMin: null };
    // 1) 奥秘涌流优先（叠加在普通天气之上，影响最大）
    const surge = surgeFromState(d);
    if (surge) return surge;
    // 2) 普通天气：biomes 当前图的 weather
    const bw = weatherFromBiomesData(d);
    if (bw) return bw;
    // 3) 兼容：若传入的已是 biome 结构（getSnapshot 等）
    const w = d.biome && d.biome.weather;
    if (w) {
      const wid = w.weatherId || w.id || null;
      let remainMin = null;
      if (w.endsAt) { try { remainMin = (new Date(w.endsAt).getTime() - Date.now()) / 60000; } catch (_e) {} }
      return { weatherId: wid, remainMin };
    }
    // 4) 顶层 weatherId（部分接口快照直接带）
    if (d.weatherId) {
      let remainMin = null;
      return { weatherId: d.weatherId, remainMin };
    }
    return { weatherId: null, remainMin: null };
  }
  function currentWeatherFromSnapshot() {
    try {
      const snap = window.arcaneReelax && window.arcaneReelax.getSnapshot && window.arcaneReelax.getSnapshot();
      return currentWeatherFromState(snap);
    } catch (_e) { return { weatherId: null, remainMin: null }; }
  }
  // 从游戏内存快照读当前图天气（零请求，最可靠）：snapshot.biomes[] 每项带 isCurrent/weather。
  function weatherFromSnapshotBiomes() {
    try {
      const snap = window.arcaneReelax && window.arcaneReelax.getSnapshot && window.arcaneReelax.getSnapshot();
      return snap ? weatherFromBiomesData(snap) : null;
    } catch (_e) { return null; }
  }
  // ---------- 签名（对齐新服前端 kL：无 proof 照发，不硬失败） ----------
  // 新服 /api/me 不再返回 x-arcane-request-proof；旧逻辑取不到 proof 就 throw 'no-proof'，
  // 导致签名请求永不发出、保底显示永远「加载中」。改为：proof 仅作缓存——从任意 /api 响应头
  // 捕获回填（captureProof）；无 proof 时不带签名头照常发送（服务器当前放行），与游戏前端
  // bundle 的 kL 函数、扩展 injector.js 行为一致。
  let proof = null;
  function b64url(buf){ return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
  function captureProof(res){ try { const p = res && res.headers ? res.headers.get('x-arcane-request-proof') : null; if (p && p !== proof) proof = p; } catch (_e) {} }
  async function signedHeaders(method, path, bodyStr){
    const headers = { Accept: 'application/json' };
    if (proof) {
      const ts = String(Date.now());
      const msg = ['v1', method, path, ts, bodyStr || ''].join('\n');
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(proof), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      headers['x-arcane-request-proof'] = proof;
      headers['x-arcane-request-timestamp'] = ts;
      headers['x-arcane-request-signature'] = b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
    }
    return headers;
  }
  async function signedGet(path){
    let res = await fetch(API_BASE + path, { headers: await signedHeaders('GET', path, '') });
    captureProof(res);
    if (res.status === 403 && proof) { proof = null; res = await fetch(API_BASE + path, { headers: await signedHeaders('GET', path, '') }); captureProof(res); }
    return res;
  }
  // 签名 POST（§2.5）：msg = v1\nPOST\npath\nts\nbody（body 为 JSON 字符串）；无 proof 照发
  async function signedPost(path, body){
    const bodyStr = (body === undefined || body === null) ? '' : JSON.stringify(body);
    const send = async () => {
      const headers = await signedHeaders('POST', path, bodyStr);
      headers['Idempotency-Key'] = (crypto.randomUUID ? crypto.randomUUID() : '' + Date.now() + Math.random());
      if (bodyStr) headers['Content-Type'] = 'application/json';
      return fetch(API_BASE + path, { method: 'POST', headers, body: bodyStr || undefined });
    };
    let res = await send();
    captureProof(res);
    if (res.status === 403 && proof) { proof = null; res = await send(); captureProof(res); }
    return res;
  }

  // ---------- 掉落概率模型（从 api/fish_economy.py rarity_probabilities 移植） ----------
  const RARITIES = ['common','uncommon','fine','rare','epic','legendary','mythic','exotic','arcane'];
  const BASE_WEIGHT = { common:550000000, uncommon:280000000, fine:120000000, rare:40000000, epic:9881800, legendary:100000, mythic:16000, exotic:2000, arcane:200 };
  const LUCK_SENS = { common:0.0, uncommon:0.02, fine:0.05, rare:0.1, epic:0.25, legendary:1.7, mythic:1.7, exotic:1.5, arcane:2.0 };
  const PT = { startsAt:15000, capsAt:50000, step:5000, bonusPerStep:{ mythic:0.05, exotic:0.1, arcane:0.25 } };
  const BAIT_CFG = {
    basic:{min:0,max:1,luck:0,mult:{}}, low:{min:0,max:4,luck:0,mult:{}},
    medium:{min:0,max:8,luck:250,mult:{}}, high:{min:0,max:8,luck:500,mult:{mythic:1.25,exotic:1.25,arcane:1.25}},
    supreme:{min:1,max:8,luck:1000,mult:{mythic:1.5,exotic:1.5,arcane:1.5}},
  };
  const WEATHER_CFG = {
    clear:{mult:{}}, rain:{mult:{common:0.97,uncommon:1.1,fine:1.03,rare:1.05,epic:1.1,legendary:1.05,mythic:1.05,exotic:1.03}},
    gale:{mult:{common:0.95,uncommon:1.05,fine:1.05,rare:1.1,epic:1.1,legendary:1.1,mythic:1.1,exotic:1.05}},
    mist:{mult:{common:0.93,fine:1.1,rare:1.1,epic:1.15,legendary:1.15,mythic:1.15,exotic:1.1,arcane:1.05}},
    heatwave:{mult:{common:0.9,uncommon:0.97,fine:1.15,rare:1.1,epic:1.2,legendary:1.2,mythic:1.2,exotic:1.15,arcane:1.1}},
    tempest:{mult:{common:0.9,uncommon:0.95,fine:1.1,rare:1.25,epic:1.25,legendary:1.25,mythic:1.25,exotic:1.25,arcane:1.25}},
    wither_tide:{mult:{common:1.5,uncommon:1.25,fine:0.75,rare:0.75,epic:0.75,legendary:0.75,mythic:0.75,exotic:0.75,arcane:0.75}},
    gilded_current:{mult:{common:1.25,uncommon:1.25}}, arcane_surge:{mult:{common:0.85,uncommon:0.92,fine:0.95,rare:1.15,epic:1.4,legendary:1.5,mythic:1.5,exotic:1.75,arcane:3.0}},
  };
  const BAIT_LUCK = { basic:0, low:0, medium:250, high:500, supreme:1000 };
  function normBait(id){ if(!id) return 'supreme'; id=String(id); if(id.indexOf('bait_')===0) return id.slice(5); return id; }
  function rarityProb(effLuck, baitId, weatherId){
    const b = BAIT_CFG[normBait(baitId)] || BAIT_CFG.supreme;
    const w = WEATHER_CFG[weatherId] || WEATHER_CFG.clear;
    const eff = Math.max(0, effLuck||0);
    const u = Math.max(0, (Math.min(PT.capsAt, Math.max(PT.startsAt, eff)) - PT.startsAt) / PT.step);
    const bonus = {}; for(const k in PT.bonusPerStep) bonus[k] = PT.bonusPerStep[k]*u;
    const weights = {}, allowedR = [];
    for(const r of RARITIES){
      const idx = RARITIES.indexOf(r);
      if(idx < b.min || idx > b.max) continue;
      const bm = (b.mult && b.mult[r]!=null) ? b.mult[r] : 1.0;
      const wm = (w.mult && w.mult[r]!=null) ? w.mult[r] : 1.0;
      const m = Math.max(0, bm + wm - 1);
      const sens = LUCK_SENS[r] + (bonus[r]||0);
      const wgt = BASE_WEIGHT[r] * (1 + eff/100.0*sens) * m;
      weights[r] = wgt; allowedR.push(r);
    }
    const total = allowedR.reduce((s,r)=>s+weights[r], 0);
    const out = {};
    for(const r of allowedR) out[r] = total>0 ? weights[r]/total : 0;
    return out;
  }
  function baitLuckOf(baitId){ return BAIT_LUCK[normBait(baitId)] != null ? BAIT_LUCK[normBait(baitId)] : 0; }

  // ---------- 保底 百分比/时间 ----------
  function computePity(data){
    const p = data && data.pity;
    if(!p || !p.arcane || !p.exotic) return null;
    const pctOf=(cur,cap)=> (cur!=null&&cap>0)?(cur/cap*100):null;
    const fmtRemain=(cur,cap)=>{ if(cur==null||cap==null||cap<=0) return ''; const remainCasts=cap-cur; if(remainCasts<=0) return '已到期'; const mm=Math.round(remainCasts*6/60); if(mm<60) return mm+'分'; return Math.floor(mm/60)+'时'+(mm%60?mm%60+'分':''); };
    const build=(key)=>{ const d=p[key]; const cur=d.currentDryCasts!=null?d.currentDryCasts:null; const max=d.maxDryCasts!=null?d.maxDryCasts:null;
      // hardPityCasts 为 null = 当前不追踪硬保底（例如所用道具不带保底），此时百分比/剩余时间显示「—」是正确行为。
      const hard=d.hardPityCasts!=null?d.hardPityCasts:null;
      const pct=pctOf(cur,hard); const remain=fmtRemain(cur,hard);
      let cls='ok'; if(cur!=null&&hard!=null&&cur>=hard) cls='bad'; else if(cur!=null&&max!=null&&cur>=max) cls='warn';
      return {pct,remain,cur,max,hard,cls}; };
    return { arcane:build('arcane'), exotic:build('exotic'), effectiveLuck:p.effectiveLuck!=null?p.effectiveLuck:null, baitId:p.baitId||null, weatherId:p.weatherId||null };
  }
  function fmtMs(ms){ if(ms==null||!isFinite(ms)) return '—'; if(ms<=0) return '已到'; const m=Math.round(ms/60000); if(m<60) return m+'分'; return Math.floor(m/60)+'时'+(m%60?m%60+'分':''); }

  // ---------- 运气加成分析：+25% 后的期望时间 + 距 2h 还差多少 ----------
  function luckBonusAnalysis(info){
    if(!info || info.effectiveLuck==null) return null;
    const baseLuck = info.effectiveLuck - baitLuckOf(info.baitId);
    const effNow = info.effectiveLuck;
    const effBoost = Math.round(baseLuck*(1+LUCK_BOOST_PCT) + baitLuckOf(info.baitId));
    const bait = info.baitId, weather = info.weatherId;
    const probsBoost = rarityProb(effBoost, bait, weather);
    const items = [];
    for(const key of ['arcane','exotic']){
      const pb = probsBoost[key]||0;
      if(pb<=0) continue;
      const boostMs = (1/pb)*6000;
      // 距 2h：若 +25% 后时间仍 >2h，显示还差多少；若已 <2h，显示已达标
      const gapMs = boostMs - REMIND_UNDER_MS;
      items.push({ key, label: key==='arcane'?'奥秘':'奇异', boostMs, gapMs, under2h: boostMs < REMIND_UNDER_MS });
    }
    if(!items.length) return null;
    return { effNow, effBoost, items };
  }

  // ---------- 天气(奥秘涌流)加成分析：现处当前天气 vs 假设切到奥秘涌流，保底期望时间 ----------
  // 奥秘涌流天气：exotic×1.75、arcane×3.0。用当前有效运气(非+25%)算期望剩余时间。
  function weatherBonusAnalysis(info){
    if(!info || info.effectiveLuck==null) return null;
    const eff = info.effectiveLuck;
    const bait = info.baitId;
    // 叠加前=无奥秘涌流加成（用晴朗天气），叠加后=切到奥秘涌流（×1.75/×3.0）
    const res = { items: [] };
    for(const key of ['arcane','exotic']){
      const pNo = rarityProb(eff, bait, 'clear')[key] || 0;
      const pSurge = rarityProb(eff, bait, 'arcane_surge')[key] || 0;
      if(pNo<=0 || pSurge<=0) continue;
      res.items.push({ key, label: key==='arcane'?'奥秘':'奇异', noMs:(1/pNo)*6000, surgeMs:(1/pSurge)*6000 });
    }
    if(!res.items.length) return null;
    return res;
  }

  // ---------- 渲染：在「自动钓鱼」标题后，保留保底+进度条(harvest样式)，+25%运做成悬浮tooltip ----------
  function fmtMsShort(ms){ if(ms==null||!isFinite(ms)) return '—'; if(ms<=0) return '已到'; const m=Math.round(ms/60000); if(m<60) return m+'分'; return (m/60).toFixed(1)+'时'; }
  // 保底 chip（参考 harvest-tags 圆角彩条 + 内嵌进度条）
  function pityChip(name, d, color){
    const chip=document.createElement('span');
    chip.style.cssText='display:inline-flex;align-items:center;gap:4px;background:'+color+'1f;border:1px solid '+color+'55;border-radius:10px;padding:2px 7px;font-size:12px;font-weight:600;color:'+color+';margin-left:6px;';
    if(!d || d.pct==null){ chip.textContent=name+' —'; return chip; }
    const txt=document.createElement('span');
    txt.textContent=name+' '+d.pct.toFixed(1)+'%'+(d.remain?' · '+d.remain:'');
    chip.appendChild(txt);
    if(d.pct!=null){
      const bar=document.createElement('span'); bar.style.cssText='display:inline-block;width:46px;height:5px;border-radius:3px;background:rgba(0,0,0,.14);overflow:hidden;';
      const fill=document.createElement('span'); fill.style.cssText='display:block;height:100%;background:'+color+';width:'+Math.min(100,d.pct)+'%;'; bar.appendChild(fill); chip.appendChild(bar);
    }
    return chip;
  }
  function luckTag(luck){
    const s=document.createElement('span');
    s.style.cssText='display:inline-flex;align-items:center;gap:3px;background:#1f6feb1f;border:1px solid #1f6feb55;border-radius:10px;padding:2px 7px;font-size:11px;font-weight:600;color:#58a6ff;margin-left:6px;';
    s.textContent='🎲 有效运气 '+luck; return s;
  }
  // +25% 运悬浮触发器 + tooltip
  function boostTrigger(info){
    const boost=luckBonusAnalysis(info);
    const wrap=document.createElement('span');
    wrap.style.cssText='position:relative;display:inline-flex;align-items:center;margin-left:6px;cursor:help;';
    const trig=document.createElement('span');
    trig.textContent='💡 +25%运';
    trig.style.cssText='display:inline-flex;align-items:center;gap:3px;background:rgba(210,153,34,.15);border:1px solid rgba(210,153,34,.5);border-radius:10px;padding:2px 7px;font-size:11px;font-weight:600;color:#e3b341;';
    wrap.appendChild(trig);
    // tooltip
    const tip=document.createElement('div');
    tip.style.cssText='position:absolute;top:100%;left:0;z-index:9999;display:none;min-width:210px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.7;color:#e6edf3;box-shadow:0 4px 14px rgba(0,0,0,.5);white-space:nowrap;';
    let tipHtml='<div style="font-weight:700;color:#e3b341;margin-bottom:4px">💡 商店 +25% 运（'+LUCK_BOOST_PRICE+'遗物）</div>';
    if(!boost || !boost.items.length){ tipHtml+='<span style="color:#8b949e">当前无目标可分析</span>'; }
    else{
      tipHtml+='<div style="margin-bottom:3px">🎲 有效运气 <b>'+boost.effBoost+'</b>（+25%后）</div>';
      for(const it of boost.items){
        const color=it.under2h ? '#f85149' : '#8b949e';
        tipHtml+='<div><b>'+it.label+'</b> <span style="color:'+color+'">仅 '+fmtMsShort(it.boostMs)+'</span>'+(it.under2h?' <span style="color:#f85149;font-weight:700">✅已<2h</span>':' <span style="color:#8b949e">距2h还差'+fmtMsShort(Math.abs(it.gapMs))+'</span>')+'</div>';
      }
    }
    // 天气(奥秘涌流)加成详情：当前天气 vs 假设切到奥秘涌流
    const wb=weatherBonusAnalysis(info);
    if(wb && wb.items && wb.items.length){
      tipHtml+='<div style="border-top:1px dashed #30363d;margin:6px 0;padding-top:6px;font-weight:700;color:#bc8cff">🌩️ 奥秘涌流加成</div>';
      for(const it of wb.items){
        tipHtml+='<div><b>'+it.label+'</b> <span style="color:#6e7681">叠加前 '+fmtMsShort(it.noMs)+'</span> <span style="color:#f0f6fc;font-weight:700">叠加后 '+fmtMsShort(it.surgeMs)+'</span></div>';
      }
    }
    tip.innerHTML=tipHtml;
    wrap.appendChild(tip);
    // hover 切换
    let shown=false;
    const show=()=>{ tip.style.display='block'; shown=true; };
    const hide=()=>{ tip.style.display='none'; shown=false; };
    wrap.addEventListener('mouseenter', show);
    wrap.addEventListener('mouseleave', hide);
    trig.addEventListener('click', ()=>{ shown?hide():show(); });
    return wrap;
  }
  // ---------- 商店遗物 buff（勾选才自动买；默认全不勾，不再自动花遗物） ----------
  function activeBuffGroup(b) {
    if (b && b.productId && BUFF[b.productId]) return BUFF[b.productId].group;
    if (!b) return null;
    const bonus = Number(b.bonusBasisPoints);
    if (b.buffType === 'experience' && bonus === 2500) return 'fragment';
    if (b.buffType === 'experience' && (bonus === 3000 || bonus === 7500)) return 'experience';
    if (b.buffType === 'strength' && (bonus === 1000 || bonus === 2500)) return 'strength';
    if (b.buffType === 'luck' && (bonus === 1000 || bonus === 2500)) return 'luck';
    return null;
  }
  async function fetchActiveBuffs() {
    try {
      // 注意：/api/fishing/state 可能被服务端 403 拒绝（签名失效等）。此时不能整体放弃，
      // 天气改用游戏内存快照（零请求）、已生效 buff 也尽量从快照兜底。
      let d = null;
      let stateOk = false;
      try {
        const res = await signedGet('/api/fishing/state');
        if (res.ok) { d = await res.json(); stateOk = true; }
        else console.warn('[Reelax 保底] fishing/state 非 200：', res.status, '- 改用快照兜底');
      } catch (e) {
        console.warn('[Reelax 保底] fishing/state 请求异常：', e, '- 改用快照兜底');
      }
      let active = Array.isArray(d && d.activeBuffs) ? d.activeBuffs : [];
      // 天气判定：涌流优先（state.surge / arcaneSacrifice.surge / 当前图 weather 为 arcane_surge），
      // 否则取普通天气（优先游戏内存快照 biomes，零请求；无则请求 /api/biomes 兜底）。
      let weatherId = null;
      let weatherRemainMin = null;
      const surge = surgeFromState(d);
      let bw = null;
      if (!surge) {
        bw = weatherFromSnapshotBiomes();
        if (!bw) {
          let biomesData = null;
          try {
            const br = await signedGet('/api/biomes');
            if (br.ok) biomesData = await br.json();
          } catch (_e) {}
          bw = biomesData ? weatherFromBiomesData(biomesData) : null;
        }
      }
      if (surge) {
        weatherId = surge.weatherId; weatherRemainMin = surge.remainMin;
      } else if (bw) {
        weatherId = bw.weatherId; weatherRemainMin = bw.remainMin;
      }
      // 快照兜底已生效 buff（state 拿不到时避免重复购买判断失效）
      if (!active.length) {
        try {
          const s = window.arcaneReelax && window.arcaneReelax.getSnapshot && window.arcaneReelax.getSnapshot();
          if (s && Array.isArray(s.activeBuffs)) active = s.activeBuffs;
          else if (s && s.fishing && Array.isArray(s.fishing.activeBuffs)) active = s.fishing.activeBuffs;
        } catch (_e) {}
      }
      console.log('[Reelax 保底][dbg] currentWeather=', weatherId, 'remainMin=', weatherRemainMin,
        '| stateOk=', stateOk,
        '| surge=', surge ? JSON.stringify(surge) : 'none',
        '| arcaneSacrifice=', d && d.arcaneSacrifice ? JSON.stringify(d.arcaneSacrifice) : 'none');
      return { ok: true, active, weatherId, weatherRemainMin };
    } catch (e) { return { ok: false, error: String(e) }; }
  }
  function playerBalance() {
    try {
      const p = (window.arcaneReelax && window.arcaneReelax.getSnapshot && window.arcaneReelax.getSnapshot() && window.arcaneReelax.getSnapshot().player) || null;
      return { relics: (p && p.relics) != null ? p.relics : null, fragments: (p && p.fragments) != null ? p.fragments : null };
    } catch (_e) { return { relics: null, fragments: null }; }
  }
  // 购买已勾选且该组未生效、余额足够的 buff；返回购买结果数组
  async function buyCheckedBuffs() {
    const state = await fetchActiveBuffs();
    const activeNow = (state.ok ? state.active : []).filter((b) => b && b.endsAt && new Date(b.endsAt).getTime() > Date.now());
    const activeGroups = new Set(activeNow.map(activeBuffGroup).filter(Boolean));
    const bal = playerBalance();
    const now = Date.now();
    const results = [];
    // 天气白名单：只有当前天气命中勾选天气时才购买。
    //   - 白名单为空 → 任何天气都不买（改后规则）。
    //   - 当前天气 ∉ 白名单 → 不买。
    //   - 命中后按「当前天气剩余分钟」套门槛：遗物币需 ≥ 20 分钟，碎片需 ≥ 90 分钟。
    let weatherId = state.ok ? state.weatherId : null;
    let weatherRemainMin = (state.ok ? state.weatherRemainMin : null);
    if (!weatherId || weatherRemainMin == null) {
      const snap = currentWeatherFromSnapshot();
      if (!weatherId) weatherId = snap.weatherId;
      if (weatherRemainMin == null) weatherRemainMin = snap.remainMin;
    }
    const weatherName = (WEATHER_LIST.find((x) => x[0] === weatherId) || [null, weatherId])[1];
    if (!buffWeathers.size) {
      results.push({ group: 'all', ok: 'weather', msg: '未勾选任何天气，本次不购买 buff' });
      return { active: activeNow, results };
    }
    if (!weatherId || !buffWeathers.has(weatherId)) {
      results.push({ group: 'all', ok: 'weather', msg: '当前天气' + (weatherName || '未知') + '不在启用列表，本次不购买' });
      return { active: activeNow, results };
    }
    const weatherOn = weatherRemainMin != null && weatherRemainMin > 0;
    console.log('[Reelax 保底] buff 天气', weatherId, weatherName, '剩余', weatherRemainMin, '启用列表', [...buffWeathers]);
    if (!weatherOn) {
      results.push({ group: 'all', ok: 'weather', msg: '当前天气剩余不足或无法判定，本次不购买' });
      return { active: activeNow, results };
    }
    for (const group of BUFF_GROUPS.map((g) => g[0])) {
      const products = Object.keys(BUFF).filter((k) => BUFF[k].group === group);
      const chosen = products.filter((k) => buffChecked.has(k));
      if (!chosen.length) continue;
      if (activeGroups.has(group)) { results.push({ group, ok: 'active', msg: '该组 buff 生效中，跳过' }); continue; }
      for (const k of chosen) {
        const cfg = BUFF[k];
        if (buffGroupActiveAt[group] && now - buffGroupActiveAt[group] < BUFF_COOLDOWN_MS) { results.push({ k, ok: 'cooldown', msg: cfg.name + ' 冷却中' }); continue; }
        // 当前天气剩余时间门槛（此刻 weatherOn 已保证 >0）
        if (weatherOn) {
          if (cfg.currency === 'relics' && weatherRemainMin < SURGE_RELIC_MIN) { results.push({ k, ok: 'surge', msg: cfg.name + ' ' + (weatherName || '天气') + '仅剩' + Math.floor(weatherRemainMin) + '分(<' + SURGE_RELIC_MIN + '分)，遗物buff不买' }); continue; }
          if (cfg.currency === 'fragments' && weatherRemainMin < SURGE_FRAGMENT_MIN) { results.push({ k, ok: 'surge', msg: cfg.name + ' ' + (weatherName || '天气') + '仅剩' + Math.floor(weatherRemainMin) + '分(<' + SURGE_FRAGMENT_MIN + '分)，碎片buff不买' }); continue; }
        }
        const balance = cfg.currency === 'fragments' ? bal.fragments : bal.relics;
        if (balance != null && balance < cfg.price) { results.push({ k, ok: 'balance', msg: cfg.name + ' 余额不足' }); continue; }
        try {
          const res = await signedPost('/api/shop/purchases', { productId: k });
          if (res.ok) {
            buffGroupActiveAt[group] = Date.now();
            results.push({ k, ok: 'bought', msg: cfg.name + ' 已购买' });
          } else {
            let why = String(res.status);
            try { const j = await res.json(); why = (j && (j.error || j.message)) || String(res.status); } catch (_e1) {}
            results.push({ k, ok: 'failed', msg: cfg.name + ' 购买失败(' + (typeof why === 'string' ? why : JSON.stringify(why)) + ')' });
          }
        } catch (e) { results.push({ k, ok: 'failed', msg: cfg.name + ' 购买异常(' + e + ')' }); }
        break; // 同组只买一个
      }
    }
    return { active: activeNow, results };
  }
  // ---- 面板 UI ----
  let buffPanelEl = null;
  function closeBuffPanel() { if (buffPanelEl && buffPanelEl.parentNode) buffPanelEl.parentNode.removeChild(buffPanelEl); buffPanelEl = null; }
  function fmtBuffStatus(active, bal) {
    if (!active.length) return '暂无生效 buff';
    const g = new Map();
    for (const b of active) { const grp = activeBuffGroup(b); if (!grp) continue; const until = new Date(b.endsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }); g.set(grp, until); }
    if (!g.size) return '暂无生效 buff';
    const label = { experience: '经验', strength: '力量', luck: '运气', fragment: '碎片' };
    const sel = buffChecked;
    const parts = [];
    for (const [grp, until] of g) {
      const on = [...sel].filter((k) => BUFF[k].group === grp).map((k) => BUFF[k].name).join('/');
      parts.push(label[grp] ? label[grp] + ' → ' + until + (on ? '(' + on + ')' : '') : grp + ' ' + until);
    }
    let balTxt = '';
    if (bal.relics != null) balTxt += ' 遗物' + bal.relics.toLocaleString();
    if (bal.fragments != null) balTxt += ' 碎片' + bal.fragments.toLocaleString();
    return parts.join('；') + (balTxt || '');
  }
  function openBuffPanel() {
    closeBuffPanel();
    const p = document.createElement('div');
    p.id = 'r1cm-buff-panel';
    const groupsHtml = BUFF_GROUPS.map((g) => {
      const [grp, label] = g;
      const opts = Object.keys(BUFF).filter((k) => BUFF[k].group === grp);
      return '<div style="margin:6px 0 2px;font-size:12px;color:#8b949e;">' + label + '</div>' + opts.map((k) => {
        const c = BUFF[k];
        return '<label style="display:flex;align-items:center;gap:6px;margin:3px 0;font-size:13px;line-height:18px;height:18px;cursor:pointer;">' +
          '<input type="checkbox" data-buff="' + k + '"' + (buffChecked.has(k) ? ' checked' : '') + ' style="width:14px;height:14px;margin:0;cursor:pointer;"/>' +
          '<span style="height:18px;line-height:18px;display:inline-flex;align-items:center;">' + c.name + '（' + c.price + (c.currency === 'relics' ? ' 遗物' : ' 碎片') + '）</span></label>';
      }).join('');
    }).join('');
    const weatherHtml = '<div style="margin:3px 0 2px;font-size:12px;color:#ffb25a;font-weight:600;">启用天气（勾选的天气才买 buff，全不勾=不买）</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:4px 10px;margin-bottom:6px;">'
      + WEATHER_LIST.map(([wid, wname]) =>
          '<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;line-height:16px;height:16px;cursor:pointer;">'
          + '<input type="checkbox" data-weather="' + wid + '"' + (buffWeathers.has(wid) ? ' checked' : '') + ' style="width:14px;height:14px;margin:0;cursor:pointer;"/>'
          + '<span style="height:16px;line-height:16px;display:inline-flex;align-items:center;">' + wname + '</span></label>').join('')
      + '</div>'
      + '<div style="font-size:11px;color:#6e7681;margin-bottom:6px;">命中后：遗物 buff 需天气剩≥20分，碎片 buff 需剩≥90分</div>';
    p.innerHTML = ''
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">'
      + '<b style="font-size:13px;">🏪 遗物商店 buff（勾选才买）</b>'
      + '<span id="r1cm-buff-close" style="cursor:pointer;color:#8b949e;font-size:12px;">✕</span></div>'
      + '<div id="r1cm-buff-status" style="font-size:12px;color:#58a6ff;margin-bottom:6px;word-break:break-all;"></div>'
      + weatherHtml
      + groupsHtml
      + '<button id="r1cm-buff-buy" style="margin-top:8px;width:100%;padding:7px;border:none;border-radius:6px;background:#ff8c1a;color:#fff;font-size:13px;cursor:pointer;">立即购买已勾选</button>'
      + '<div id="r1cm-buff-result" style="margin-top:6px;font-size:12px;color:#8b949e;max-height:90px;overflow:auto;"></div>';
    Object.assign(p.style, {
      position: 'fixed', right: '16px', top: '110px', zIndex: '99998', width: '260px', background: '#161b22',
      border: '1px solid #30363d', borderRadius: '10px', padding: '10px 12px', boxShadow: '0 6px 20px rgba(0,0,0,.5)', color: '#e6edf3',
    });
    document.body.appendChild(p);
    buffPanelEl = p;
    const refreshStatus = () => { const s = document.getElementById('r1cm-buff-status'); if (s) s.textContent = '状态：' + fmtBuffStatus(lastActiveBuffs, lastBal); };
    const closeBtn = document.getElementById('r1cm-buff-close');
    if (closeBtn) closeBtn.addEventListener('click', closeBuffPanel);
    // 勾选即自动保存（本地持久化），不用单独点保存
    p.querySelectorAll('input[data-weather]').forEach((cb) => cb.addEventListener('change', () => {
      const next = new Set();
      p.querySelectorAll('input[data-weather]:checked').forEach((c) => next.add(c.getAttribute('data-weather')));
      buffWeathers = next; saveBuffChecked(); refreshStatus();
    }));
    p.querySelectorAll('input[data-buff]').forEach((cb) => cb.addEventListener('change', () => {
      const next = new Set();
      p.querySelectorAll('input[data-buff]:checked').forEach((c) => next.add(c.getAttribute('data-buff')));
      buffChecked = next; saveBuffChecked(); refreshStatus();
    }));
    const buyBtn = document.getElementById('r1cm-buff-buy');
    if (buyBtn) buyBtn.addEventListener('click', async () => {
      const r = document.getElementById('r1cm-buff-result'); if (r) r.textContent = '购买中…';
      const out = await buyCheckedBuffs();
      if (r) r.textContent = out.results.length
        ? out.results.map((x) => (x.ok === 'bought' ? '✅ ' : (x.ok === 'active' ? '⏸ ' : '⚠️ ')) + x.msg).join('；')
        : '（未勾选任何 buff）';
      refreshStatus();
    });
  }
  let lastActiveBuffs = [];
  let lastBal = { relics: null, fragments: null };
  function renderBuffTrigger(heading) {
    lastBal = playerBalance();
    let trig = heading.querySelector('.r1cm-buff-trigger');
    if (!trig) {
      trig = document.createElement('span');
      trig.className = 'r1cm-buff-trigger';
      trig.style.cssText = 'display:inline-flex;align-items:center;gap:3px;background:rgba(255,140,26,.15);border:1px solid rgba(255,140,26,.5);border-radius:10px;padding:2px 7px;font-size:11px;font-weight:600;color:#ffb25a;margin-left:6px;cursor:pointer;user-select:none;';
      trig.textContent = '🏪 Buff';
      trig.addEventListener('click', () => { if (buffPanelEl) closeBuffPanel(); else { openBuffPanel(); renderBuffStatus(); } });
      heading.appendChild(trig);
    }
  }
  async function renderBuffStatus() {
    const st = await fetchActiveBuffs();
    if (st.ok) lastActiveBuffs = st.active;
    lastBal = playerBalance();
    if (buffPanelEl) {
      const s = document.getElementById('r1cm-buff-status');
      if (s) s.textContent = '状态：' + fmtBuffStatus(lastActiveBuffs, lastBal);
    }
  }
  // 定时自动购买：只买「已勾选」的 buff（未勾选一律不买）；并刷新面板状态
  async function buffTick() {
    if (buffChecked.size) {
      const out = await buyCheckedBuffs();
      for (const x of out.results) console.log('[Reelax 保底] Buff', x.k, x.ok, x.msg);
    } else {
      console.log('[Reelax 保底] buffTick 跳过：未勾选任何 buff，buffChecked=', [...buffChecked], 'weathers=', [...buffWeathers]);
    }
    if (buffPanelEl) await renderBuffStatus();
  }
  function startBuff() {
    loadBuffChecked();
    setInterval(() => { try { buffTick(); } catch (_e) {} }, BUFF_POLL_MS);
  }
  startBuff();

  function renderPity(info){
    const h2=document.getElementById('batch-title');
    if(!h2 || !/自动钓鱼/.test(h2.textContent||'')) return;
    const heading=h2.closest('.panel-heading');
    if(!heading) return;
    renderBuffTrigger(heading);
    let el=heading.querySelector('.reelax-pity-mark');
    if(!el){ el=document.createElement('span'); el.className='reelax-pity-mark'; el.style.cssText='display:inline-flex;align-items:center;flex-wrap:wrap;margin-left:10px;'; heading.appendChild(el); }
    el.textContent='';
    if(!info){ const s=document.createElement('span'); s.textContent='加载中…'; s.style.color='#888'; el.appendChild(s); return; }
    // +25% 运触发器放最前
    el.appendChild(boostTrigger(info));
    const colorOf=(cls)=> cls==='bad'?'#f85149':cls==='warn'?'#e3b341':'#3fb950';
    if(info.effectiveLuck!=null) el.appendChild(luckTag(info.effectiveLuck));
    el.appendChild(pityChip('奥秘', info.arcane, colorOf(info.arcane.cls)));
    el.appendChild(pityChip('奇异', info.exotic, colorOf(info.exotic.cls)));
    const fmtDetail=(n,d)=>n+' '+ (d.pct!=null?d.pct.toFixed(1)+'%':'—')+'（'+d.cur+'/'+d.max+'/'+d.hard+'）'+(d.remain?' · '+d.remain:'');
    console.log('[Reelax 保底] '+fmtDetail('奥秘',info.arcane)+' | '+fmtDetail('奇异',info.exotic)+(info.effectiveLuck!=null?' | 有效运气 '+info.effectiveLuck:''));
  }
  let latest=null;
  async function tick(){
    try{ const res=await signedGet('/api/statistics'); if(res.ok) latest=computePity(await res.json()); else latest=null; }catch(e){ latest=null; }
    renderPity(latest);
  }
  setInterval(tick, REFRESH_MS);
  setInterval(()=>renderPity(latest), RENDER_MS);
  tick();
})();
