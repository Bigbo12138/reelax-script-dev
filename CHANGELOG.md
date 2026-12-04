# 更新记录

本项目变更记录。每次 Release 会同步写到此文件并打 git tag。

> 版本递增规则：破坏性修改 → MAJOR+1（高位清零）；向下兼容新功能 → MINOR+1；向下兼容 Bug 修复 → PATCH+1；升高位后低位清零。

## [v4.0.0] - 2026-12-04

### 破坏性变更：一键更新改为「popup 全流程自足」，不再依赖本地 Python 桥 / 不再自动重载
- 上一版（v3.1.0）的「经 Python 桥下载并自动覆盖 + 自动重载」链路**整体移除**：
  - `bridge.js`：删除 `bridgeSelfUpdate()` / `bridgeSelfUpdateResolve()` / `bridgeApplyUpdateReload()` / `selfUpdateWaiters` 及 `reelax-self-update` 消息入口；仅保留 SW 启动时读取 `reelax-pending-update-reload` 标志刷新游戏页（与桥无关）。
  - `devtools/ws_bridge.py`：删除 `_spawn_self_update()` 及连接循环对 `{type:'reelax-self-update'}` 的分支；`run_self_update` 仅保留为 CLI 诊断路径 `POST /__self-update`。
- **新流程**（`popup.js`）：
  1. 点「检查更新」→ 经 `gh-proxy` 拉远端 `main` 的 `manifest.json` 比对版本（`upVerTuple`）；
  2. 有新版本则下载对应 GitHub Release zip；
  3. **纯 JS 解压**：`upUnzip()` 手写 ZIP 解析（EOCD + 中央目录，兼容数据描述符），支持 `存储` / `deflate-raw`（`DecompressionStream('deflate-raw')`），并校验包内含 `manifest.json`；
  4. 按钮变为 **「选择扩展文件夹并覆盖」** → `showDirectoryPicker({ mode:'readwrite' })` 选扩展安装目录（校验含 `manifest.json`），`upWriteTo()` **只覆盖 zip 内存在的文件**（跳过 `..` / `__pycache__` / `.git`），绝不删除本地独有文件；
  5. 覆盖完成显示「已覆盖 N 个文件」，点下方 **「重载扩展」** → 写 pending 标志后 `chrome.runtime.reload()`，新 SW 启动自动刷新游戏页。
- 不支持目录写入的浏览器（如 Firefox）自动降级为 `browser.downloads.download()` 保存 zip + 手动覆盖说明。
- `popup.html`：更新按钮 `title` 改写为新流程；新增「重载扩展」按钮（默认隐藏，覆盖完成后显示）。

## [v3.1.0] - 2026-12-04

### 新功能：扩展内一键「检查更新」（一键升级到最新 Release）
- `popup.html` / `popup.js`：新增「脚本更新」面板 —— 显示当前版本、远端版本、状态与说明，底部 **检查更新** 按钮。点击后经后台 → Python 桥比对版本，发现新版自动下载并覆盖到本地扩展目录。
- `bridge.js`：新增消息 `reelax-self-update` 转发与结果等待（`bridgeSelfUpdate()`，超时 600s）；结果 `action === 'updated'` 时写入 `reelax-pending-update-reload` 标志并 **1.5s 后自动重载扩展**；SW 启动时 `bridgeRefreshTabsAfterUpdate()` 读到标志会刷新所有游戏页（重载会孤儿化旧 content script，必须刷新；超过 3 分钟的标志视为陈旧不刷）。
- `devtools/ws_bridge.py`：
  - `run_self_update(force, target_dir)`：读本地 `manifest.json` 版本 → 经 `gh-proxy` 拉远端 `main` 分支 `manifest.json` 版本 → 数值比较 → 下载对应 Release zip（`gh-proxy` 前缀）→ 剥单层根目录并校验含 `manifest.json` → **先解压到临时目录再逐文件覆盖（overlay，绝不删除本地文件）**。
  - 安全检查：路径穿越过滤（`..`/绝对路径）、跳过 `__pycache__` / `.git`、Windows 文件占用时重试 3 次、并发锁 `_self_update_lock`、600s 超时。
  - WebSocket 消息 `{type:'reelax-self-update', rid, force}` 后台线程执行后回 `{type:'reelax-self-update-result', rid, ...}`，不阻塞读循环。
  - CLI 诊断虚拟路径 `POST /__self-update`（body 可带 `force` / `targetDir`），便于命令行直接触发。
- 说明：自更新只覆盖发布包内的文件；`data/`、`scripts/login_credentials.js`、`__pycache__` 等本地/运行期文件不在包内，天然不受影响。需本地 Python 桥保持连接。

## [v3.0.0] - 2026-12-04

### 破坏性变更：游戏网址可自定义（不再写死 reelax.cn）
- `manifest.json`：`host_permissions` 与 `content_scripts.matches` 放宽为 `*://*/*`；`web_accessible_resources.matches` 同步放宽。**升级后 Chrome 会提示「读取和更改您在所有网站上的数据」**，属预期。
- 目标网址存 `storage.local.targetUrl`（默认 `https://reelax.cn/`），可在**工具栏弹窗标题下方的输入框**或设置页修改，保存即生效。
- `background.js`：新增 origin 同步缓存 `targetOrigin()` / `targetUrlPattern()` / `isTargetUrl()`；`onTargetUrlChanged()` 在网址变化时更新缓存、**重注册 sync-hook** 并自动刷新已打开的目标标签页；SW 启动时从 storage 恢复。
- `injector.js`：开头按 `targetUrl` 自过滤（origin 不一致直接退出，零开销、不触碰无关网站），并在后台注入前加 `enabled` 开关校验。
- `scripts/sync-hook.js`：改为由后台 `chrome.scripting.registerContentScripts({ world:'MAIN', runAt:'document_start', persistAcrossSessions:true })` **动态注册**（`reelax-sync-hook`），不再写死在 manifest（主世界脚本读不到 storage，无法自过滤）。
- 全链路改用目标 origin：`api.js`（`pageSignedFetch` 的 tab 过滤 + 改用 `GET /api/me`）、`bridge.js`（`/api/me` 探活）、`monitor.js`（`reloadTabs` / `notifyReelaxSwitchBiome` / `notifyPityMapHold` / `tabs.query` / 市场链接 / `/api/me` 探活）、`domclick.js`、`聚合.js`、`一键市场.js`、`保底显示.js`、`自动出售库存.js`、`自动加点.js`、`以物易物价格.js`、`交换填单助手.js`。
- `popup.html` / `popup.js`：标题下的网址改为可编辑输入框（回车或失焦保存，裸域名自动补 `https://`，非法输入回填原值）。

### 修复：新服 `/api/player/stats` 已下线导致加点/洗点全部失效
- `api.js` `playerStats()` 改读 `GET /api/me`（新服已无 GET `/api/player/stats`，仅保留 POST `allocate|reset`）。`/api/me` 的 `player.stats` 结构一致且带 `unspentStatPoints` 与 `reincarnation`，消费方零适配。

### 修复：新服不再发放 proof，签名请求全部失败
- `injector.js` / `聚合.js` / `保底显示.js`：**有 proof 才签名，无 proof 照常发送**（对齐游戏前端 bundle 的 `kL`）；此前 `no-proof` 直接抛错，导致所有签名请求（含保底显示）永不发出。
- 三处均新增 `captureProof()`：从**任意** `/api` 响应头捕获 `x-arcane-request-proof` 回填缓存；403 时清空并按无签名重试一次。

### 修复：MV3 下 DOM 点击兜底完全不可用
- `domclick.js` 重写执行链路：`browser.tabs.executeScript({ code })`（MV3 无此 API，polyfill 走隔离世界 `new Function` 受扩展 CSP 限制不可靠）→ `chrome.scripting.executeScript({ func, args, world:'MAIN' })` 注入**自包含静态函数** `__reelaxDomClickExec`。
- 新增结构化匹配 `matchStruct: { attrs, pattern, notDisabled }`（补满次数规则已迁移，**不再依赖 eval**）；旧 `match` / `beforeClick` 字符串仍兼容（主世界 eval，页面 CSP 禁止时返回 `match-eval-blocked`）。
- 依次尝试所有匹配标签页，取第一个非 `no-element` 的结果，失败原因更明确。

### 其它
- `bridge.js`：新增诊断虚拟路径 `POST /__reload`（远程重载扩展自身）与 `/__domclick` 说明；响应体透传 `error`（`no-tab` / `no-handler` / `no-proof` 等），消除诊断盲区。
- `monitor.js`：`webRequest` 回调内按目标网址过滤（manifest 全站化后其它站点的 `/api` 响应也会进来）；自定义统计接口 404 时**自动停用**开窗调度（官方已下线该功能）。
- `chrome-polyfill.js`：`tabs.executeScript({ code, world:'MAIN' })` 现会透传 `world` 到 `chrome.scripting.executeScript`（此前恒为 `ISOLATED`）。

## [v2.7.1] - 2026-11-15

### 修复：洗点加点严重超额 / 点数全灌单一属性（面板模型乘数缺失 + 零态百分比失真）
- `api.js`：`playerStats()` 把转生天赋 `player.reincarnation.equipmentPercentageBasisPoints` 搬运到 `player.stats.reincarnationEquipmentBasisPoints`，供面板模型读取。
- `monitor.js` `statPanelAtInvestment()`：面板乘数补上转生「装备百分比」基点。此前漏算该分量，模型斜率偏低（1.0995 vs 实际 1.1395），从零态外推约 3.7 万点时面板被低估 ~1495 → 反推 req 虚高 → 洗点后点数全部灌进单一属性。
- `monitor.js` 天赋平添 T 改为**锚定观测面板反解**：直接二分求 T 使 `floor((currentEligible+T)×multiplier/10000) == stats.total[stat]`。观测面板是服务端真值，锚定后模型在当前点精确，外推才可靠（旧法用 `reincarnation[stat]` 凑 T，字段口径与面板公式有偏差，且会吸收缺失乘数导致系统性漂移）。
- 新增 `inferStatPercentages(stat, stats)`：从快照反推账号常量（公会 % 与遗物 bp），`inferStatPercentages` 与 `statPanelAtInvestment` 内部逻辑一致。
- 新增 `patchPostResetStats(preStats, zeroStats)`：零投入态快照里的 `guild` / `artifactPercentage` 是「随投入池缩放的绝对值」，服务端可能未按零池重算（实测公会 8% 被反推成 29% 或 0%）→ 模型严重偏离。改为用**洗前态**反推的百分比常量按零池 eligible 重新合成绝对值覆盖，并透传转生基点。
- `buildPostResetStats()`：建模时 `base` 保持投入态传入（天赋 T 在投入态锚定观测 total），输出零态 stats 再经 `patchPostResetStats` 校准；此前清零 base 后再建模会让 T 吸收巨大误差，零面板完全失真。
- `executeCompEnd()` / `pityTriggerRestore()`：零态实读、`fresh` 重读、重置响应体三条来源的洗后 stats **一律**过 `patchPostResetStats`，避免反推出虚高 req 把返还点全灌进优先级末项。

