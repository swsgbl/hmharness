/**
 * @hmharness/agent - i18n
 * UI-chrome strings for both frontends (cli, web), keyed and bilingual.
 * Locale comes from HmhConfig.locale (default zh). Tool descriptions and
 * model output stay as-is: models answer in the user's language already.
 */
export type Locale = 'zh' | 'en';

export interface Strings {
  // REPL / banner
  replHint: string;
  sessionFooter: (id: string, turns: number, toolUses: number) => string;
  // approval gate
  approvalPrompt: (name: string, brief: string) => string;
  approvalDeniedNoTty: (name: string, brief: string) => string;
  approvalLabel: (name: string, granted: boolean) => string;
  // skills / bench / evolve
  active: string;
  drafts: string;
  none: string;
  pass: string;
  fail: string;
  promoted: string;
  rejected: string;
  errorLabel: string;
  /** an evolution proposal that names no failure mode a skill may be judged by: not benched */
  held: string;
  /** one that found the canary slot for its failure mode taken */
  deferred: string;
  evolveCycle: (model: string, n: number) => string;
  nextCycleIn: (min: number) => string;
  // the setting of a part the cycle applied, taken back (hmh evolve --undo-part)
  /** taken back: the number that was moved, the setting now in force, and the one it replaces */
  partUndone: (key: string, to: number, now: string, was: string) => string;
  /** not taken back, and why: nothing was ever applied; the newest was already taken back; the setting in force was changed since by hand */
  partUndoNone: string;
  partUndoTwice: (at: string) => string;
  partUndoChanged: (inForce: string, applied: string) => string;
  /** the label of the line that says it was taken back */
  undone: string;
  /** a setting with no number of its own */
  partDefaults: string;
  // the reading of a harness part on a scripted session (hmh bench --skeleton=…)
  /** the title of a reading: the part, and that no real model was called */
  skeletonTitle: (part: string) => string;
  /** a session a proposal may be tuned on */
  skeletonSessionTuning: (name: string, turns: number, facts: number, budget: string) => string;
  /** a session that only judges; the last argument is the names of the sessions a proposal may be tuned on */
  skeletonSessionHeldOut: (name: string, turns: number, facts: number, budget: string, tuneOn: readonly string[]) => string;
  /** one row: its name, what each probe found, the totals, what the run cost and what summaries it asked for */
  skeletonRow: (name: string, probes: string, right: number, asked: number, requests: number, largest: string, digests: number, handoffs: number, note: string) => string;
  /** said of the row whose summariser answers nothing */
  skeletonSummariserNothing: string;
  /** said of a row whose run a valve stopped before its last probe */
  skeletonStopped: (reason: string) => string;
  /** the control did not read in full: the instrument is broken */
  skeletonControlBroken: string;
  skeletonNotExercised: (row: string) => string;
  skeletonMisread: (calls: number) => string;
  skeletonValid: string;
  skeletonInvalid: string;
  skeletonUnknownPart: (part: string) => string;
  // web page
  webTitle: string;
  idle: string;
  running: string;
  modeYolo: string;
  modeAutoShort: string;
  send: string;
  approve: string;
  deny: string;
  approvalRequest: string;
  skillsHeading: string;
  sessionsHeading: string;
  insightsHeading: string;
  evolutionHeading: string;
  inputPlaceholder: string;
  done: (turns: number, toolUses: number, session: string) => string;
  sessionEnd: (id: string) => string;
  freshBelow: string;
  noCycles: string;
  alreadyRunning: string;
  viewingNote: string;
  // fullscreen TUI
  tuiNeedsTty: string;
  tuiWelcome: (model: string) => string;
  /** queue circuit breaker (TUI): a permanent provider auth/balance error
   *  (HTTP 401/402/403) holds the remaining queue instead of draining it */
  tuiQueueHeld: (waiting: number) => string;
  /** crash-recall notice (TUI startup): the previous process died with a
   *  task in flight or tasks queued; the rollout audit survives in /resume */
  tuiPendingNote: (task: string, queued: number) => string;
  tuiApproval: string;
  tuiApprove: string;
  tuiDeny: string;
  tuiApprovalHint: string;
  tuiHints: string;
  /** idle-box hints while a task runs (TUI): stop affordance + queue depth */
  tuiBusyHints: (queued: number) => string;
  /** live label while the model thinks (TUI) */
  thinking: string;
  /** final label after thinking folds away (TUI) */
  thought: string;
  /** busy spinner text, shown in the input-box status line (TUI) */
  tuiRunning: string;
  /** M2: Ctrl+T full-transcript overlay title (B5) */
  tuiTranscript: string;
  /** M2: Ctrl+R history-search modal (B4) */
  histSearchTitle: string;
  histSearchNone: string;
  histSearchHint: string;
  /** M2: @-file palette hint (B2) */
  atPalHint: string;
  /** M2: transcript-overlay / pager footer hint (B5/B9) */
  overlayHint: string;
  /** M2: Esc-Esc fork-edit armed hint (T13) */
  forkArmed: string;
  /* --- M4 P1 command family (B7) --- */
  cmdCompact: string;
  cmdDiff: string;
  cmdNew: string;
  cmdNewDone: string;
  cmdFork: string;
  cmdCopy: string;
  cmdExport: string;
  cmdMouseRemoved: string;
  cmdCopied: string;
  cmdPlan: string;
  cmdPlanOn: string;
  cmdPlanOff: string;
  cmdGoal: string;
  cmdGoalCleared: string;
  cmdUsage: string;
  cmdStatusline: string;
  cmdKeymap: string;
  cmdRemote: string;
  cmdCognitive: string;
  cmdReview: string;
  /* --- TUI slash-command feedback (previously hardcoded Chinese) --- */
  cmdModelHint: string;
  /** palette footer key hint: how to drive the slash/model picker (TUI) */
  panelHint: string;
  cmdModelPreset: (name: string, envVar: string) => string;
  /* --- /config modal (TUI one-stop provider/key editor, 2026-10-24) --- */
  cmdConfig: string;
  cfgTitle: string;
  cfgListHint: string;
  cfgNewRow: string;
  cfgColUse: string;
  cfgFieldName: string;
  cfgFieldBaseUrl: string;
  cfgFieldModel: string;
  cfgFieldKey: string;
  cfgFormHint: string;
  cfgKeyNote: string;
  cfgSavedOk: string;
  cfgSavedIsCurrent: string;
  cfgBackRow: string;
  cfgSaveRow: string;
  cmdProvidersListed: string;
  /** tail hint after a bare /providers listing (TUI) */
  cmdProvidersScanHint: string;
  /** streaming label in front of reasoning output (REPL one-shot) */
  thinkingLabel: string;
  cmdProvidersNone: string;
  cmdProvidersAdded: (n: number, names: string) => string;
  tuiScrolled: string;
  tuiWebHint: string;
  updateHint: (latest: string) => string;
  cmdResume: string;
  cmdResumeNone: string;
  cmdResumeNotFound: (p: string) => string;
  cmdResumeLoaded: (n: number) => string;
  /** banner shown when /resume actually loads a transcript into the TUI */
  cmdResuming: (id: string, total: number, hidden: number) => string;
  /** why tools-required cases are skipped inside /evolve (TUI runs a lite loop) */
  cmdEvolveHint: string;
  /** Codex-style resume picker (v0.8.2 transplant) */
  pickerTitle: string;
  pickerHint1: string;
  pickerHint2: string;
  pickerEmpty: string;
  pickerNoMatch: string;
  pickerLoading: string;
  pickerMore: string;
  pickerPreviewNone: string;
  pickerLabelFilter: string;
  pickerLabelSort: string;
  pickerValCwd: string;
  pickerValAll: string;
  pickerValUpdated: string;
  pickerValCreated: string;
  pickerPos: (pos: number, total: number, pct: string) => string;
  tuiRadarScanning: string;
  opsRadarLine: (n: number, time: string) => string;
  opsRadarNone: string;
  opsWatchingLabel: string;
  opsHint: string;
  tuiLongOutputHint: (tool: string, lines: number) => string;
  tuiUserFolded: (hidden: number) => string;
  /** update briefing trio (T27-v2): start line, completion line, first-launch note */
  tuiUpdating: (v: string) => string;
  tuiUpdated: (v: string) => string;
  tuiBriefing: (v: string, note: string) => string;
  tuiAutoUpdateFailed: (why: string) => string;
  tuiEvolveDone: (proposals: number, insights: number, notes: number) => string;
  tuiPassRate: (pct: string) => string;
  tuiStatus: (locale: string, skills: number, model: string) => string;
  tuiSkills: string;
  /** persistent header badge for the current approval mode (2026-09-25:
   *  users must SEE which mode is running, not guess) */
  modeAsk: string;
  modePlan: string;
  cmdHelp: string;
  /** REPL feedback for a slash command that does not exist */
  unknownCommand: (line: string) => string;
  /** REPL /clear confirmation */
  cmdClearDone: string;
  cmdTools: string;
  cmdSkills: string;
  cmdModel: string;
  cmdLang: string;
  langSwitched: (locale: string) => string;
  cmdYolo: string;
  yoloOn: string;
  yoloOff: string;
  cmdProviders: string;
  cmdOps: string;
  cmdOpsScan: string;
  cmdOpsBrief: string;
  opsNoBrief: string;
  cmdBench: string;
  cmdEvolve: string;
  cmdMcp: string;
  cmdStatus: string;
  cmdClear: string;
  cmdWeb: string;
  cmdExit: string;
  helpAlias: string;
  // web service daemon (start/stop/status)
  webStarted: (port: number, log: string) => string;
  webStopped: string;
  webNotRunning: string;
  webRunning: (pid: number, port: number) => string;
  tuiWebLinked: (port: number) => string;
  /** the evolution daemon rides with the web one: `web stop` stops it, `web status` reports it */
  evoStopped: string;
  evoRunning: (pid: number) => string;
  evoNotRunning: string;
}

