// domclick.js —— 扩展后台「DOM 兜底点击」机制
//
// 背景：部分写操作通过扩展后台 ReelaxApi 直连时，若服务端返回
//   INTERNAL_ERROR（"服务器暂时无法完成请求，请稍后重试"），直连重试往往同样失败，
//   但页面前端自己点击按钮发起的请求（带完整签名/Referer/前端上下文）有时能成功。
//   因此：当扩展后台的写操作返回 INTERNAL_ERROR 时，尝试在游戏页面 DOM 里匹配对应按钮并点击，
//   用「页面前端真实点击」兜底完成该操作。
//
// 架构：
//   · 本文件是扩展后台脚本（manifest background.scripts 的一员），**不是页面注入脚本**。
//   · 它不直接访问页面 DOM（background 无 DOM），而是用 chrome.scripting.executeScript 把一个
//     静态点击函数注入到游戏页面主世界执行（MV3 已无 tabs.executeScript；隔离世界禁 eval，
//     故注入自包含函数、规则以结构化参数传入，仅字符串 match/beforeClick 兼容时才在页面 eval）。
//   · api.js 在所有写操作（POST/PUT/DELETE）返回 INTERNAL_ERROR 时调用 DomFallback.onApiError()。
//
// 用法（供 api.js 调用）：
//   DomFallback.onApiError({ path, method, body, status, bodyText, at });
//
// 扩展后台脚本加载顺序（manifest.json）：
//   background.js → domclick.js → api.js → bridge.js → monitor.js
//   （domclick.js 必须在 api.js 之前加载，api.js 才能调用到 DomFallback）