### 修复：`STAT_KEYS` 在声明前被引用（TDZ 风险）
- `monitor.js` 的 `STAT_KEYS` 原声明在「比赛加点」区块，但 `monitorLoadConfig()`、`reelax-stat-plan` 监听器等更早的代码在模块初始化阶段就会引用它，存在 `Cannot access 'STAT_KEYS' before initialization` 的风险。现移至文件顶部 `MONITOR_DEFAULTS` 之前统一声明，并去掉原重复声明。

## [v2.7.0] - 2026-11-14

### 新功能：地图优先级新增「指定地图」项
- `scripts/聚合.js`：优先级链新增 `specified`（指定地图），可在面板里拖动排序，与赛事 / 跟随船 / 官方航线 / 金风 / 优选 / 经验优选并列。
  - 新增 `state.specifiedMapId`（默认 `''`）：在优先级行内嵌下拉框选择目标图 `b_001`~`b_017`；选「未指定」时该优先级直接跳过，继续下一优先级。
  - 新增 `pickSpecified()`：目标图未解锁/不可达时返回 `null` 继续下一优先级，并打印原因；命中时按「指定地图」作为选图理由。
  - 优先级持久化与迁移（`saveState` / 加载复原 / 切换评分算法）全部纳入 `specified`，不会因归一化被剔除。
  - 面板样式：新增 `.ramp-priority-main` 与 `.ramp-specified-select`，下拉框固定在 20px 高，不撑高优先级行；点击/选择不会误触拖动。
- 与选项页「保底触发·目标地图」是两套独立配置：前者决定**平时**的自动切图优先级，后者只在保底触发期间生效。

## [v2.6.2] - 2026-11-14

### 修复：日报把整段正常挂机误记为掉线（「掉线 12h+」）
- `scripts/日报采集.js`：在线判定原先只依赖 `sync` 心跳 90 秒内活跃。游戏改走 `arcaneReelax` 后 sync 请求近乎消失，`lastActivityAt` 长期不刷新，导致正常挂机被全部计为离线。
  - 签名请求成功即视为活跃：`/api/fishing/state` 拉取成功后刷新 `dhCache` 时同步更新 `lastActivityAt`；`/api/statistics` 拉取成功后同样更新。
  - 在线判定改为 `sync 心跳 90s 内` **或** `dhCache 新鲜（< STAT_MS × 1.5 ≈ 450s）` 即算在线。
  - 移除 `accumulate()` 内重复计算的 `nowH` / `dhFresh`，复用上方统一计算的 `dhFresh`。

## [v2.6.1] - 2026-11-14

### 新功能：保底触发可指定目标地图，期间冻结自动切图并拒绝跟船
- 选项页新增 **保底触发·目标地图**（`pityTriggerMapId`，`options.html` / `options.js`，可选 `b_001`~`b_017`，默认不切换）。
- `monitor.js`：达到保底触发点时，若配置了目标地图，先 `switchToPityMap(mapId)` 切到该图并发通知，等待 4 秒后再洗点；未配置地图也会 `notifyPityMapHold(true)` 冻结切图，避免洗点途中被拉走。洗点失败、洗回成功、锁定释放、比赛接管等所有退出路径都会 `notifyPityMapHold(false)` 解除冻结，不会卡在冻结态。
- `injector.js`：新增 `reelax-map-hold` 消息转发，把后台指令转成 `window.postMessage({__reelaxMapHold, __reelaxMapHoldId})`。
- `scripts/聚合.js`：新增 `state.pityMapHold` / `state.pityMapHoldId`；`pickFollowBoat()` 冻结期间直接返回 `null`（拒绝跟船）；主循环冻结期间默认仅巡检不切图，但若被船长拉到船图或不在目标图，则主动切回目标图（未指定目标图时切回最优图）。

### 优化：选项页去掉常驻说明，信息收进 `title` 悬停提示
- `options.html`：删除大量常驻 `<p class="hint">` / `<span class="hint">` 说明段落，说明文字改为对应控件的 `title` 悬停提示；保底触发各开关文案精简为短标签（长解释进 `title`）。
- `SKILL.md`：新增「UI 规范」章节——避免不必要的辅助标签与说明，让布局本身解释含义；非加不可时用 `title` 悬停提示，不要常驻可见文案。

## [v2.6.0] - 2026-11-14

### 新功能：一键市场「倒鱼」页签（买入 / 卖出 / 账本）
- `scripts/一键市场.js`：面板新增第三页签 **倒鱼**（与挂单、捡漏并列）。
  - **买入**：配置购买单（地图 + 稀有度 + 期望价 + 数量）→ **检测**（只提示）/ **开始买入**（真实操作）。售价低于期望 → 吃货买入；求购侧：有人求购则挂最高+1（不超过期望），无人求购则挂期望价；自己已是最高则不挂；被超过可撤旧跟价。
  - **卖出**：配置卖出单（地图 + 稀有度 + 期望卖价），数量取背包全量 → **检测** / **开始卖出**。别人最低售价高于期望 → 挂最低-1（且不低于期望）；被压价可跟价；仅撤本单登记过的挂单。
  - 买卖可并行；启动后首轮尽快扫全量，之后约 5 分钟内分散轮询；下单前复核盘口。
  - **账本**：卖鱼收入 / 买鱼成本 / 净收入；扫描 `/api/market/me/trades`，**只统计倒鱼插件登记过的买卖成交**（下单成功写入订单指纹，成交按 orderId 或鱼+价+量±时间匹配）；卖出默认扣 5% 卖家税；支持同步 / 清零。
- 脚本 `@version` → `1.5.0`；`manifest.json` → `2.6.0`。

## [v2.5.1] - 2026-11-14

### 修复：最低价检测 / 勾选重挂后再扫仍出现「非最低价」
- `scripts/一键市场.js`：最低价判定由 `我的挂价 === 盘口最低` 改为 **`<=`**。盘口若不包含自己的挂单，用「最低价-1」抢到真正最低后，盘口仍显示别人的价，`===` 会永远误判为非最低价；持平或更低均视为已是最低。求购侧同步改为 `我的求购价 >= 盘口最高`。
- 非最低价列表恢复**默认全选**；「一键下架勾选」后若仍有未处理项，保持列表与下架模式（与最高价侧一致），避免误以为已清空。
- 勾选重挂：下架前重新拉盘口再定价；挂价比较统一 `Number()`；低于挂牌价门槛时仍先不算价、不下架。

### 修复：读取挂单失败（`orders-incomplete` / `429`）
- `scripts/一键市场.js`（`fetchMyFishOrders`）：只拉 **`status=active`** 活动挂单，避免翻大量历史单触顶/限流；空页或不足一页即停；遇 429 退避重试；已有部分数据时尽量继续检测并提示不完整，而非整页硬失败。

### 调整：遗物商店 buff 检测间隔
- `scripts/保底显示.js`：`BUFF_POLL_MS` 由 5 分钟改为 **1 分钟**。

## [v2.5.0] - 2026-11-11

### 新功能：目标鱼饵库存为 0 时自动购买
- `scripts/聚合.js`：切图后换饵流程中，若目标鱼饵库存为 0（非无限饵），不再直接放弃切换，而是**先自动购买 100 个再继续切换**。
  - 新增 `purchaseBait(baitId, quantity)`：优先调用官方 `game.fishing.purchaseBait`，不可用时回退 `POST /api/baits/:baitId/purchase`（body `{ quantity }`）。
  - 新增常量 `BAIT_AUTOBUY_QTY = 100`（每次补货批量）。
  - 购买成功 → 日志「已自动购买 100 个，继续切换」并继续换饵；购买失败（金币不足/接口异常）→ 日志提示后跳过切换，不阻塞后续逻辑。

## [v2.4.0] - 2026-11-11

### 改进：价格检测「忽略」按挂单/求购两侧隔离
- `scripts/一键市场.js`：忽略状态由单套拆为**挂单（sell）与求购（buy）两套互不相通**的集合，避免在求购侧忽略某鱼后，挂单侧同一鱼也被跳过（反之亦然）。
  - 永久忽略拆为两个存储键：`r1cm-sell-perm-ignored`（挂单）与 `r1cm-buy-perm-ignored`（求购）；本次扫描忽略拆为 `_sellSessionIgnored` / `_buySessionIgnored`。
  - `isIgnored(item, side)` 新增 `side` 参数（`'sell'` / `'buy'`），`renderIgnoreList(list, listId, priceOf, side)` 同理；最低价检测、一键重挂/下架、最高价检测、一键下架/重挂全部按各自侧判定。
  - `loadPermIgnored(key)` / `savePermIgnored(key, set)` 改为显式传键，求购与挂单各自读写，不互相覆盖。
- 注意：旧的 `r1cm-perm-ignored` 键不再读取，升级后需重新设置一次永久忽略项。

## [v2.3.2] - 2026-11-11

### 修复：v2.3.1 引入的 `ReferenceError`（ck / lvlTxt 未定义）
- `scripts/一键市场.js`（`renderBargainList`）：v2.3.1 调整价格列时误删了 `ck`（勾选状态字符串）与 `lvlTxt`（专精等级 ` LV{n}`）两个局部变量声明，但模板字符串仍在使用，导致扫描渲染时抛出 `ReferenceError: ck is not defined`，捡漏列表无法渲染。已恢复这两行声明。
- 价格列的双行显示（`求:` / `售:`）保持不变。

## [v2.3.1] - 2026-11-11

### 优化：捡漏 / 求购列表同时显示求购价与售价
- `scripts/一键市场.js`（`renderBargainList` / `render`）：价格列改为两行纵向显示 —— 上行紫色 `求:xxx`（无求购显示 `—`，自己已发求购显示 `已求`）+ 下行绿色 `售:xxx`（无在售显示 `—`），不再受「求购价」勾选影响只显示其中一个价格，方便一眼对比两个方向的价差。
- 行分隔线颜色由 `#2a2a30` 调深为 `#1c1c20`，双行价格更清晰。
- 价格区域 `title` 说明更新为「求=最高求购价；售=市场最低卖价」；点击仍为设置求购价并发求购单，行为不变。
- 「求购价」勾选（`rlb-tab-usebid`）继续只影响列表**排序依据**，不再影响价格展示。

## [v2.3.0] - 2026-11-09