const zh: Strings = {
  replHint: '输入任务,/exit 退出',
  sessionFooter: (id, turns, uses) => `(会话 ${id} · ${turns} 轮 · ${uses} 次工具调用)`,
  approvalPrompt: (name, brief) => `  [审批] ${name} ${brief} — 执行吗? [y/N] `,
  approvalDeniedNoTty: (name, brief) => `  [审批] ${name} ${brief} — 已拒绝(非交互环境;用 --yes 允许)`,
  approvalLabel: (name, granted) => `  [审批 ${name}: ${granted ? '已批准' : '已拒绝'}]`,
  active: 'active',
  drafts: 'drafts',
  none: '(无)',
  pass: '通过',
  fail: '失败',
  promoted: '已晋升',
  rejected: '已拒绝',
  errorLabel: '错误',
  held: '未评测',
  deferred: '候位',
  evolveCycle: (model, n) => `evolve · 模型 ${model} · 第 ${n} 轮`,
  partUndone: (key, to, now, was) => `上下文管理的设置已撤回:${key} 不再是 ${to};现在是 ${now}(撤回前是 ${was})`,
  partUndoNone: '上下文管理的设置没有撤回:这个 home 还没有落地过任何一件的设置',
  partUndoTwice: (at) => `上下文管理的设置没有撤回:${at} 落地的那一回已经撤回过了`,
  partUndoChanged: (inForce, applied) => `上下文管理的设置没有撤回:现在用的是 ${inForce},不是上回落地的 ${applied} —— 中间被改过,保持不动`,
  undone: '已撤回',
  partDefaults: '缺省设置',
  nextCycleIn: (min) => `下一轮将在 ${min} 分钟后( Ctrl-C 停止)`,
  skeletonTitle: (part) => `骨架读数 · ${part} —— 没有调用真实模型;读的是代码与这一件的设置`,
  skeletonSessionTuning: (name, turns, facts, budget) => `会话 ${name}:${turns} 轮、${facts} 条要记住的事实、预算 ${budget} 字 —— 调参可以用它`,
  skeletonSessionHeldOut: (name, turns, facts, budget, tuneOn) => `会话 ${name}:${turns} 轮、${facts} 条要记住的事实、预算 ${budget} 字 —— 留出:只用来验收,调参只用 ${tuneOn.join(' 和 ')}`,
  skeletonRow: (name, probes, right, asked, requests, largest, digests, handoffs, note) => `  ${name.padEnd(8)} 对 ${right} / 被问 ${asked}(${probes});请求 ${requests} 次,最大 ${largest} 字;摘要 ${digests} 次、交接 ${handoffs} 次${note}`,
  skeletonSummariserNothing: '(摘要器答空,只剩裁剪)',
  skeletonStopped: (reason) => `(运行停在 ${reason},没到最后一个探针 —— 不是一整段的读数)`,
  skeletonControlBroken: '  对照没有读满 —— 仪器自己坏了,这一段不算读数',
  skeletonNotExercised: (row) => `${row}:预算一次都没够着,裁剪没有发生 —— 这段会话量不到它`,
  skeletonMisread: (calls) => `有 ${calls} 次旁路调用既不是交接也不是摘要 —— 仪器认不出它看到了什么`,
  skeletonValid: '读数成立:每一段的对照都读满,没有认不出的请求,每一行都被量到。',
  skeletonInvalid: '读数不成立(见上面几行)。',
  skeletonUnknownPart: (part) => `没有叫 ${part} 的件;现在能读的是 context.management`,
  webTitle: 'hmh web',
  idle: '空闲',
  running: '运行中…',
  modeYolo: '🔥 YOLO(全自动)',
  modeAutoShort: '自动',
  send: '运行',
  approve: '批准',
  deny: '拒绝',
  approvalRequest: '审批请求:',
  skillsHeading: '技能库',
  sessionsHeading: '最近会话',
  insightsHeading: '近期洞察',
  evolutionHeading: '进化记录',
  inputPlaceholder: '给 hmh 一个任务… (Enter 发送, Shift+Enter 换行)',
  done: (turns, uses, session) => `(完成 · ${turns} 轮 · ${uses} 次工具调用 · 会话 ${session})`,
  sessionEnd: (id) => `--- 会话结束: ${id} ---`,
  freshBelow: '--- (以下新任务将开始全新对话) ---',
  noCycles: '(尚无进化轮次)',
  alreadyRunning: '已有一个任务在运行',
  viewingNote: '正在查看历史会话',
  tuiNeedsTty: 'hmh tui 需要交互终端(raw mode)。非交互环境请用:hmh "任务"(一次性)或 hmh web(浏览器)。',
  tuiWelcome: (model) => `hmh tui · ${model} · 输入 / 查看命令 · 直接输入任务回车运行`,
  tuiQueueHeld: (waiting) => `⛔ 厂商认证/余额错误(HTTP 401/402/403)——队列暂停，保留 ${waiting} 个任务未执行。修复密钥/余额或 /model 换路由后重新提交即可。`,
  tuiPendingNote: (task, queued) => `⟲ 上次异常退出时有未完成任务: "${task}"${queued > 0 ? `（另有 ${queued} 个排队）` : ''}。对话审计可用 /resume 续接；重发可直接输入该任务。`,
  tuiApproval: '⚠ 审批',
  tuiApprove: '批准',
  tuiDeny: '拒绝',
  tuiApprovalHint: 'enter/y 批准 · esc/n 拒绝',
  tuiHints: 'enter 发送 · Esc 中断/清空 · Ctrl+Enter 注入 · Ctrl+R 历史搜索 · Ctrl+T 转录 · ^P/^N 历史 · esc 清空 · ^C 退出 · /help',
  tuiBusyHints: (queued) => `运行中 · Esc=停止 · 输入=排队(${queued}) · Ctrl+Enter=注入 · /help`,
  thinking: '思考中',
  thought: '已完成思考',
  tuiRunning: '运行中…',
  tuiTranscript: '完整转录(含工具输出)',
  histSearchTitle: '历史搜索',
  histSearchNone: '(无匹配)',
  histSearchHint: '↑↓ 选择 · Enter 采用 · Esc 取消',
  atPalHint: '↑↓ 选择 · Enter 插入路径 · Esc 取消',
  overlayHint: '↑↓/PgUp/PgDn 滚动 · g/G 首尾 · q/Esc 返回',
  forkArmed: '再按 Esc:编辑上一条并 fork',
  cmdCompact: '压缩上下文并报告释放量',
  cmdDiff: '工作区 git diff(含未跟踪文件)的 pager 查看',
  cmdNew: '新会话(清转录,开新 rollout)',
  cmdNewDone: '✓ 新会话开始(旧转录可用 Ctrl+T 回看)',
  cmdFork: 'fork 当前会话为新线程(继承全部上下文)',
  cmdCopy: '复制最后一条 AI 输出到剪贴板',
  cmdExport: '一键导出整个会话为 Markdown 文件（~/.hmharness/exports/）',
  cmdMouseRemoved: '🖱 鼠标方案已永久固定：滚轮滚动由终端原生翻译（?1007），划选复制始终原生——无需任何开关',
  cmdCopied: '✓ 已复制最后一条 AI 输出',
  cmdPlan: '计划模式开关(先出计划待确认再执行)',
  cmdPlanOn: '🔥 计划模式:先出计划,确认后才执行',
  cmdPlanOff: '计划模式关闭',
  cmdGoal: '设置/查看/清除会话目标(/goal <text>|clear)',
  cmdGoalCleared: '目标已清除',
  cmdUsage: '本次会话 token 用量与上下文占用',
  cmdStatusline: '自定义底栏字段(/statusline "{model} · {cwd}")',
  cmdKeymap: '查看/重映射动作键(/keymap <action>=<key>)',
  cmdRemote: '手机配对二维码/远程连接(/remote lan|wan)',
  cmdCognitive: '认知子系统状态面板(/cognitive)',
  cmdReview: '一键发起「审查当前工作树」任务',
  cmdModelHint: '切换 chat 路由: /model <name>',
  panelHint: '↑↓/滚轮/点击 选择 · Enter 确认 · Esc 关闭',
  cmdModelPreset: (name, envVar) => `${name} 尚未配置 — 设置 ${envVar} 后运行 /providers scan 添加`,
  cmdConfig: '配置 API 密钥 / 模型（可视化编辑）',
  cfgTitle: '配置 · Providers',
  cfgListHint: '↑↓ 选择 · Enter 编辑 · Esc 关闭 · 鼠标点击行直达',
  cfgNewRow: '+ 新增 provider…',
  cfgColUse: '用途',
  cfgFieldName: '名称',
  cfgFieldBaseUrl: '地址',
  cfgFieldModel: '模型',
  cfgFieldKey: 'API 密钥',
  cfgFormHint: 'Enter 下一项（末项=保存） · Esc 返回 · 点击行跳转',
  cfgKeyNote: '留空 = 保留已存密钥；输入新值 = 覆盖',
  cfgSavedOk: '✓ 已保存',
  cfgSavedIsCurrent: '已设为当前模型，直接发消息即可',
  cfgBackRow: '← 返回列表',
  cfgSaveRow: '✓ 保存并返回',
  cmdProvidersListed: '未探测到新的本地厂商(环境变量/opencode 配置)',
  cmdProvidersScanHint: '/providers scan 将它们写入配置',
  thinkingLabel: '[思考中] ',
  cmdProvidersNone: '未探测到新的厂商;已配置: ',
  cmdProvidersAdded: (n, names) => `已添加 ${n} 个厂商: ${names} — /model <name> 启用`,
  tuiScrolled: '↑ 已上滚 · PgDn/End/滚轮 回底',
  tuiWebHint: '浏览器界面: 在另一个终端运行 hmh web --port=7788',
  updateHint: (latest) => `新版本 ${latest} 可用: npm i -g @hmharness/cli 更新`,
  cmdResume: '恢复历史会话(/resume 打开选择器,↑↓ 选择,Enter 载入;输入即过滤)',
  cmdResumeNone: '还没有历史会话',
  cmdResumeNotFound: (p) => `没有匹配 "${p}" 的会话`,
  cmdResumeLoaded: (n) => `已恢复会话(${n} 条消息),直接输入内容继续对话`,
  cmdResuming: (id, total, hidden) => '--- 已恢复会话 ' + id + ' · ' + total + ' 条消息'
    + (hidden > 0 ? '(前 ' + hidden + ' 条保留在上下文中,未显示)' : '') + ' ---',
  cmdEvolveHint: '(TUI 内跳过;运行 hmh evolve 执行完整循环)',
  pickerTitle: '恢复会话',
  pickerHint1: 'Enter 恢复 · ↑↓ 浏览 · Tab 切筛选/排序 · ←→ 调整',
  pickerHint2: 'Esc 关闭 · 输入即过滤(标题/id/目录/分支)',
  pickerEmpty: '还没有会话',
  pickerNoMatch: '没有匹配的会话',
  pickerLoading: '正在加载会话…',
  pickerMore: '↓ 加载更多…',
  pickerPreviewNone: '(无消息)',
  pickerLabelFilter: '筛选',
  pickerLabelSort: '排序',
  pickerValCwd: '当前目录',
  pickerValAll: '全部',
  pickerValUpdated: '最近更新',
  pickerValCreated: '创建时间',
  pickerPos: (pos, total, pct) => ` ${pos} / ${total} · ${pct}% `,
  tuiRadarScanning: '雷达扫描中…',
  opsRadarLine: (n, time) => `生态雷达:已扫描 ${n} 次,最近一次 ${time}`,
  opsRadarNone: '生态雷达:还没有扫描记录——输入 /ops scan 立即扫描上游',
  opsWatchingLabel: '监控来源:',
  opsHint: '更多操作:/ops scan 立即扫描并生成今日简报 · /ops brief 查看最近简报',
  tuiLongOutputHint: (tool, lines) => `⎿ ${tool} 输出 ${lines} 行(已折叠) · 按 z 展开最后一条 · Ctrl+T 看全文`,
  tuiUserFolded: (hidden) => `(…还有 ${hidden} 行已折叠 · Ctrl+T 看全文)`,
  tuiUpdating: (v) => `⤴ 发现新版本 ${v}，后台更新中（不打扰当前会话，新版本下次启动生效）`,
  tuiUpdated: (v) => `✓ 已更新到 ${v} · 重启 hmh 后生效`,
  tuiBriefing: (v, note) => `📋 本次更新 ${v}：${note}`,
  tuiAutoUpdateFailed: (why) => `⤴ 自动更新未能开始(${why})，下次再试;或手动: npm i -g @hmharness/cli@latest`,
  tuiEvolveDone: (p, i, n) => `evolve 完成: ${p} 提案 · 洞察 ${i} · 记忆 ${n}`,
  tuiPassRate: (pct) => `pass rate: ${pct}`,
  tuiStatus: (locale, skills, model) => `${locale} · ${skills} 技能 · ${model}`,
  tuiSkills: '技能',
  modeAsk: '逐条审批',
  modePlan: '先计划',
  cmdHelp: '命令帮助',
  unknownCommand: (l) => `未知命令: ${l} (/help 查看全部)`,
  cmdClearDone: '✓ 对话已清空,下一条任务从全新上下文开始',
  cmdTools: '已注册工具(gated 标记)',
  cmdSkills: '技能库(启用 + 草稿)',
  cmdModel: '切换模型路由(输入 /model 回车打开选择面板)',
  cmdLang: '切换界面语言(/lang zh|en,省略则在中文/English 间切换)',
  langSwitched: (l) => `界面语言 → ${l === 'zh' ? '中文' : 'English'}`,
  cmdYolo: '切换全自动 YOLO(/yolo on|off;危险命令仍硬拒)',
  yoloOn: '🔥 YOLO 已开启:后续任务全自动,不再弹审批(破坏性命令仍硬拒)',
  yoloOff: '🔒 已回到审批询问模式',
  cmdProviders: '探测本地密钥并自动添加厂商(/providers scan)',
  cmdOps: '运维看板状态',
  cmdOpsScan: '扫描生态雷达并生成简报',
  cmdOpsBrief: '查看最近一次生态简报',
  opsNoBrief: '还没有简报——先运行 /ops scan 生成今日简报',
  cmdBench: '快速基准(非 loop 用例)',
  cmdEvolve: '运行一轮自进化循环',
  cmdMcp: '已配置 MCP 服务器',
  cmdStatus: '刷新状态',
  cmdClear: '清空转录',
  cmdWeb: '提示启动浏览器界面',
  cmdExit: '退出',
  helpAlias: '? 同义',
  webStarted: (port, log) => `hmh web 已后台启动 → http://127.0.0.1:${port}\n日志 ${log}\n状态 hmh web status · 停止 hmh web stop`,
  webStopped: 'hmh web 已停止',
  webNotRunning: 'hmh web 未在运行',
  webRunning: (pid, port) => `hmh web 运行中 (pid ${pid}) → http://127.0.0.1:${port}`,
  tuiWebLinked: (port) => `网页端已就绪 → http://127.0.0.1:${port}（本对话可在浏览器继续;hmh web stop 停止）`,
  evoStopped: '后台进化守护已停止(hmh web start 会重新拉起)',
  evoRunning: (pid) => `后台进化守护运行中 (pid ${pid}) · hmh web stop 一并停止`,
  evoNotRunning: '后台进化守护未在运行',
};