(function () {
  'use strict';

  // 该机制总开关；false 则所有 onApiError 直接返回，不尝试 DOM 点击。
  const ENABLED = true;

  // 两次同接口 DOM 兜底之间的最小间隔（毫秒），避免错误持续时反复点击刷屏。
  const THROTTLE_MS = 60 * 1000; // 1 分钟

  // 一次 DOM 点击后，相同 (path+method) 的兜底冷却（毫秒）。点击后给前端留出处理时间。
  const CLICK_COOLDOWN_MS = 3 * 60 * 1000; // 3 分钟

  // ---------------------------------------------------------------------------
  // 接口 → 按钮 映射表（可按需扩充）
  // 键：METHOD 路径（如 'POST /api/fishing/refill'）
  // 值：{ selector, match?, beforeClick?, maxClicks? }
  //   selector      : 在页面匹配要点击的按钮/元素（document.querySelector 选择器）
  //   match         : 可选，额外校验函数（字符串形式，注入页面后 eval）。入参 el=匹配到的元素，
  //                   返回 true 才点击。用于确认按钮状态（如"补满至"、未禁用、标题匹配）。
  //   beforeClick   : 可选，字符串形式的 js 片段，在点击前于页面主世界执行（如先滚动到按钮、
  //                   打开对应弹窗）。不返回或返回任意值。
  //   extraConfirm  : 可选，点击后是否可能有二次确认弹窗。true 时点击后会尝试匹配
  //                   页面上的「确认」类按钮再点一次（自动确认弹窗）。
  //   maxClicks     : 可选，单次兜底最多点击次数（默认 1）。
  // ---------------------------------------------------------------------------
  const RULES = {
    // 补满次数 / 补杆（钓鱼顶部栏按钮）
    // 该按钮点击即触发前端 refill（聚合.js 也是这么做的，无需二次确认）。
    // aria-label / title 形如 "444 / 456 杆，补满至 456 杆"。
    // matchStruct：结构化匹配描述（不依赖 eval）：attrs 的属性值拼接后须匹配 pattern 正则；
    //   notDisabled=true 时元素 disabled 则不点。
    'POST /api/fishing/refill': {
      selector: 'button.topbar-fishing-status',
      matchStruct: { attrs: ['title', 'aria-label'], pattern: '补满至|补满次数', notDisabled: true },
    },
  };

  // 最近一次各接口的兜底时间（节流/冷却）
  const lastAttemptAt = {};  // key → 上次尝试时间戳
  const lastClickAt = {};    // key → 上次实际点击时间戳

  // 公开状态（供 popup / monitor 读取）
  const status = {
    enabled: ENABLED,
    lastError: null,
    lastEvent: null, // { path, method, ruleKey, action:'matched'|'clicked'|'throttled'|'no-rule'|'no-tab'|'click-failed', at }
    clickCount: 0,
  };

  // ---- 注入页面执行的静态点击函数（自包含，不得引用外部变量） ----
  // 通过 chrome.scripting.executeScript({ func, args }) 序列化到页面主世界执行。
  // 规则全部经 args 传入：
  //   selector / text / all / extraConfirm / maxClicks : 与旧 buildClickCode 语义一致
  //   matchStruct : { attrs:[属性名...], pattern:'正则源', notDisabled:bool } —— 结构化匹配，不依赖 eval
  //   match       : 旧版字符串函数（兼容保留；在页面主世界 new Function 求值，页面 CSP 禁止时返回
  //                 reason='match-eval-blocked'）
  //   beforeClick : 旧版字符串片段（兼容保留；单元素模式在 match 校验前执行，同旧顺序）
  // 返回 out = { found, clicked, matched, reason, clicks, total?, confirmed?, clickError?, beforeError? }
  function __reelaxDomClickExec(rule) {
    const out = { found: false, clicked: false, matched: false, reason: '', clicks: 0 };
    try {
      const selector = String((rule && rule.selector) || '');
      if (!selector) { out.reason = 'no-selector'; return out; }
      const maxClicks = (rule.maxClicks >>> 0) || 1;
      const all = rule.all === true;
      const text = (rule.text != null) ? String(rule.text).trim().toLowerCase() : null;

      // 构造 matchFn：优先结构化 matchStruct，其次兼容字符串函数
      let matchFn = null;
      if (rule.matchStruct && rule.matchStruct.pattern != null) {
        const re = new RegExp(rule.matchStruct.pattern);
        const attrs = Array.isArray(rule.matchStruct.attrs) ? rule.matchStruct.attrs : [];
        const notDisabled = rule.matchStruct.notDisabled !== false;
        matchFn = function (el) {
          if (notDisabled && el.disabled) return false;
          let s = '';
          for (let i = 0; i < attrs.length; i++) {
            try { s += ' ' + (el.getAttribute(attrs[i]) || ''); } catch (e) { /* ignore */ }
          }
          return re.test(s);
        };
      } else if (typeof rule.match === 'string' && rule.match) {
        try { matchFn = (new Function('return (' + rule.match + ')'))(); }
        catch (e) { out.reason = 'match-eval-blocked'; return out; }
      }
      const beforeClick = (typeof rule.beforeClick === 'string' && rule.beforeClick) ? rule.beforeClick : null;

      const tryClick = function (el) {
        let clicks = 0;
        for (let i = 0; i < maxClicks; i++) {
          try { el.click(); clicks++; } catch (e) { out.clickError = String(e); break; }
        }
        return clicks;
      };
      const scrollIntoCenter = function (el) {
        try { if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
      };
      const runBeforeClick = function (el) {
        if (!beforeClick) return;
        try { (new Function('el', beforeClick))(el); } catch (e) { out.beforeError = String(e); }
      };
      const maybeConfirm = function () {
        return new Promise(function (resolve) {
          setTimeout(function () {
            const cf = document.querySelector('button.primary-button') || document.querySelector('button[class*=confirm]');
            if (cf && !cf.disabled) { try { cf.click(); out.confirmed = true; } catch (e) { /* ignore */ } }
            resolve();
          }, 300);
        });
      };

      const run = async function () {
        if (all) {
          // 多元素模式：匹配所有元素，逐个筛选后点击（旧语义：无 beforeClick / extraConfirm）
          const els = Array.prototype.slice.call(document.querySelectorAll(selector));
          if (!els.length) { out.reason = 'no-element'; return out; }
          out.found = true; out.total = els.length;
          let anyMatch = false, anyDisabled = false, clickedCount = 0;
          for (let idx = 0; idx < els.length; idx++) {
            const el = els[idx];
            if (text && ((el.textContent || '').trim().toLowerCase().indexOf(text) === -1)) continue;
            if (matchFn) { let m = false; try { m = !!matchFn(el); } catch (e) { m = false; } if (!m) continue; }
            anyMatch = true;
            if (el.disabled) { anyDisabled = true; continue; }
            scrollIntoCenter(el);
            clickedCount += tryClick(el);
          }
          out.matched = anyMatch;
          out.clicked = clickedCount > 0; out.clicks = clickedCount;
          if (!anyMatch) { out.reason = 'not-match'; return out; }
          if (clickedCount === 0) { out.reason = anyDisabled ? 'disabled' : 'no-click'; return out; }
        } else {
          // 单元素模式（旧语义顺序：found → text → beforeClick → match → disabled → scroll → click → confirm）
          const el = document.querySelector(selector);
          if (!el) { out.reason = 'no-element'; return out; }
          out.found = true;
          if (text && ((el.textContent || '').trim().toLowerCase().indexOf(text) === -1)) { out.reason = 'not-match'; return out; }
          runBeforeClick(el);
          if (matchFn) {
            let m = false; try { m = !!matchFn(el); } catch (e) { m = false; }
            out.matched = !!m;
            if (!m) { out.reason = 'not-match'; return out; }
          } else {
            out.matched = true;
          }
          if (el.disabled) { out.reason = 'disabled'; return out; }
          scrollIntoCenter(el);
          out.clicks = tryClick(el);
          out.clicked = out.clicks > 0;
          if (rule.extraConfirm === true) await maybeConfirm();
        }
        return out;
      };
      return run();
    } catch (e) { out.reason = 'error:' + String(e); return out; }
  }

  // ---- 内部：在游戏页面执行点击 ----
  // MV3：browser.tabs.executeScript 已不存在（旧版 polyfill 桥用 new Function 执行字符串代码，
  // 在隔离世界受扩展 CSP 限制不可靠）。改为 chrome.scripting.executeScript 注入静态函数，
  // 规则以可序列化参数传入；依次尝试每个匹配 tab，取第一个非 no-element 的结果。
  async function clickInPage(rule, ruleKey) {
    try {
      const tabs = await browser.tabs.query({ url: targetUrlPattern() });
      if (!tabs || !tabs.length) {
        return { ok: false, reason: 'no-tab' };
      }
      const payload = {
        selector: rule.selector,
        matchStruct: rule.matchStruct || null,
        match: (typeof rule.match === 'string') ? rule.match : null,
        beforeClick: (typeof rule.beforeClick === 'string') ? rule.beforeClick : null,
        extraConfirm: rule.extraConfirm === true,
        maxClicks: rule.maxClicks || 1,
        all: rule.all === true,
        text: rule.text || null,
      };
      for (const t of tabs) {
        try {
          const res = await chrome.scripting.executeScript({
            target: { tabId: t.id },
            world: 'MAIN', // 与原设计一致：页面主世界执行（兼容字符串 match/beforeClick 的 eval）
            func: __reelaxDomClickExec,
            args: [payload],
          });
          const out = (res && res[0] && res[0].result) || {};
          if (out && out.reason === 'no-element') continue; // 该 tab 无此元素，尝试下一个
          return { ok: true, out: out, reason: out.reason || '' };
        } catch (e) {
          // 该 tab 不可注入（未加载完/受限页/即将跳转），尝试下一个
        }
      }
      return { ok: false, reason: 'no-handler' };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  // ---- 对外入口：api.js 写操作返回 INTERNAL_ERROR 时调用 ----
  async function onApiError(info) {
    if (!ENABLED) return { ok: false, reason: 'disabled' };
    const path = (info && info.path) || '';
    const method = ((info && info.method) || 'GET').toUpperCase();
    // 只对写操作兜底（GET 不点击按钮）
    if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      return { ok: false, reason: 'read-only' };
    }
    const key = method + ' ' + path;
    const rule = RULES[key];
    if (!rule) {
      status.lastEvent = { path: path, method: method, action: 'no-rule', at: Date.now() };
      return { ok: false, reason: 'no-rule' };
    }
    const now = Date.now();
    // 节流：同接口短时间内不重复尝试
    const lastAttempt = lastAttemptAt[key] || 0;
    if (now - lastAttempt < THROTTLE_MS) {
      status.lastEvent = { path: path, method: method, action: 'throttled', at: now };
      return { ok: false, reason: 'throttled' };
    }
    lastAttemptAt[key] = now;
    // 冷却：刚点击过的接口不立刻再点
    const lastClick = lastClickAt[key] || 0;
    if (now - lastClick < CLICK_COOLDOWN_MS) {
      status.lastEvent = { path: path, method: method, action: 'cooldown', at: now };
      return { ok: false, reason: 'cooldown' };
    }

    const r = await clickInPage(rule, key);
    if (r.ok && r.out && r.out.clicked) {
      lastClickAt[key] = now;
      status.clickCount += 1;
      status.lastEvent = { path: path, method: method, action: 'clicked', out: r.out, at: now };
      status.lastError = null;
      console.log('[DomFallback] 已 DOM 兜底点击:', key, r.out);
      return { ok: true, reason: 'clicked', out: r.out };
    }
    status.lastError = (r && (r.reason || (r.out && r.out.reason))) || 'click-failed';
    status.lastEvent = { path: path, method: method, action: 'click-failed', reason: status.lastError, at: now };
    console.warn('[DomFallback] DOM 兜底点击失败:', key, r);
    return { ok: false, reason: status.lastError, out: r.out };
  }

  // ---- 通用点击：按任意 selector/文本/选项，在游戏页面主世界点击元素 ----
  // 供 monitor.js / 其它扩展后台脚本按需调用（“以后想点啥就点啥”）。
  // 用法：
  //   DomFallback.click('button.topbar-fishing-status')                 // 按 selector 点第一个匹配项
  //   DomFallback.click({ selector: 'a[href="/events?event=world-boss"]', text: '前往围猎', all: true })
  //   DomFallback.click({ selector: '.foo button', all: true, extraConfirm: true })
  // opts 可为字符串（当作 selector）或对象 { selector, text?, all?, matchStruct?, match?, beforeClick?, extraConfirm?, maxClicks? }
  //   matchStruct：结构化匹配 { attrs:[...], pattern:'正则源', notDisabled? }（推荐，不依赖 eval）
  //   match/beforeClick：旧版字符串代码（兼容保留，在页面主世界 eval，页面 CSP 禁止时会失败）
  // 返回 { ok, reason?, out? }；out.clicked=true 表示至少点到一个元素。
  async function click(opts) {
    if (!ENABLED) return { ok: false, reason: 'disabled' };
    let rule;
    if (typeof opts === 'string') {
      rule = { selector: opts };
    } else if (opts && typeof opts === 'object') {
      rule = {
        selector: opts.selector,
        match: opts.match || null,
        beforeClick: opts.beforeClick || null,
        extraConfirm: opts.extraConfirm === true,
        maxClicks: opts.maxClicks || 1,
        all: opts.all === true,
        text: opts.text || null,
      };
    } else {
      return { ok: false, reason: 'bad-arg' };
    }
    if (!rule.selector) return { ok: false, reason: 'no-selector' };

    const key = 'CLICK ' + rule.selector;
    const r = await clickInPage(rule, key);
    if (r.ok && r.out && r.out.clicked) {
      status.clickCount += 1;
      status.lastEvent = { action: 'click', selector: rule.selector, out: r.out, at: Date.now() };
      status.lastError = null;
      console.log('[DomFallback] 通用点击:', rule.selector, r.out);
      return { ok: true, reason: 'clicked', out: r.out };
    }
    status.lastError = (r && (r.reason || (r.out && r.out.reason))) || 'click-failed';
    status.lastEvent = { action: 'click-failed', selector: rule.selector, reason: status.lastError, at: Date.now() };
    return { ok: false, reason: status.lastError, out: r.out };
  }

  // ---- 挂到全局，供 api.js / monitor.js 使用 ----
  window.DomFallback = {
    onApiError: onApiError,
    click: click,
    status: status,
    RULES: RULES,
  };
  // 同时挂到 __monitorStatus（popup 读取 status 的对象里）
  try {
    if (!window.__monitorStatus) window.__monitorStatus = {};
    window.__monitorStatus.domFallback = status;
  } catch (e) { /* ignore */ }
})();