### 新功能：捡漏列表可排序（售价 / 求购价 / 地图等级 / 品级）
- `scripts/一键市场.js`（新增 `sortBargainRows` / `mapLevelOf` / `rarityRankOf` / `setSortDir`）：排序类别下拉 `rlb-sort`（`ask` 售价 / `bid` 求购价 / `map` 地图等级 / `rarity` 品级）+ 方向按钮 `rlb-sort-dir`（点击切换 ↑/↓）；空价格无论升降序都排在末尾，同值按售价升序兜底保证稳定排序。
- `scripts/一键市场.js`：捡漏面板状态栏与排序控件同排显示；切换类别或方向时若已有扫描结果则立即重排（无需重扫）；`sortKey`/`sortDir` 随捡漏设置持久化（`saveBargainCfg`/`restoreBargainCfg`），刷新页面/重开面板后保持。
- 原先两处写死的 `visible.sort(...)`（求购列表、捡漏列表）统一改用 `sortBargainRows`。

### 修复：「一键最低价挂单」误判无在售 + 盘口结构解析错误
- `scripts/一键市场.js`（一键最低价挂单）：原先直接读 `ob.data.sellLevels`，但 `getJSON` 返回的外层是 `{id,status,ok,data:{...,sellLevels}}`，真实盘口在 `ob.data.data`，导致**永远判定为「无在售」而跳过所有鱼**。改为统一走 `fetchOrderBook()` + `lowestAskFromBook()` 解析。
- `scripts/一键市场.js`（`lowestAskFromBook`）：不再依赖服务端档位排序，改为遍历 `sellLevels`/`sellOrders` 取所有有效正价并求 `Math.min`，过滤非有限值，规避乱序导致的高估卖价。
- 盘口拉取失败（超时/限流/非200）时记入 `failed` 并提示「稍后重扫」，绝不当作「无在售」跳过。

### 界面：复选框在窄容器中不再被压扁
- 捡漏/求购列表、专精复选框等多处 `checkbox` 补充 `min-width/min-height:14px`、`box-sizing:border-box`、`flex:0 0 14px`、`align-self:center`，修复 flex 布局下被挤压变形的问题；品级勾选区补 `row-gap:8px` 避免换行贴太紧。

### 其它
- 恢复上次扫描的提示文案去掉「（30 分钟内有效）」（缓存实际不受此限制）。

## [v2.2.1] - 2026-11-05

### 修复：一键市场「修改求购价 / 修改在售价」拉单失败被当成「无对手」而误判
- `scripts/一键市场.js`（新增 `fetchOrderBook(fid, retries=3)`）：单鱼订单簿拉取统一走带重试的封装，限流（`isRateLimited`）退避 3s、其余失败短退避 `600 + i*600`ms 重试；返回 `{ ok, ob, error }`，`ok=false` 表示拉取异常（超时/限流/非200/解析失败）。
- `scripts/一键市场.js`（修改求购价）：原先 `getJSON` 失败时 `bestTwoLevels` 拿到空值 → `highest == null` → 误判为「已是最高价」直接 `ok++` 跳过。改为 `!fetched.ok` 时计入 `skipped`（异常），进度显示「异常 N 条」，`continue` 交由用户重扫，绝不当作无求购。
- `scripts/一键市场.js`（修改在售价）：原先失败时 `lowestAskFromBook` 返回 `null` → 误判为「已是最低价」。改为同样走 `fetchOrderBook`，异常计入 `skipped` 并在状态栏展示「异常 N 条」，不再误判。
- 无接口/设置变更，仅影响扫描判定的健壮性。

## [v2.2.0] - 2026-11-04

### 新功能：四海同航（自动切图忽略船所在位置）
- `scripts/聚合.js`：新增状态项 `seaAllNavigate`（默认 `false`），随 `saveState` 持久化，读取时 `=== true` 才开启（未保存过的历史数据视为关）。
- `scripts/聚合.js`（`pickFollowBoat`）：开关开启时直接返回 `null`，跳过「跟船」逻辑，自动切图不再以船所在图为目标，按后续优选优先级选出最优图。
- `scripts/聚合.js`（面板）：新增「四海同航」开关行 `ramp-option-row-seanav` / `ramp-seanav-switch`（含说明文字）；`updateUI` 同步开关状态；点击后写日志、`saveState()` 并在 `autoSwitch` 开启时立即 `requestCheck({ fast: true })` 生效。
- 默认关闭，不改变现有跟随船行为。

## [v2.1.1] - 2026-11-04

### 修复：洗点后加点严重超额（目标被大幅甩开）
- `monitor.js`（新增 `readPostResetStats`）：洗点后轮询 `playerStats` 直到 `base` 全为 0（最多 6 次 / 间隔 250ms），拿到「零投入态」的服务端真实 `stats`。遗物/公会百分比会随 base 投入变化，必须用 `base=0` 时的真实 `artifactPercentage`/`guild` 建模，沿用洗点前的高百分比会严重低估所需投入。
- `monitor.js`（`planPriorityAllocation`）：删除 v2.1.0 引入的「投影 stats 迭代」——投影中 `artifactPercentage` 固定不变而 eligible 随 base 增长，反推出的遗物基点越算越小，导致每轮追加投入、越投越多。改为用零投入态 stats 单次二分反推 `requiredStatInvestment`，一次到位。
- `monitor.js`（`executeCompEnd` / `pityTriggerRestore`）：洗点后统一改用 `readPostResetStats()` 的零投入态数据（`stats` + `unspentStatPoints`），失败时才回退原有 `playerStats` / `reset` 响应体。
- 行为不变项：优先级顺序、`target=0` 吃剩余、全部达标全加最后一项、耐力预留、比赛期间全加运气等规则均保持原样。

## [v2.1.0] - 2026-11-04

### 优化：加点目标按「游戏面板预测」精确反推投入点数
- `monitor.js`（新增 `statPanelAtInvestment` / `requiredStatInvestment` / `currentStatInvestment` / `buildPostResetStats`）：逐行移植独立版的面板预测模型 —— `floor((系统基准 + 玩家投入 + 竿/装/勋章/公会奖杯固定 + 遗物固定 + 天赋平添) × (1 + 公会% + 遗物基点/10000))`。公会百分比按当前 eligible 池反推取整、遗物每级 5 个基点并按残差修正，天赋贡献用二分反推等效平添点，验算结果与线上 `total` 一致。
- `monitor.js`（`planPriorityAllocation` 新增 `stats` 参数）：有完整 stats 时改用「投影 stats 迭代逼近」——每轮按当前投影池反推 `target − 已有投入` 的差额并计入投影 base，最多 64 轮，解决百分比基数随投入增大而变化导致一次线性反推欠投的问题；无 stats 时仍走原「目标总点 − 当前总点」粗略差。
- `monitor.js`（`autoAllocate` / `executeCompEnd` / `pityTriggerRestore` / `reelax-stat-plan`）：改为读取完整 `player.stats`（`base`/遗物/公会/转生等），并在洗点后用 `buildPostResetStats()` 构造「base 归零、加成保留」的零投入面板，再传给加点方案计算，使「目标总点数」口径在洗点前后一致。
- `popup.js`：删除本地重复实现的 `planPriorityAllocation` / `computeStatPlan`，预览改为直接使用后台（monitor）通过 `reelax-stat-plan` 代算的 `plan`，避免两处逻辑漂移。
- 行为不变项：优先级顺序、`target=0` 吃剩余、全部达标全加最后一项、耐力预留、比赛期间全加运气等规则均保持原样。

## [v2.0.0] - 2026-11-01

### 破坏性变更：加点系统改为「多级优先级」模型
**配置键变更（旧配置不再生效，需在设置页重新配置加点优先级）：**
| 旧配置键 | 状态 | 替代 |
|---|---|---|
| `statTarget` | 移除 | `statPriority[].stat` 的首项 |
| `primaryTotalTarget` | 移除 | `statPriority[].target` |
| `allocSecondary` | 移除 | `statPriority` 中后续项 |
| `strengthTarget` | 移除 | `statPriority` 中力量项的 `target` |
| `statPriority` | **新增** | 有序数组 `[{stat, target}, ...]` |

- 默认优先级：`运气 → 智力 → 力量 → 耐力`，各项 `target: 0`（即 `运气` 吃全部剩余点，行为与旧版「全加运气」一致）。
- 语义：按数组顺序逐项把该属性补到 `target`（**总点数**口径，含遗物/图腾等加成）；`target=0` 表示不限、吃掉当前剩余点；若全部项都有目标且仍有点数剩余，则全加最后一项兜底。
- `monitor.js`：新增 `normalizeStatPriority()`、`planPriorityAllocation()` 纯函数；`autoAllocate` 改为按优先级分配，比赛期间（`allocStrategy='competition'`）仍全加运气；读 `stats` 失败时保守全加优先级第一项。`computeStatPlan()` 重写为优先级口径，`executeCompEnd()` / `pityTriggerRestore()` 统一用「洗点后总点数」`postResetTotal` 计算。
- `options.html` / `options.js`：加点区改为可上下排序的优先级列表，每项可设 `target`（0=吃剩余），新增 `normalizeStatPriority` / `renderStatPriority` / `moveStatPriority`。
- `popup.html` / `popup.js`：移除「力量目标」「次要属性」输入，改为展示当前优先级摘要与按优先级计算的赛后预览。
- 移除 `executeCompEnd()` 的赛后「二次校准」逻辑（旧逻辑专门补 `strengthTarget` 差额，优先级模型下不再适用）。

## [v1.14.13] - 2026-11-01

### 修复：比赛（公会赛/个人赛）自动洗点识别不到进行中、手动开始后赛后不洗回
- `monitor.js`（`getCompetitionState`）：赛事「进行中」判定改为按 `startAt ≤ 现在 ≤ endAt` 时间窗，不再依赖 `status === 'active'`。实测接口 `status` 只会是 `scheduled`/`completed`，从未出现 `active`，`current` 在非进行中时为 `null`、数据都在 `upcoming[]`，导致原逻辑永远识别不到进行中 → 不洗点。同时排除 `completed`/`cancelled`/`finished` 等已结束态，并取消对报名状态的判断（该游戏不报名也能参赛）。
- `monitor.js`（`getCompetitionState`）：新增第二返回值 `inWindowOnly`，并在参数中加入 `currentBiomeId`——「进行中」需同时满足「时间窗内」且「玩家当前在比赛图」（个人赛看 `biomeId`，公会赛优先 `assignedBiomeId` 再退回 `biomeId`）。仅时间窗内但已离开比赛图时 `active=false`（不洗点、不冻结其它系统），避免比赛途中离开地图被跳过。
- `monitor.js`（`checkCompetitionRespec`）：赛前洗点用 `active`；赛后洗回改用 `!inWindowOnly`（赛程是否真正结束），避免人已离开比赛图被误判为「已结束」而提前洗回；仅 `!inWindowOnly` 时才清空签名。
- `monitor.js`（`getMyCurrentBiomeId` 新增）：优先 `m.currentStatus.currentBiome.id`，退回 `m.sync.boatBiomeId`，都取不到返回 `null`（保守按「不在比赛图」处理）。
- `monitor.js`（`markManualCompStart` 新增）：手动点击「比赛开始」（`reelax-stat-allocate` / `comp-start`）时探测两赛事并登记 `_compStartSig`（优先进行中场次，否则取未结束的最近一场），使赛后结束判定有据可依——修复手动开始后因无赛前签名导致 `fireCompEndRetry` 不触发、赛后不洗回的问题；登记失败不阻断主流程。
- `monitor.js`（`refreshCurrentStatus`）：`activeTournament` 同样改为按时间窗挑选 `current + upcoming[]`，公会赛展示的实际地图用 `assignedBiomeId || biomeId`。