const en: Strings = {
  replHint: 'type a task, or /exit to quit',
  sessionFooter: (id, turns, uses) => `(session ${id} · ${turns} turns · ${uses} tool uses)`,
  approvalPrompt: (name, brief) => `  [approval] ${name} ${brief} — run it? [y/N] `,
  approvalDeniedNoTty: (name, brief) => `  [approval] ${name} ${brief} — denied (no TTY; use --yes to allow)`,
  approvalLabel: (name, granted) => `  [approval ${name}: ${granted ? 'granted' : 'DENIED'}]`,
  active: 'active',
  drafts: 'drafts',
  none: '(none)',
  pass: 'PASS',
  fail: 'FAIL',
  promoted: 'PROMOTED',
  rejected: 'REJECTED',
  errorLabel: 'ERROR',
  held: 'HELD',
  deferred: 'DEFERRED',
  evolveCycle: (model, n) => `evolve · model ${model} · cycle ${n}`,
  partUndone: (key, to, now, was) => `context management setting taken back: ${key} is no longer ${to}; now ${now} (it was ${was})`,
  partUndoNone: 'context management setting not taken back: no setting of a part was ever applied here',
  partUndoTwice: (at) => `context management setting not taken back: the one applied at ${at} was already taken back`,
  partUndoChanged: (inForce, applied) => `context management setting not taken back: the setting in force is ${inForce}, not the one applied last (${applied}) - it was changed since, and is left alone`,
  undone: 'UNDONE',
  partDefaults: 'the defaults',
  nextCycleIn: (min) => `next cycle in ${min} min (Ctrl-C to stop)`,
  skeletonTitle: (part) => `skeleton reading · ${part} - no real model was called; what is read is the code and this part's settings`,
  skeletonSessionTuning: (name, turns, facts, budget) => `session ${name}: ${turns} turns, ${facts} facts to keep, budget ${budget} chars - a proposal may be tuned on it`,
  skeletonSessionHeldOut: (name, turns, facts, budget, tuneOn) => `session ${name}: ${turns} turns, ${facts} facts to keep, budget ${budget} chars - HELD OUT: it only judges; tune on ${tuneOn.join(' and ')}`,
  skeletonRow: (name, probes, right, asked, requests, largest, digests, handoffs, note) => `  ${name.padEnd(8)} right ${right} of ${asked} asked (${probes}); ${requests} requests, the largest ${largest} chars; ${digests} digest calls, ${handoffs} handoff calls${note}`,
  skeletonSummariserNothing: ' (the summariser answers nothing: the prune alone)',
  skeletonStopped: (reason) => ` (the run stopped at ${reason}, before its last probe - not the reading of a whole session)`,
  skeletonControlBroken: '  the control did not read in full - the instrument itself is broken, and this session is no reading',
  skeletonNotExercised: (row) => `${row}: the budget was never reached, nothing was pruned - this session cannot read it`,
  skeletonMisread: (calls) => `${calls} side call(s) that were neither a handoff nor a digest - the instrument could not name what it was shown`,
  skeletonValid: 'the reading stands: every control read in full, no call went unnamed, every row was reached.',
  skeletonInvalid: 'the reading does not stand (see the lines above).',
  skeletonUnknownPart: (part) => `there is no part named ${part}; the one that can be read is context.management`,
  webTitle: 'hmh web',
  idle: 'idle',
  running: 'running…',
  modeYolo: '🔥 YOLO (hands-free)',
  modeAutoShort: 'auto',
  send: 'Run',
  approve: 'Approve',
  deny: 'Deny',
  approvalRequest: 'Approval request:',
  skillsHeading: 'skills',
  sessionsHeading: 'recent sessions',
  insightsHeading: 'insights',
  evolutionHeading: 'evolution',
  inputPlaceholder: 'give hmh a task… (Enter to send, Shift+Enter for newline)',
  done: (turns, uses, session) => `(done · ${turns} turns · ${uses} tool uses · session ${session})`,
  sessionEnd: (id) => `--- end of session ${id} ---`,
  freshBelow: '--- (new tasks below start a fresh conversation) ---',
  noCycles: '(no cycles yet)',
  alreadyRunning: 'a task is already running',
  viewingNote: 'viewing a past session',
  tuiNeedsTty: 'hmh tui needs an interactive terminal (raw mode). Non-interactive: use hmh "task" (one-shot) or hmh web (browser).',
  tuiWelcome: (model) => `hmh tui · ${model} · type / for commands · type a task and press Enter to run`,
  tuiQueueHeld: (waiting) => `⛔ provider auth/balance error (HTTP 401/402/403) - queue PAUSED, ${waiting} task(s) held. Fix the key/balance or /model to switch route, then resubmit.`,
  tuiPendingNote: (task, queued) => `⟲ the previous session died with work pending: "${task}"${queued > 0 ? ` (+${queued} queued)` : ''}. Audit/continue via /resume; resubmit by retyping the task.`,
  tuiApproval: '⚠ approval',
  tuiApprove: 'Approve',
  tuiDeny: 'Deny',
  tuiApprovalHint: 'enter/y approve · esc/n deny',
  tuiHints: 'enter send · Esc interrupt/clear · Ctrl+Enter inject · Ctrl+R history · Ctrl+T transcript · ^P/^N history · esc clear · ^C quit · /help',
  tuiBusyHints: (queued) => `running · Esc=stop · typing queues (${queued}) · Ctrl+Enter=inject · /help`,
  thinking: 'thinking',
  thought: 'thought (done)',
  tuiRunning: 'running…',
  tuiTranscript: 'full transcript (incl. tool outputs)',
  histSearchTitle: 'history search',
  histSearchNone: '(no match)',
  histSearchHint: '↑↓ select · Enter adopt · Esc close',
  atPalHint: '↑↓ select · Enter insert path · Esc close',
  overlayHint: '↑↓/PgUp/PgDn scroll · g/G top/bottom · q/Esc back',
  forkArmed: 'Esc again: edit last message and fork',
  cmdCompact: 'compact the context and report freed space',
  cmdDiff: 'pager-view the worktree git diff (incl. untracked)',
  cmdNew: 'new session (clear transcript, fresh rollout)',
  cmdNewDone: '✓ new session (old transcript: Ctrl+T to replay)',
  cmdFork: 'fork this session to a new thread (inherits full context)',
  cmdCopy: 'copy the last AI output to the clipboard',
  cmdExport: 'export the whole session to a Markdown file (~/.hmharness/exports/)',
  cmdMouseRemoved: '🖱 the mouse scheme is now permanent: wheel scrolling via the terminal\'s native translation, selection/copy always native - no toggle needed',
  cmdCopied: '✓ copied the last AI output',
  cmdPlan: 'plan mode toggle (plan first, confirm, then execute)',
  cmdPlanOn: '🔥 plan mode: present a plan, wait for confirmation before executing',
  cmdPlanOff: 'plan mode off',
  cmdGoal: 'set/view/clear the session goal (/goal <text>|clear)',
  cmdGoalCleared: 'goal cleared',
  cmdUsage: 'session token usage and context occupancy',
  cmdStatusline: 'custom bottom-line fields (/statusline "{model} · {cwd}")',
  cmdKeymap: 'view/remap action keys (/keymap <action>=<key>)',
  cmdRemote: 'phone pairing QR / remote connect (/remote lan|wan)',
  cmdCognitive: 'cognitive subsystem status panel (/cognitive)',
  cmdReview: 'one-click "review the current worktree" task',
  cmdModelHint: 'switch chat route: /model <name>',
  panelHint: '↑↓ / wheel / click to select · Enter confirms · Esc closes',
  cmdModelPreset: (name, envVar) => `${name} not configured - set ${envVar}, then run /providers scan`,
  cmdConfig: 'Configure API keys / models (visual editor)',
  cfgTitle: 'Settings · Providers',
  cfgListHint: '↑↓ select · Enter edit · Esc close · click a row',
  cfgNewRow: '+ add provider…',
  cfgColUse: 'use',
  cfgFieldName: 'name',
  cfgFieldBaseUrl: 'baseURL',
  cfgFieldModel: 'model',
  cfgFieldKey: 'API key',
  cfgFormHint: 'Enter next field (last saves) · Esc back · click a field row',
  cfgKeyNote: 'blank keeps the stored key; typing overwrites',
  cfgSavedOk: '✓ saved',
  cfgSavedIsCurrent: 'now the current model - just send a message',
  cfgBackRow: '← back to list',
  cfgSaveRow: '✓ save & back',
  cmdProvidersListed: 'no new local providers detected (env vars / opencode config)',
  cmdProvidersScanHint: '/providers scan writes them into the config',
  thinkingLabel: '[thinking] ',
  cmdProvidersNone: 'no new providers found; configured: ',
  cmdProvidersAdded: (n, names) => `added ${n} providers: ${names} - enable via /model <name>`,
  tuiScrolled: '↑ scrolled up · PgDn/End/wheel back to bottom',
  tuiWebHint: 'web UI: run hmh web --port=7788 in another terminal',
  updateHint: (latest) => `version ${latest} available - update with: npm i -g @hmharness/cli`,
  cmdResume: 'resume a past session (/resume opens the picker; arrows + Enter, type to filter)',
  cmdResumeNone: 'no past sessions yet',
  cmdResumeNotFound: (p) => `no session matches "${p}"`,
  cmdResumeLoaded: (n) => `session resumed (${n} messages) - just type to continue`,
  cmdResuming: (id, total, hidden) => '--- resumed ' + id + ' · ' + total + ' messages'
    + (hidden > 0 ? ' (' + hidden + ' earlier kept in context, not shown)' : '') + ' ---',
  cmdEvolveHint: '(skipped in tui; run hmh evolve)',
  pickerTitle: 'Resume session',
  pickerHint1: 'Enter resume · ↑↓ browse · Tab filter/sort · ←→ change',
  pickerHint2: 'Esc close · type to filter (title/id/dir/branch)',
  pickerEmpty: 'no sessions yet',
  pickerNoMatch: 'no results for your search',
  pickerLoading: 'Loading sessions…',
  pickerMore: '↓ loading more…',
  pickerPreviewNone: '(no message yet)',
  pickerLabelFilter: 'Filter',
  pickerLabelSort: 'Sort',
  pickerValCwd: 'Cwd',
  pickerValAll: 'All',
  pickerValUpdated: 'Updated',
  pickerValCreated: 'Created',
  pickerPos: (pos, total, pct) => ` ${pos} / ${total} · ${pct}% `,
  tuiRadarScanning: 'scanning radar…',
  opsRadarLine: (n, time) => `ecosystem radar: ${n} scans, last ${time}`,
  opsRadarNone: 'ecosystem radar: no scans yet - run /ops scan to pull upstream now',
  opsWatchingLabel: 'watching:',
  opsHint: 'more: /ops scan pull upstream + write today brief · /ops brief latest brief',
  tuiLongOutputHint: (tool, lines) => `⎿ ${tool} produced ${lines} lines (folded) · z expands the last cell · Ctrl+T full transcript`,
  tuiUserFolded: (hidden) => `(…${hidden} more lines folded · Ctrl+T full transcript)`,
  tuiUpdating: (v) => `⤴ new version ${v} - updating in the background (this session is unaffected; effective on next launch)`,
  tuiUpdated: (v) => `✓ updated to ${v} · restart hmh to activate`,
  tuiBriefing: (v, note) => `📋 updated ${v}: ${note}`,
  tuiAutoUpdateFailed: (why) => `⤴ auto-update could not start (${why}); or manually: npm i -g @hmharness/cli@latest`,
  tuiEvolveDone: (p, i, n) => `evolve done: ${p} proposals · ${i} insights · ${n} notes`,
  tuiPassRate: (pct) => `pass rate: ${pct}`,
  tuiStatus: (locale, skills, model) => `${locale} · ${skills} skills · ${model}`,
  tuiSkills: 'skills',
  modeAsk: 'ask',
  modePlan: 'plan',
  cmdHelp: 'command help',
  unknownCommand: (l) => `unknown command: ${l} (/help lists all)`,
  cmdClearDone: '✓ conversation cleared; the next task starts a fresh context',
  cmdTools: 'registered tools (gated marked)',
  cmdSkills: 'skill library (active + drafts)',
  cmdModel: 'switch model route (type /model + Enter opens the picker)',
  cmdLang: 'switch UI language (/lang zh|en; bare toggles)',
  langSwitched: (l) => `UI language → ${l === 'zh' ? '中文' : 'English'}`,
  cmdYolo: 'toggle hands-free YOLO (/yolo on|off; destructive hard-deny stays)',
  yoloOn: '🔥 YOLO on: tasks run unattended, no approval cards (destructive hard-deny stays)',
  yoloOff: '🔒 back to ask-approval mode',
  cmdProviders: 'detect local keys and add providers (/providers scan)',
  cmdOps: 'ops keeper status',
  cmdOpsScan: 'scan the ecosystem radar and write a brief',
  cmdOpsBrief: 'read the latest ecosystem brief',
  opsNoBrief: 'no brief yet - run /ops scan to write today one first',
  cmdBench: 'quick bench (non-loop cases)',
  cmdEvolve: 'run one self-evolution cycle',
  cmdMcp: 'configured MCP servers',
  cmdStatus: 'refresh status',
  cmdClear: 'clear the transcript',
  cmdWeb: 'hint to launch the web UI',
  cmdExit: 'quit',
  helpAlias: '? alias',
  webStarted: (port, log) => `hmh web started in the background -> http://127.0.0.1:${port}\nlog ${log}\nstatus: hmh web status · stop: hmh web stop`,
  webStopped: 'hmh web stopped',
  webNotRunning: 'hmh web is not running',
  webRunning: (pid, port) => `hmh web running (pid ${pid}) -> http://127.0.0.1:${port}`,
  tuiWebLinked: (port) => `web UI ready -> http://127.0.0.1:${port} (this conversation continues in the browser; hmh web stop to stop)`,
  evoStopped: 'evolution daemon stopped (hmh web start brings it back)',
  evoRunning: (pid) => `evolution daemon running (pid ${pid}) · hmh web stop stops it too`,
  evoNotRunning: 'evolution daemon is not running',
};

export function strings(locale: Locale = 'zh'): Strings {
  return locale === 'en' ? en : zh;
}