## [v1.14.12] - 2026-10-31

### 优化：奥术献祭资源不足以达到门槛时不再「有多少捐多少」
- `monitor.js`（`computeSacrificePlan`）：遗物/金币/鱼三类资源统一新增「不足额即跳过」判定，`plan.shortBy` 记录距门槛还差多少；资源不足时 `plan.need = 0`、`canContribute = false`，reason 变为 `资源不足(需 N，有 M)`。原先会把可用量（哪怕远低于设定百分比门槛）一次性全捐掉，现在等窗口内资源补足后再捐。
- `monitor.js`（`autoContributeSacrifice`）：区分 `insufficient-resources` 与 `already-met` 两种跳过原因，日志分别提示「本次跳过，等待窗口内补足后再捐」与「已达标，不再贡献」。
- 鱼资源额外记录 `needPointsActual` / `shortBy`，reason 形如 `资源不足(需 N 分，可凑 M 分)`。

## [v1.14.11] - 2026-10-29

### 修复：世界 Boss 自动报名同一场反复改选
- `monitor.js`：新增 `computeWorldBossPlan().totalsUnknown`——当 `playerTotals` 缺失或全为 0（stats 查询失败）时，`targetStat` 是由「弱点」退化得出的，不可据此改选。此时 `autoSelectWorldBoss()` 直接以 `reason: 'totals-unknown'` 跳过，避免把已报的最优属性覆盖成弱点（例如上次按总值选了智力，本次读不到 stats 就翻回力量）。
- `monitor.js`：`worldBossHandledSig` 去重键由 `sessionId|targetStat` 改为仅 `sessionId`——同一场只要成功报名过一次就不再改选，彻底消除属性翻转（智力↔力量）导致的反复报名与重复通知。

## [v1.14.10] - 2026-10-29

### 文档：重写 README 并新增 GitHub Wiki 使用手册
- `README.md` 全面重写：新增功能一览表、安装/更新、快速上手、完整设置项参考（基础/监控/通知/加点/保底/出售/献祭/增益/Boss/装备监测）、脚本清单、文件结构、Python 桥、运维脚本索引、版本与发布规则、说明与限制。
- 新增 GitHub Wiki（14 篇）：安装与更新、快速上手、设置项参考、自动切图与补杆（含转生木桶可达判定）、加点·专精·保底、世界 Boss、一键市场（含可议价分档阈值）、自动出售与献祭、通知与日报、Python 桥与 devtools、常见问题 FAQ、开发与发布、术语表。

## [v1.14.9] - 2026-10-27

### 优化：非最低价挂单列表支持全选，挂单成功自动取消勾选
- `scripts/一键市场.js`：最低价检测区标题行新增「全选」复选框（`r1cm-cheap-allsel`，绿色强调），一键勾选/取消全部**未忽略**的正常挂单（已忽略项不参与重挂），状态随列表实时同步；无正常项时禁用。
- 求购（捡漏）挂单流程：每条成功后从 `bargainState.checked` 移除该鱼并重渲染，避免下次重复发布；失败项保留勾选以便重试。

## [v1.14.8] - 2026-10-27

### 优化：自动加点读取属性失败时保守全加副属性
- `monitor.js` `autoAllocate`：主属性阈值模式下，`playerStats()` 读取当前总属性时不再把失败/缺失当作 `curTotal=0`（否则 `needToReach` 恒等于目标值，会把整批新点误加主属性——即使实际早已达标）。
- 现在仅在拿到有效数字时才计算差额；无法确认时 `toPrimary=0`、全部加副属性并输出告警，等下次巡检重试。

## [v1.14.7] - 2026-10-27

### 优化：献祭门槛设为 0 表示该资源完全不参与
- `monitor.js` `computeSacrificePlan`：门槛百分比改为——未设置/空/非数字才回退默认 0.5%；显式设为 **0 或负数则视为关闭**（返回 `null`），该资源跳过自动献祭并标记 `reason='已关闭(门槛0)'`。
- 修复此前"把门槛设成 0 想关掉某资源"却被回退成 0.5% 仍继续自动捐献的问题。

## [v1.14.6] - 2026-10-27

### 优化：经验增益选图的转生/等级可达判定
- `monitor.js`：`findBoostWeatherOptimalBiome` 可达规则改为——全船最低转生 < 地图转生要求则不可达；**转生严格大于要求时直接可达、不再校验等级**（如 1 转可去所有 0 转图）；转生恰好等于要求时仍需全船最低等级 ≥ `requiredLevel`（如 b_016 需 1 转 + 5000 级）；无转生数据时退回纯等级木桶。
- 修复上次改动导致的「转生够但等级略低就误判不可达」漏选。

## [v1.14.5] - 2026-10-27

### 优化：经验增益选图增加转生等级木桶约束
- `monitor.js`：`findBoostWeatherOptimalBiome` 判断「船可达」时，除全船最低等级 ≥ 地图 `requiredLevel` 外，新增全船最低转生轮次 ≥ `requiredReincarnationRound`（从 `/api/party-boats/overview` 的 `crew.members[].identity.reincarnationRound` 推导，未知则不加该约束）。
- 避免选中等级够但转生不足的地图（如 b_016 永烬炉海要求转生 1 阶），导致开增益后切图失败。

## [v1.14.4] - 2026-10-26

### 修复：世界Boss 属性全为 0 时误选「力量」为首选属性
- `monitor.js`：`m.sync` 通常不含 `player.stats`（来自 fishing/sync），导致属性快照全为 0；此前把「全 0」视为有效总值，`computeWorldBossBestStat` 因 `0 > -Infinity` 恒选第一个属性（力量），且该 0 快照被写入缓存后 `checkWorldBoss` 永远走「已有值」分支、从不回查 `/api/player/stats`。
- 修复：`worldBossPlayerSnapshot` 全 0 时返回 `null` 且不缓存；`worldBossPlayerTotals` 全 0 时置 `null`；`computeWorldBossBestStat` 的 `haveTotals` 改为要求至少一个属性 > 0；`checkWorldBoss` 改为 `snap` 为空或 base 全 0 时回查 `/api/player/stats`，并以回查结果为准。
- 另：`refreshWorldBossPlayerSnapshot` 写 `m.sync.unspentStatPoints` 前判空 `m.sync`，避免 null 异常。

## [v1.14.3] - 2026-10-26

### 优化：勾选框与文字对齐
- `scripts/一键市场.js`：捡漏品级勾选（`data-rar`）改为 14×14 固定尺寸、`margin:0`，容器与文字统一 18px 行高，消除勾选框撑高与文字上下错位。
- `scripts/保底显示.js`：buff 选项（`data-buff`，18px 行高）与启用天气（`data-weather`，16px 行高）同样改为 14×14 固定尺寸 + 统一行高，勾选列表不再错行。

## [v1.14.2] - 2026-10-26

### 清理：移除遗留采集文件
- 删除 `devtools/_biomes_tmp.json`、`devtools/_mastery_b009.json`（v1.0.0 起误入库的调试采集产物，无任何代码引用），减小发布包体积。

## [v1.14.1] - 2026-10-26

### 优化：捡漏专精等级本地秒读，且专精/等级/已求三路数据各自独立渲染
- `scripts/一键市场.js`：新增专精等级持久化（`r1cm-mastery-level`，含 `ts` 时效，遵循 `MASTERY_CACHE_TTL`）。`masteryLevelMap` 拉取成功后写入本地；拉取失败时本会话缓存 → 本地持久化缓存依次兜底。修复「LV 显示很慢 / 需关窗重开才显示」。
- 扫描与「恢复上次扫描」两条路径中，专精集合（`*`）、专精等级（`LV`）、我的求购（已求）由原来的 `Promise.all` 合并等待改为**各自独立异步刷新与重渲染**，谁先返回谁先显示，避免 LV / 已求被最慢的请求拖住、或求购单返回后不刷新。
- 仅「只拉专精鱼」时仍阻塞等待这三路数据（筛选所必需）。

## [v1.14.0] - 2026-10-26

### 新增：一键市场挂单页签按地图筛选
- `scripts/一键市场.js`：挂单页签新增「地图（仅挂所选地图的鱼）」下拉（`r1cm-biome`），默认「全部地图」；选中后仅对 `parseFishId().biomeId` 匹配的鱼挂单，选择随 `localStorage` 持久化（`biome` 字段），并在运行日志中标注本次筛选用到的地图。

### 优化：世界Boss「全洗弱点」改为按洗点后各属性实际伤害择优
- `monitor.js`：`computeWorldBossAllIn` 口径升级——不再是"全投弱点 vs 当前最优"的二元判定，而是把洗点后可支配池（`unspent + Σbase`，扣除耐力预留）**分别全投到每个勾选属性**，算出各自洗后总属性×倍率（弱点×2.0 / 普通×1.0 / 防御×0.5）的实际伤害，取伤害最高者作为报名与开战全投目标（`regStat`）。平局按 力量>智力>运气>耐力 顺序。
- 因此洗点后最优**可能不是弱点**（`isWeakWin=false` 时仍按洗后最优属性报名/洗点），仅当该最优属在用户勾选白名单内才武装；未勾选任何属性时不参与洗点计算（`respecBlocked` 判定同步收紧为需已勾选属性）。
- `armWorldBossRefill(w, target)` / `autoWorldBossRespecTick` 改为全投 `regStat`（新增 `target` 字段，`weak` 仅作展示参考）；日志与 webhook 文案改为展示"洗点后最优属性 + 洗后/不洗伤害对比 + 各属性全投伤害表"。
- `options.html` / `popup.js`：说明与面板文案同步（"先算各属性全投实际伤害，取最高属性报名"；显示 `洗后X=弱点/≠弱点`）。

### 新增：支持 b_016 永烬炉海 / b_017 回环岁海 两张新地图
- `scripts/聚合.js`：BIOME 名称表补 `b_016`/`b_017`；地图倍率注释更新为 `1+0.05×序号`（b_017=1.85），明确倍率只与序号线性相关、与转生门槛无关。
- `popup.js` / `monitor.js`：`AB_BIOME_CN`、`CURRENT_STATUS_BIOME_CN` 补两张地图中文名。
- `scripts/一键市场.js` / `scripts/以物易物价格.js`：`HARD_FISH` 各补 132 条（b_016/b_017 各 66 种），两份表校验完全一致（共 1122 条）。

### 其它
- 去除本轮被编辑器写入的 UTF-8 BOM（`monitor.js`、`popup.js`、`scripts/聚合.js`、`scripts/一键市场.js`、`scripts/以物易物价格.js`），保持仓库统一无 BOM。

## [v1.13.1] - 2026-10-23

### 修复：buff 天气判定在 fishing/state 403 时整体失效（含勾选的奥秘涌流也不买）
- `scripts/保底显示.js`：`fetchActiveBuffs` 不再因 `/api/fishing/state` 返回 403 而直接放弃。该接口失败时改用游戏内存快照 `getSnapshot().biomes[]` 中 `isCurrent` 图的 `weather`（实测字段 `id` + `endsAt`）判定当前天气；已生效 buff 亦从快照兜底，避免重复购买。签名接口失败仅告警不阻断。
- `manifest.json`：1.13.0 → 1.13.1。

## [v1.13.0] - 2026-10-22

### 新增：商店 buff 按「启用天气」自动购买（可多选天气）
- `scripts/保底显示.js`：原「仅在奥秘涌流时购买」单选框改为**天气多选白名单**，可勾选全部 9 种天气（晴朗/雨幕/强风/浓雾/热浪/雷暴/枯潮/金风/奥秘涌流），默认勾选「奥秘涌流」。
- 行为判定：`buffTick` 每次拉取 `/api/fishing/state` 取涌流、并从地图数据取普通天气，决定是否购买——**当前天气命中勾选才买；全部不勾 = 任何天气都不买**（旧版"不勾 = 全买"行为取消）。
- 修复：普通天气（如雷暴）不购买。原实现从 `/api/fishing/state` 读 `biome.weather`，但该接口不含地图天气（仅含 `arcaneSacrifice.surge`），导致除涌流外永远判定"当前天气未知"而不买。改为：涌流仍读 `arcaneSacrifice.surge`；普通天气优先读游戏内存快照 `getSnapshot().biomes[]` 中 `isCurrent` 图的 `weather`（零请求），无快照时再请求 `/api/biomes` 兜底。
- 修复：`/api/fishing/state` 返回 403（签名失效）时整体放弃导致**连勾选的奥秘涌流也不买**。改为该接口失败不中止：天气改从内存快照 `biomes[].weather` 读取（实测字段为 `id`+`endsAt`，可正常判定），已生效 buff 也尽量从快照兜底。
- 命中后沿用原剩余时间门槛：遗物 buff 需当前天气剩余 ≥ 20 分钟，碎片 buff 需 ≥ 90 分钟。
- 配置迁移：旧 `surgeOnly === true` 自动迁移为天气白名单 `['arcane_surge']`；存储字段 `surgeOnly` → `weathers`。
- `manifest.json`：1.12.2 → 1.13.0。

## [v1.12.2] - 2026-10-16

### 优化：以物易物价格 改为硬编码鱼种表（零请求查价）
- `scripts/以物易物价格.js`：名称→fishId 映射改为与「一键市场」同源的 `HARD_FISH` 硬编码表（990 种，15 图×9 稀有度），不再每次「更新价格」拉 `/api/biomes` + 逐图 `/api/fishpedia`（15 图串行易触发限流、`fishpediaFails` 高达 5~12 导致名字表残缺、报「未匹配到鱼」）。查价零网络开销，与一键市场.js 数据保持一致，游戏更新鱼种时两处需同步。
- 修正该文件被编辑器写入的 UTF-8 BOM，与仓库其它文件保持无 BOM 一致。

### 优化：公会税率设置区随开关显隐
- `scripts/聚合.js`：公会税率设置区块 `ramp-section-guildtax` 随 `autoGuildTax` 开/关自动显示/隐藏，关闭时不再占位。

## [v1.12.1] - 2026-10-16

### 修复：公会税率设置失败不再误置「已开启」标记
- `scripts/聚合.js`：`applyGuildTaxDom` 改为仅在**真正设置成功**时才写入 `_guildTaxWindowKey`/`guildTaxSetDate` 并 `saveState`；失败则不置标记、下轮轮询重试。修复此前"标记已开但实际没设上"导致当天税率被永久跳过（漏开）的问题。

## [v1.12.0] - 2026-10-16

### 新增：世界Boss「全洗弱点」自动洗点
- `monitor.js`：`worldBossRespec`（默认关）开启后，若「重置后全投 Boss 弱点」的期望伤害**严格大于**当前伤害最大化最优期望，则报名弱点并在 `battleAt` 开战时真实洗点到弱点（`reset→读 unspent→plan→allocate`，尊重耐力预留、计入 flat 装备/遗物加成×2.0），Boss 结束后经 `executeCompEnd` 复原为原方案。
- 三段生命周期状态机（武装→洗点→复原）+ 与比赛洗点**互斥接管**（比赛进行中让位）+ 复用 `pityTriggerRelease`/`pauseBuiltinAllocate` 接管机制；跨刷新状态兜底重置。
- 属性白名单 `worldBossRespecStats`（四属性多选，默认全选）：仅当弱点属勾选属性才触发，全不勾=永不触发（未勾选时 popup 提示「弱点未勾选」拦截状态）。
- `popup.js`：世界Boss 面板显示全洗弱点状态（待洗/已洗✅/复原⏳/被白名单跳过）。
- `options.html`/`options.js`：新增「世界Boss全洗弱点」开关与弱点属性多选。
- `CONTEXT.md`：新增「世界Boss·洗点」域模型子上下文（weaknessStat/allInWeakness/strictBeat/respecTakeover/restorePlan/exclusiveTakeover）。

### 新增：公会税率按时段自动开启
- `scripts/聚合.js`：`autoGuildTax`（默认关）开启后，在每个轮询周期校准时段，在 `guildTaxStart`/`guildTaxEnd`（默认 20:00–22:00）内把公会税率自动设为 `guildTaxRate`（默认 5）。
- 税率输入框采用「配置选择器覆盖 + 模糊文本命中（邻近含"税"评分最高）」定位，`setNativeValue` 走 React 受控组件真实输入事件；`guildTaxSetDate` 持久化跨刷新记住"当天已设"，避免重复点击；当天窗口用 `_guildTaxWindowKey` 去重。新增 `guildtax` 折叠区与相关设置持久化。

## [v1.11.8] - 2026-10-15

### 优化：交换填单助手·跨图组单跨度规则统一/收紧
- `scripts/交换填单助手.js`：`maxMapDrop` 语义改为**对称跨图跨度 span**——单内任意「给图 - 收图」满足 `|给图 - 收图| ≤ span`；`span=0` 严格同图换同图，`span=N` 最多跨 N 张。注释同步更新。
- 组单边界修正：想收下限取「最高给图 - min(span, 游戏硬规则 3)」更严者；想收上限 `minGive + span`（此前无上限，可能收得比最低给图高太多）。
- **兜底（梯度破例阶段）同样遵守跨度**：单内给鱼图号差 ≤ span，`elig` 过滤增加 `rank ≤ wantHi` 上限，避免破例阶段大幅跨图（清背包优先但不再超跨度过远）。

## [v1.11.7] - 2026-10-15

### 优化：交换填单助手·发布配置跨刷新持久化
- `scripts/交换填单助手.js`：新增 `localStorage` 持久化（`rh_cfg_v1`），自动保存/恢复发布规则 CFG 字段（稀有度映射、自动循环开关、每轮订单数、先下架、单图掉落上限、每鱼保留数、循环间隔、发布/限速延迟、想收/提供类型与数量配置等）。
- 面板初始化时回填表单（进度条是否最大、循环卡片显示、下拉/复选框状态）；用 `change` 事件委托覆盖所有 `rh-*` 输入自动保存，跨刷新保留发布规则，无需每次重设。

## [v1.11.6] - 2026-10-15

### 优化：交换填单助手·自动跳转发布交换页 + 落地自动续跑
- `scripts/交换填单助手.js`：点「生成预览 / 开始」时若不在「以物易物」发布交换页（`/market?market=barter&panel=listing`），**自动跳转**到该页，并用 `sessionStorage` 记录待办意图（`preview`/`start-once`/`start-loop`）。
- 落地后脚本重注入时自动续跑原点击的操作——等待表单 DOM 稳定后直接对真实按钮下发 DOM click，与用户手点路径完全一致；`start-loop` 会同时恢复自动循环勾选。替代原「请手动切换到以物易物界面」的人工提示。

## [v1.11.5] - 2026-10-13

### 优化：一键市场·捡漏扫描专精/等级/已求数据后台并行补齐
- `scripts/一键市场.js`：鱼种硬编码后，捡漏扫描**不再串行阻塞等待 `/api/mastery`×2 与 `/api/market/my-orders` 三个网络请求**——改用**本地持久化专精集合先秒出 `*` 标记**，三个请求全放后台并行补齐后重渲染（仅刷新 `*`/LV/已求标记，不影响扫描本身）。
- 仅在**勾选「仅拉取专精鱼」**时才需先等专精数据到位以筛出目标；普通扫描立即本地开始。修复了原文 `onlyMastery` 分支引用了未定义的 `mm` 的问题。

## [v1.11.4] - 2026-10-13

### 优化：一键市场·鱼种改为硬编码表（不再每次拉 fishpedia）
- `scripts/一键市场.js`：`ensureAllFish()` **不再每次调 `/api/fishpedia`**——鱼种已硬编码为 `const HARD_FISH`（共 **990** 项 `[fishId, name]`，覆盖 b_001–b_015 × 9 稀有度）：捡漏扫鱼因此**不发任何 HTTP 请求、面板秒出**，并修复此前每次拉 fishpedia 因瞬时失败导致品种漏采的 bug（如奥秘仅显示 ~40 种）。`biomeId`/`rarity`/`mapTag` 由 `parseFishId` 从 `fishId` 推导。
- `devtools/collect_fish.py`（新增）：采集脚本，经 WS 桥签名请求 `/api/fishpedia` 生成 `HARD_FISH` 数组（`-o` 可直接写文件），供游戏新增/改名/删除鱼种时重新生成整表。
- `SKILL.md`：新增「一键市场.js 的鱼种硬编码表（HARD_FISH）」维护说明与重生成步骤；注明鱼种数据必须来自 `/api/fishpedia` 采集、禁止占位臆造（记录曾误植 b_020/秘海 示例被 990 项真实数据覆盖的教训）。

## [v1.11.3] - 2026-10-13

### 优化：一键市场·捡漏恢复提速与网络失败兜底
- `scripts/一键市场.js`：**专精鱼集合 localStorage 持久化**（30 分钟 TTL）。捡漏恢复时本地秒读（`loadMasteryIds`），不必再等 `/api/mastery` 网络往返；该接口暂不可用时也不会丢失「专精鱼 *」标记（沿用持久化集合代替空集合，避免误报"该条件下没有专精鱼"）。
- `scripts/一键市场.js`：**我的求购单拉取失败返回 `null`**（原为空集合），调用方据此区分「确实没有求购单」与「网络/超时失败」，避免用空集合把已持久化的「已求」标记误清空。
- `scripts/一键市场.js`：**报价失败/暂无盘口的鱼类目不再丢弃**——这类鱼仍来自 fishpedia、是合法鱼种（可能只是限流或暂无在售），改为保留条目并按「无数据」显示价格，避免物种数静默变少。
- `scripts/一键市场.js`：**捡漏恢复先渲染后补数据**——`saveBargainCache` 额外持久化扫描当次的「我的求购」集合；恢复时先用本地持久化专精集合 + 已求集合**秒出列表**，后台异步补齐专精等级/求购等最新数据后再重渲染一次，不阻塞显示。

## [v1.11.2] - 2026-10-13

### 修复：官方航线关闭时不再调用副作用预取接口
- `scripts/聚合.js`：`prefetchOfficialRoute` 在 `state.useOfficialRoute` 关闭时直接置空 `officialRoute` 返回，**不再调用 `routeAssistant.travel()`**。该接口是真正会执行换图的副作用操作，官方航线关闭时若仍每轮调用，会让服务端把玩家拉回其规划图（如 b_004），与脚本自身选图竞争，导致切图确认失败。
- `scripts/聚合.js`：`[AutoMap][diag]` 诊断日志增加船队当前所在图输出（`boat=…`/单人），便于排查选图决策。

## [v1.11.1] - 2026-10-13

### 修复：跟随船切图等待确认超时过短
- `scripts/聚合.js`：`mode === 'party'`（跟随船）时切图成功后等待确认成功的轮询超时由 `6000ms` 放宽到 `15000ms`。跟船模式下服务端返回确认状态更慢，原超时可能误判切图失败。

## [v1.11.0] - 2026-10-13

### 增强：聚合脚本「金风地图」优先级 + 接船模式经验优选锁定 + 移除计地图号位
- `scripts/聚合.js`：**新增「金风地图」优先级**（`goldwind`）——映射 `gilded_current` 天气，作为独立优先级项插入 UI 列表可排序，旧算法也保留 `tempest` 雷暴不变；新算法优先级链 = 赛事>跟班>官方>金风>优选>经验。
- `scripts/聚合.js`：**接船模式（船长/徒手 + 自动开船）经验优选锁定**：
  - 新增 `expSettingsLocked()`——船长或徒手且开着自动开船时为真，此时「经验优选·计入船队加成」与「经验优选·贪婪模式」两开关置灰禁用（点击也不再生效），避免与【船可达 + 天气经验最大 + 同分选编号最大】的接船选图逻辑冲突。
  - `pickExperience`：船可达过滤由此前仅贪婪模式扩展到「贪婪模式 或 自动开船且为船长/徒手」；同为经验倍率同分时，接船场景改为选地图编号最大的图（金币产出门槛更高）。
  - 优先级循环里自动跳过 `followboat`（接船时自己就是船，无跟随意义）；`renderPriorityList` 同步隐藏「跟随船」项且不占序号。
- `scripts/聚合.js`：**移除「经验优选·计地图号位」**开关（`expPriorityIncludeMapLevel`，此前默认关、无官方明确字段），清理其 UI 行、状态、评分加权与评分明细项。

## [v1.10.0] - 2026-10-13

### 增强：装备市集监控（gear watch）抓取优化 + 详情直达购买链接
- `monitor.js`：`checkGearWatch` 抓取由「按品级分组翻页拉整个市场」重构为「按品级 × 部位 × 价格档」分组：
  - **部位下推**：需求单恰好指定单一部位时，服务端下推 `slot`，只抓该部位卖单（如 exotic·戒指），数据量最小；多重/不限部位仍按整品级抓取、本地筛部位。
  - **价格档拆分**：同一抓取桶内只要有一条不限价需求单，就会从最便宜翻到最贵，低价单超过页数上限(50×100=5000)时会窗口截断、售价接近上限的目标永不命中；故拆「限价桶」用服务端 `maxPrice` 下推保证窗口命中，与「不限价桶」分开。
  - **品级收窄**：只为配置里实际出现的品级建桶，绝不触碰未配置品级。
- `monitor.js`：装备详情文本末尾追加 `[点击查看购买](https://reelax.cn/market?gearRarities=…&gearSlot=…&gearSort=price&market=gear)` 直达市场该部位/品级按价格排序的购买链接。
- `fetchAllGearWatchOrders`：请求参数新增 `slot`（配合部位下推）。

## [v1.9.0] - 2026-10-12

### 新增：合并独立油猴脚本「交换填单助手」（鱼换鱼交换单自动发布，自动循环版）
- `scripts/交换填单助手.js`：**由外部独立油猴脚本「发布交换单脚本」v1.0.8 整体并入扩展注入脚本库**。功能：跨图配单自动发布交换单——汇总全部地图「专精缺口」（想要池）与「多余鱼」（提供池）跨图组单，每单尽量填满 5 收 + 5 给；给鱼规则 = 想收 N 图时可给图号 ≤ N+3（高图鱼最多下降 3 张图）且单内任意一对收/给满足跨度；数量写入后自动回读校验（不匹配则重试/放弃本单，防托管超持有数无法发布）；面板预览仿游戏换鱼弹窗格式；支持自动循环（默认 20 分钟）下架旧单→缓冲→发布新单。
- 注入注册：加入 `injector.js` 的 `ALL_SCRIPTS`（可选脚本，默认开启，与一键市场等并列）；`options.js` 新增 `交换填单助手.js` 开关（默认勾选）与 `enabledScripts` 缺省项。
- 依赖：数据层走 `window.arcaneReelax.inventory.getFish()`，交易操作为 DOM 驱动，发布前带倒计时可取消，最终由游戏服务端校验。

## [v1.7.5] - 2026-10-10

## [v1.8.1] - 2026-10-11

### 增强：等级提升持久化，重启后保留上次记录的昨日/今日提升值
- `monitor.js`：`reelax_level_history` 现一并持久化最后计算的 `computedDate`/`yesterdayGain`/`todayGain` 快照；`loadLevelStats()` 重启后立即回填 `m.sync`，弹窗无需等下一次 sync 即有昨日/今日提升值；已跨天（SW 休眠跨越次日）时重算昨日提升，避免沿用旧日快照。

## [v1.8.0] - 2026-10-11

### 新增：每日等级提升追踪（昨日提升 / 今日提升）
- `monitor.js`：新增每日等级历史记录，惰性跨天检测（无需准点 00:00，每次 `fishing/sync` 拿到当前等级时比对北京时间日期；跨天自动把上一日最新观测等级固化为「昨日基准」并初始化「今日基准」）：
  - `recordLevelGain()`：维护 `byDate`（逐日 00:00 基准等级）+ 昨日基准 + 今日基准；
  - 「昨日提升等级」= 今日基准 − 昨日基准；「今日提升等级」= 当前等级 − 今日基准；
  - 结果回填 `m.sync`（`yesterdayLevelGain` / `todayLevelGain` / `levelBaseToday`），持久化 `reelax_level_history`（SW 重启不丢），并经 `pushLevelStats()` 推桥写 `data/level_history.json`。
- `bridge.js`：透传 `level-history` 消息到桥。
- `devtools/ws_bridge.py`：新增 `level-history` 处理，写 `data/level_history.json`（原子替换）。
- `gaming/daily_report.py`：读取 `level_history.json`，`report.levelProgression` 输出 `{date, currentLevel, yesterdayGain, todayGain, byDate}`；`webhookText` 增加「等级：当前 Lv… · 昨日 +N 级 · 今日 +N 级」行（扩展未推时优雅降级不展示）。
- `popup.html` / `popup.js`：「游戏状态」→「升级进度」下方新增「昨日提升 / 今日提升」两行，分别展示 `+N 级`。

### Bug 修复：日报「上钩净赚/今日累计」因 sync-hook 捕获冻结长期不准
- `scripts/日报采集.js`：游戏改走 `window.arcaneReelax`（内存缓存）后，前端不再频繁 `window.fetch` 请求 `/api/fishing/sync|state`，被 sync-hook 捕获的 `dailyHarvest`（当日总杆数 / 上钩净赚）会**冻结在启动时的小值**（如初始几百杆），导致日报「上钩·净赚」长期不准。
- 修复：新增 `refreshDailyHarvest()`，**每 300s 定时签名 GET `/api/fishing/state` 刷新 dailyHarvest**（带节流锁 `reelax_daily_dh_lock` 防并发），并写回今日档 / 推送桥。tick 里**优先采用 300s 内新鲜的 `dhCache`**；sync-hook 仅作兜底，且只有比 dhCache **更新（数值更大）** 时才覆盖，避免旧值回退。

### Bug 修复：在线率误按「24h 全天在场」打分
- `gaming/daily_report.py`：在线率期望缺省从「24h × 90%」改为优先取显式 `expectedActiveSec`；缺省改用「本日累计会话时长（activeSec+offlineSec）」，即整段挂机都保持在线即为满分，不再因早上在线 8h 却按全天 19.44h 期望被误扣为低分。

## [v1.7.4] - 2026-10-10

### 移除：游戏 API 403 后失效的 HTTP 直调回退路径
- `scripts/聚合.js`：游戏端拒绝（403）旧的直连 HTTP 读取（`signedGet`/`apiWithTimeout` 拿 `/api/fishing/state`、`/api/party-boats/overview`、`/api/biomes` 等），原「快照失败→API 直调」回退分支已全部失效且会持续撞 403。现**直接移除整条回退**，全面改走游戏 API `getSnapshot()`（零 HTTP 内存快照）。
  - 公会图腾 / 全局 buff / 智力 / 船队加成等（旧逻辑靠 403 的签名 HTTP 补充）改为缺省按 0——它们均为「全局或与地图无关」项，不影响地图间排序；有旧缓存则沿用（`_pbMaxPartyBonus`）。
  - `fetchAllData`：`gameApiReady=false` 时直接抛「游戏 API 未就绪」由轮询重试，绝不再发注定 403 的 HTTP。

### Bug 修复：硬刷新/SPA 水合导致 initGameApi 卡住、面板永不恢复
- `scripts/聚合.js`：此前 `await initGameApi()` 在硬刷新/游戏 SPA 重新水合时可能因 `await gameApi.ready` 迟迟不 resolve，导致 `createUI` 永不执行、面板停在上次遗留的灰色 idle 且永不恢复。现改为先 `createUI()` 渲染面板并启动轮询，同时**不阻塞**地后台 `initGameApi()`。

### Bug 修复：消除 createUI 首检与 initGameApi 的启动竞态
- `scripts/聚合.js`：`createUI` 首检可能早于 `state.gameApi` 赋值，`fetchAllData` 现先做**有界等待**（`gameApiBoot` Promise，超时 15s），再等 `gameApi.getSnapshot()` 就绪，避免首轮因「未就绪」误失败。API 就绪后重排轮询为「游戏 API 可用时的最优间隔」并立即补检一次。

### 改进：自动切换关闭时仍维持巡检
- `scripts/聚合.js`：开关只控制「是否真正切图/开增益/换饵/开船」，**轮询巡检始终运行**（周期刷新地图数据供面板展示，拉取最新前端版本号）。`checkAndSwitch` 在 `autoSwitch=false` 时仅更新数据/计数、记录 `lastCheckStatus` 并贴「仅巡检」原因，不发任何有副作用的动作。切换间隔、页面回到可见、首查照常触发。

## [v1.7.3] - 2026-10-08

### Bug 修复：后台标签页定时器被节流冻结导致长时间不切图
- `scripts/聚合.js`：浏览器会节流/冻结后台标签页的定时器，导致标签页切到后台后选图主循环停摆、长久不切图（休眠期日志全停）。现在监听 `visibilitychange` / `focus` / `pageshow`，**页面重新可见时立即快速补检**一次（`requestCheck({ fast:true })`，自带防并发），唤醒后尽快回到正常选图，避免「很久不切、异常 idle」。

## [v1.7.2] - 2026-10-07

### Bug 修复：达到「市场活动订单数量上限」时不再继续无效挂单
- `scripts/一键市场.js`：批量挂单循环中，当服务端返回「已达到市场活动订单数量上限」时，**立即终止本轮挂单**（`capacityHit` 提前 `break`），避免明知会被拒仍逐条发请求浪费频率预算；完成日志末追加「已达市场活动订单数量上限，提前终止」提示。本地计数/配置失效（含把装备等其它类型单占用的上限）时也能体现。

## [v1.7.1] - 2026-10-06

### Bug 修复：每 5 分钟巡检补开增益前缺少「经验最优图」校验
- `monitor.js`：巡检逻辑此前只在「当前图已有增益」「天气剩余不足 1 份」时才拦；现在在补开前**新增「当前图 = 纯天气倍率最大的船可达最远图（经验最优口径）」校验**，非最优图（如只是雨幕所在的普通图）不浪费增益。该校验与 `handleAutoBoost` 经验优选开增益的空（`findBoostWeatherOptimalBiome`）**口径一致**；取数失败则不拦截（不误拦）。配套把未触发原因 `weather-not-optimal` 记入历史便于排查。

### Bug 修复：赛事图快照兜底路径候选为空时误判赛事图
- `scripts/聚合.js`：`pickCompetition` 快照兜底路径（基于 `biomes[].activeCompetitions`）当候选为空（当前不在任何比赛时间窗）时，此前未判空会继续往下读 `candidates[0].activeCompetitions` 而误判；现 `if (!best) return null`，交由后续优先级（跟随船/经验/优选）正常处理，避免异航/不跟船。

## [v1.7.0] - 2026-10-06

### 新增：非最低价/非最高价挂单默认勾选改为「分档阈值内才勾选」
- `scripts/一键市场.js`：原「非最低价/非最高价挂单扫描后**默认全选**」（一键重挂/下架会连带操作差距过大的单）改为**按差距比例分档默认勾选**：
  - 每条挂单新增 `gapRatio`（`(挂价 − 市场最优价) / 市场最优价`）。
  - 仅当 `gapRatio <= gapThreshold(price)`（沿用已有的分档阈值）时默认勾选；差距超出阈值的不勾选，避免误操作差距过大的挂单。
  - 检查与最高价检测（`_nonMax` / `_nonMin` 两条路径）同步一致。

## [v1.6.0] - 2026-10-06

### 新增：最低价清单「永久忽略」与忽略分组收起
- `scripts/一键市场.js`：非最低价挂单列表支持**永久忽略**（`_permIgnored`，跨会话保存 `savePermIgnored`）、**行内跳转链接**（点鱼名跳到市场查看）、被忽略项统一**归到最下方分组**展示（显示折叠计数），不再与正常挂单混排。
- 忽略/取消忽略、永久忽略/取消永久忽略语义拆开：永久忽略项只显示「取消永久忽略」，不再显示临时忽略入口，避免误导。

### 新增：最低价检测按钮支持「一键下架勾选」
- `scripts/一键市场.js`：`最低价检测` 按钮扫描出非最低价挂单后**自动切换为「一键下架勾选」**（`setCheapMode`），点击批量下架勾选的卖单（只撤单、不重挂，含限流退避重试）；下架完成后按钮自动切回「最低价检测」。
- 原「勾选重挂（按设置挂单）」按钮与逻辑保留（改为 `r1cm-relist` id），重挂成功后从清单移除，不刷日志只更新状态行。

### 改进：扫描/处理进度走独立状态行，日志不再刷屏
- `scripts/一键市场.js`：新增 `r1cm-status` 状态行（列表上方），扫描与重挂/下架过程实时显示进度（N/M、成功/失败/跳过），替代原先逐条 `log` 刷日志流；日志区只在真正需要记录异常/结果时追加。

### 修复：日志 `innerHTML` 整体重绘丢失动态节点
- `scripts/一键市场.js`：`log()` 由 `innerHTML +=` 改为 **`appendChild` 追加单条**，避免整体重写 DOM 时销毁 `r1cm-cheap-region` 等动态追加进日志盒的节点及其事件委托。

### 修复：按钮重挂/下架后保持滚动位置
- `scripts/一键市场.js`：勾选/忽略/下架后不再强制滚动到列表底部，避免用户反复上下拉。

## [v1.5.2] - 2026-10-06

### Bug 修复：装备初始价把纯数字「卖家名」误判为售价
- `scripts/装备初始价显示.js`：市场卡片的**售价提取**由"整卡扫描最大 ≥10万 数字"改为**优先精确定位 footer 内带硬币图标的售价 `<strong>`**（如 `<footer class="market-gear-card-footer"><strong>…coins…100,000,000</strong>`），拿不到 footer 时才回退原扫描逻辑。
- 原因：当卖家名是纯数字（如 `<span class="market-gear-owner">122333</span>`）且 ≥100000 时，原整卡扫描会把它误判为售价，导致初始价 = 122333 − 强化累计 = 巨大负值（如 `-13,563,214`）。
- 附带：回退扫描里也显式排除 `.market-gear-owner`，双重防误判。修复后示例应显示 `+86,314,453`（卖价 1 亿 − 奇异+4 强化累计 13,685,547）。

### Bug 修复：同一装备卡出现两个「初始价」标签、等级波动为 +0
- `scripts/装备初始价显示.js`：市场卡片渲染宿主**不稳定**（`findCardContainer` 可能返回 `.gear-item-heading`/`<footer>` 等子容器，而非最外层 `<article>`），导致：子容器无 `h2.rarity-text` → 强化等级读不到而按 +0 计（footer 出现 `强化累计 0` 绿标）；且不同子容器各自渲染、清理互不作用，同一装备卡上两个标签长期共存。
- 修复：新增 `normalizeCardHost()` 将卡片宿主统一归一化到最外层 `<article>`（`.gear-item`/`.market-trade-gear-card` 等）；`findCardContainer` 与 `renderCard` 均先归一化再用。此后升级等级稳定读取 `h2 > small +N`，且同一张卡只保留一个初始价标签（重渲染会先清掉该卡全部旧标签）。

### Bug 修复：赛后误判「赛事图」导致异航（不跟船）
- `scripts/聚合.js`：`pickCompetition` 的**快照兜底路径**（基于 `biomes[].activeCompetitions`）此前只认「有 activeCompetitions」而**未按每日比赛时间窗过滤**（个人赛 10-11/15-16 点、公会赛 20-21 点，北京）。比赛结束后旧赛事实体仍挂在图快照上 → 深夜还会被误判为「赛事图」；又因 `赛事` 在优先级链中排第一顺位，把 `跟随船/经验/优选` 全部短路，导致玩家的船开到赛事图时而本人却没跟上（异航、不跟船）。
- 修复：兜底路径在选择候选赛事图前，**按每个赛事的 kind 对应比赛时间窗过滤**（`_bjInCompWindow(kind)`，非 guild 一律按 personal 时段判定）。非赛事时段即使快照残留 activeCompetitions 也不再认定该图为赛事图，从而正确落到后续优先级（跟随船等）。精准归属路径本就带时间窗判定，现两路径语义对齐。

### 行为调整：船长/舵手整船选图固定为「赛事 → 官方推荐」
- `scripts/聚合.js`：船长/舵手的**自动开船目标**由「完整优先级链（赛事/经验/优选/官方…）」改为固定两级——**有比赛（个人/公会赛）整船去赛事图；无比赛整船去官方推荐图**；**经验优选/新优选不再作为船长/舵手的整船目标**。
- 官方推荐**不依赖「官方航线」开关（`useOfficialRoute`）**：只要服务端 `routeAssistant.travel()` 给了 `targetBiomeId` 就作为目标（读 `pickOfficialRoute`，其本身不受 useOfficialRoute 限制）。与前述补丁联动：深夜无赛事时 `pickCompetition` 返回 null，天然落到官方推荐。
- 船员行为不变（仍为「赛事 → 跟随船」）；`pickBestIgnoringBoat()` 仍仅用于船员分支的「船图 vs 最优图」加成对比展示，不参与实际移动。

### 调整：赛事进场预热从「提前 5 分钟」改为「提前 2 分钟」
- `scripts/聚合.js`：赛事地图的进场预热由**开始前 5 分钟**缩为**开始前 2 分钟**，两处同步修改——`_bjInCompWindow` 的进入时间窗（聚合.js `w[0] - 2`）与 `getActiveCompetitionTargets` 的「已报名且进行中」判定（`now >= s - 2*60*1000`），避免两路径判定割裂。
- 进场：个人赛 09:58 / 14:58、公会赛 19:58（北京）起判定为赛事时段；**退出仍在比赛结束整点（11/16/21 点）起**，不受影响。
- 说明：如嫌到图缓冲不足，可按需调大（改回 3~5 分钟给切图留缓冲更稳妥）。

### 新增：赛事进/退判定用「服务器时钟校准」（防本地时钟漂移）
- `scripts/聚合.js`：赛事进出场的时刻判定由**纯本地时钟**改为**服务器时间校准后**进行，避免本地时钟漂移导致进/退赛判定偏差。
- 校准源：每轮 `fetchAllData` 已抓取的 `serverTime`（游戏 API 快照 `snapshot.serverTime` 优先，HTTP 直调路径取 `/api/biomes`/`/api/me` 兜底），**零新增请求**。
- 实现：新增 `updateClockDelta()` 在每次抓取时计算偏移 `clockDeltaMs = serverTime − 本地`；判定统一走 `serverNowMs()`（校准值 **5 分钟未刷新则自动回退纯本地时间**，防陈旧偏差）。`getActiveCompetitionTargets` 的 `now` 与 `_bjNowMin` 均已改用校准时间。
- 实测 fast：当时本地与服务器偏差约 −3.2 秒（毫秒级），校准主要应对长时间挂机时本地时钟漂移。
- **扩展弹窗展示**：Reelax 助手 popup「游戏状态」区块新增 **服务器时间 / 本地时间 / 时钟偏移** 三行（偏移量显示毫秒）。数据流：聚合.js `updateClockDelta` 每轮 `window.postMessage({__reelaxClock})` → injector.js 转发 `reelax-clock-status` → monitor.js 写 `m.clock` → popup.js `renderSync` 每 2s 刷新展示；均走既有消息通道，零新增请求。

### 新增：每 5 分钟巡检「当前地图公会增益」
- `monitor.js`：新增**每 5 分钟定时**（`chrome.alarms`，SW 休眠到点也能唤醒，`AUTO_BOOST_POLL_ALARM`）巡检**当前地图是否已开启公会经验增益**；若未开，则为当前地图按**当前天气剩余时长**折算份数补开（`handleAutoBoost` → 份数 `computeAutoBoostUnits(weatherEndsAt)`，只看剩余分钟、不看天气类型）。
- 完全复用现有 `handleAutoBoost` 的整套守卫：已有增益（`already-active`）、同一图 5 分钟冷却（`cooldown`）、献祭进度/距赛检查、份数折算与历史记录，因此不会重复购买已生效的增益。
- 巡检直接读 `refreshCurrentStatus` 每 30s 刷新的 `m.currentStatus`（当前图 `currentBiome` / 增益 `guildBoost` / 天气剩余 `weather.endsAt`），零新增状态接口。与既有「聚合选图通知驱动」开增益共存，互为兜底。

### 新增：弹窗「自动开增益」面板的公会增益监测
- `monitor.js`：每 5 分钟巡检**当前地图**是否已开启公会经验增益（`AUTO_BOOST_POLL_ALARM` + `pollCurrentMapAutoBoost`），未开则按当前天气剩余折算份数补开；完全复用 `handleAutoBoost` 的守卫（已有增益/冷却/献祭/距赛检查），不重复购买。每轮结果（含"已存在不购买"等）都 `recordAutoBoost` 写入历史并经 `__monitorStatus.autoBoost` 暴露。
- `popup.js` + `popup.html`：弹窗「监控 → 自动开增益」面板：
  - **「公会增益监测倒计时」**行（`#ab-poll-countdown`）显示距下次每 5 分钟巡检的剩余 `HH:MM:SS`（`fmtCountdown`，读 `m.autoBoostPollNextAt`）。
  - **「历史(最近10条)」**框输出每次监测结果（时间 + 动作 + 地图，含"已存在不购买"等），由 `refreshBoostResultUI()` 每 1 秒刷新（读 `m.autoBoostHistory`）。
  - 「公会增益」行保留秒级剩余倒计时（`🕒 剩 HH:MM:SS`）。

## [v1.5.1] - 2026-09-30

### Bug 修复
- `scripts/一键市场.js`：修复「按建议价一键重挂选中」按钮/可议价复选在列表重建后点击无效的问题。改为在常驻容器（`r1cm-log` / `rlb-list`）上**事件委托**捕获点击与变化，彻底规避 `el(btnId)` 取到旧节点、渲染后事件未绑定导致的按钮点不动。

## [v1.5.0] - 2026-09-30

### 新增：赛后加点退避重试
- `monitor.js`：公会赛 / 个人赛**赛后加点**由「单次执行失败即丢弃」改为**退避重试调度**（`runCompEndAttempt` / `fireCompEndRetry`）：
  - 最多尝试 **5 次**，间隔 30s → 1min → 2min → 4min（递增），执行期间被其它重置占用也按失败计后再退避重试。
  - 重试期间防重复：同一比赛 kind 已有进行中的重试任务则忽略；新比赛开始自动重置旧退避任务。
  - 连续失败 5 次后放弃，并通过 webhook 告警（含剩余未分配点数与末次失败原因）。
  - 成功或放弃后正确写入 `_compEndSig`，避免重复触发。

## [v1.4.1] - 2026-09-30

### 插件版本对齐
- `manifest.json` 版本从 `1.0.0` 对齐到 **`1.4.1`**：使 Chrome 扩展显示的版本号与发布 tag 保持一致。此前本地插件一直显示 1.0.0 是版本号未随历次发布同步导致。
- 约定：**每次发布 tag 时 `manifest.json` 的 `version` 与 tag 版本号同步递增**。

## [v1.4.0] - 2026-09-30

### 更新：一键市场（挂单/最低价侧）
- `scripts/一键市场.js`：
  - 新增**单鱼挂牌价下限门槛**（`minPrice`，与「不限制」开关联动，勾选不限制则输入框置灰视为 0）：挂单价低于门槛则跳过该鱼挂单，且**先算价、满足门槛才动旧单**，不再为跳过的鱼白白下架旧单。
  - 挂单流程重构：先拉盘口算出挂单价并核对门槛与活动挂单上限，再下架旧单 → 合并数量统一重挂；下架/挂单命中限流时**自动退避 5 秒重试一次**（新增 `isRateLimited` / `backoffIfRateLimited`）。
  - 「最低价检测 + 一键下架」改为**「最低价检测 + 勾选重挂」**：检测后列出非最低价挂单（默认全选，逐行复选框 + 忽略开关），勾选后点「勾选重挂（按设置挂单）」按设置价统一重挂，低于门槛自动跳过；失败/跳过/忽略的处理项保留显示并可继续处理，全部处理完才复位。
  - 落盘配置新增 `minPrice` / `minPriceLimit`，面板重开自动恢复；挂单区与捡漏区块分离（独立 `#r1cm-cheap-region`），不再清空状态日志。

## [v1.3.0] - 2026-09-30

### 更新：一键市场「专精鱼」筛选与下架/重挂可靠性
- `scripts/一键市场.js`：
  - 捡漏列表「仅拉取专精鱼」改为**视图层筛选**，勾选/取消无需重新扫描，直接在已拉取的单子中筛/放回专精鱼；空结果时给出明确提示。
  - 专精数据获取失败不再缓存空集合（避免持续 5 分钟把专精鱼误判为「无」，进而误报），失败时返回 `null` 并提示重试；有旧缓存则沿用。
  - 非最高价求购单的「下架 / 重挂」：**仅成功处理的条目才从待处理列表移除**；失败、忽略、未勾选的处理项保留显示并可继续逐条处理；全部处理完才切回「最高价检测」。
  - 下架失败自动取消勾选并保留显示，避免误重试。

### 数据（不再入库）
- `data/*.json`（`daily_raw.json`、`daily_report.json`）为运行期采集/生成的游戏数据，移出 git 版本控制并加入 `.gitignore`，不再进入发布 zip（避免随游戏运行而持续变动、也不带玩家昵称/公会等动态信息）。

## [v1.2.0] - 2026-09-30

### 新增：CI 自动打包发布
- 新增 GitHub Actions workflow（`.github/workflows/release.yml`）：push `v*` tag 时自动把源码打成 `reelax-script-dev-<tag>.zip` 并上传为 GitHub Release 资产，自动生成 release notes。
- zip 排除 `.git`、`__pycache__`、`login_credentials.js`（运行期敏感凭据）、临时/数据库文件。

### 说明
- 之前 v1.1.0 的源码 zip 由 GitHub 内建 tag 归档自动生成；自此版本起由 Actions 自定义打包发布，便于控制内容、排除敏感与临时文件。

## [v1.1.0] - 2026-09-30

### 更新
- **README 重写**：更新为 Chrome/Edge Manifest V3 版说明，替换原 Firefox 版文档。补充功能清单（自动切图+补满、自动出售、自动加点/加专精、保底监控、自动开公会增益、掉线/登录失效监控、一键市场含可议价重挂、日报采集、行情 SSE 采集）、Python 桥用法、文件结构、安装（`chrome://extensions` 加载已解压扩展）、配置说明与深入文档指引。

### 数据
- `data/daily_raw.json`：更新当日运行数据（`activeSec`、保底进度 `pity` 等）。

### 安全 / 隐私清理
- `devtools/test_admin_login.py`：将爆破测试中的**真实第三方账号**脱敏为占位符 `admin@REDACTED.example`，并标注禁止对他人账号执行。
- `docs/security-report.md`：将「已知管理员邮箱」真实邮箱打码为 `admin@REDACTED.example`（已脱敏）。
- `run.sh`：用法示例中的示例邮箱/密码改为通用占位 `you@example.com / yourpass`。

## [v1.0.0] - 2026-09-30

首次发布。将本地 Reelax 钓鱼游戏脚本开发技能（reelax-script-dev）完整上传至 GitHub，覆盖原占位初始提交。

### 新增
- 浏览器扩展主体：`manifest.json`、`background.js`、`injector.js`、`bridge.js`、`monitor.js`、`api.js`、`domclick.js`、`popup.html/js`、`options.html/js`、`chrome-polyfill.js`
- 注入脚本库（`scripts/`）：自动补满次数、自动加点、自动登录、自动出售库存、聚合、以物易物价格、日报采集、保底显示、装备初始价显示、装备属性占比、一键市场等
- Python API 封装（`api/`）：`fish_economy.py`、`gear_advisor.py`、`history_economy.py`、`parse_apis.py` 及接口文档
- DevTools 工具集（`devtools/`）：请求签名、探测脚本、脚本桥（`ws_bridge.py`）、行情大屏、爬取与提取工具、安全测试脚本
- 市场模块（`market/`）：情景扫描、挂单执行、价格与装备告警、以物易物扫描、量化交易框架文档
- 游戏自动化脚本（`gaming/`）：每日报告、开箱、装备/精通商店、状态检查及 PLAYBOOK
- 文档：`SKILL.md`、`README.md`、`CONTEXT.md`、`UpdateCheck.md`、安全报告（`docs/`）
- 资源配置：`.gitignore`（忽略 `__pycache__`、生成凭据、数据库等）、`run.sh`、`LICENSE`（MIT）
