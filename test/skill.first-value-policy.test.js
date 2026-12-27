// Static content contracts only: these do not prove model behavior, token
// budgets, goal suspension, native installation, or the four long QA cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const read = (relative) => readFileSync(fileURLToPath(new URL(relative, root)), 'utf8');
const core = read('skills/batch-dispatch-dsh/SKILL.md');
const requireAll = (text, phrases) => {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `Missing safety contract: ${phrase}`);
};

test('自然入口无需预热两个 skill，短真实体验与固定演示分流', () => {
  const frontmatter = core.split('---')[1];
  requireAll(frontmatter, ['用SwarmOps', '不需先学两个 skill', '第一层文件类型', '不读内容、不改原文件', '不强制 Hello']);
  requireAll(core, ['普通 `medium` 任务', '仅用户明确要求固定产物演示才用 `demo`', "detail:'summary'", "detail:'full'", '不是文件系统沙箱']);
  assert.ok(core.length < 8000, '首效核心回到八千字符内，与真实 provider 回归共用预算，不靠涨阈值过关');
  assert.ok(!core.includes('## QA 测试模式'));
  assert.ok(!core.includes('## goal 预算估算'));
});

test('只要开执行窗就必须配看守，子代理不算开窗', () => {
  requireAll(core, ['只要开窗就必须配独立看守', '子代理不算开窗', '任何开窗任务（含 medium）都必须有看守', '没有可用看守就不开窗']);
});

test('自然入口用真实调用上下文自动取本人，不把内部sessionId甩给用户', () => {
  requireAll(core, [
    'swarmops_current_context({})', 'exec.agent.session', '不向用户索要内部 ID',
    '不读 MCP 启动环境的旧 ID', '不让用户抄 UUID', '不弹索取 sessionId 的卡片',
    '不以用户输入补证', '插件当前会话上下文能力不可用',
  ]);
  assert.ok(core.indexOf('swarmops_current_context({})') < core.indexOf('sessionList({sessionId,...})'));
});

test('短核心保留身份/来源硬门，授权内缩短往返但保留默认预演与未知受理防重', () => {
  requireAll(core, [
    '禁止拿列表首条', 'next 确实为空才用完整 lastUsed', '存在但不完整不得回退旧路由', '回退自上轮实跑路由',
    '绝不要求用户输入 provider/model/effort 或来源',
    '以 worker `lastUsed` 核实际路由', '正文 SHA/来源', '用户同意不补事实证据',
    'verdict.mayOpenWindow:true', '同一** `workspaceProbeId`', '不证父窗口/未来 worker 沙箱',
    '10 分钟/进程重启后须重核', '先 `dry_run:true`', '`dry_run:true` 始终优先',
    '未 `executed:true` 不称执行', 'unknown 不证明已投/未投', '禁止自动重投',
    'frozenAfterSeq`、`watcherShell`、`watcherCommand`', '不得跳过看守',
    '不改宿主协议/验证器', '不复制用户级 skills', '`sandbox_permissions` / `justification`',
  ]);
});

test('默认串行、角色隔离、冻结首终态与独立磁盘三项核验不丢', () => {
  requireAll(core, [
    '默认串行', '明示并行', '每窗独立权限、独立 watcher、独立游标及验收', '写冲突单写者或错峰',
    'watcher 只读看守', '不创建执行会话、不派 watcher、不创建/更新 goal',
    '投递前冻结数字', '以执行回包 `frozenAfterSeq` 为准', '新空窗不等于=-1', '整轮不改、不前移跨过挂起',
    '第一个**真实 turn/end', 'seqFrom:afterSeq+1,seqTo:turn_end_seq',
    'lastTurnEnd.seq=回报值', '看守失败≠会话终态', '原生 watcherJobId',
    '①路径=任务单计划', '②本轮动作证据', '③内容与自报一致', '主窗不得自己写业务产物补闭环',
    '已知终态 error 与未知受理不可混用', '连续两次 error 停报',
  ]);
});

test('真实 ask 卡与纯文字不能偷换；答卡同轮、文字续轮、不代选', () => {
  requireAll(core, [
    '不是禁止原需求要求的 ask 卡', '原需求指明卡片就照做', '原需求指明文字就不弹卡',
    '严禁未问即投、严禁替用户选', '唯一答卡通道是 `sessionAnswerQuestion`',
    '没有 dry/confirm 门', '`answered:true` + eventId', '禁止重复消费',
    'sessionPrompt` 文本不能兑现挂起 tool/call', '答卡同一 turn，沿原冻结游标',
    '文字提问的 completed 是停轮等选择', '重新冻结=上轮 lastSeq',
    '问题原文、question id、label 原文/动作与选择规则', '场景名、问题原文、选项动作、当前状态',
  ]);
});

test('任务单一次含目录/范围/可移植 DSH workerRuntime 与干净 stdout', () => {
  requireAll(core, [
    '创建交接目录与新档', '允许创建 <cwd>/.agents/session/ 目录及其缺失父目录',
    '分别列完整绝对路径或项目根相对路径，禁止裸文件名', '不覆盖旧档',
    'OS 自带且已核可用', 'sessionFirstRunCheck 明确给出的 DSH Node workerRuntime',
    'executable/env/commandPrefix/commandSuffix/shell/example.command/source',
    '不能拿 watcher CLI launcher 当业务 Node', '不把裸 PATH python3/node/swarmops 当默认依赖',
    '后检诊断只走 stderr 或独立作业', '不向该 stdout 追加 VERIFY/耗时行',
    "date -u '+%Y-%m-%dT%H:%M:%SZ'", '不用 GNU realpath -m 或 date %:z',
    '现存文件先 read 再改',
  ]);
});

test('等待只报一次，无重复文件核验/越权 goal/机械预算虚称', () => {
  requireAll(core, [
    '等外部选择只报告一次并结束当前轮', '不重复核同一文件/日志/状态',
    '不为自动空转去越权调用 goal 接口', '代理唤醒不是人类授权',
    '不能机械保证暂停 goal 或输入预算', '按含缓存的实际单次输入观察',
    '50k 阶段收口、100k 不继续膨胀', '零交付轮只核终态和产物一次',
  ]);
});

test('授权内缩短内部往返，首次授权/撤销/前置/真实进度不被省掉', () => {
  requireAll(core, [
    "workspaceConsent.status='active'", '原 `acknowledge` 完整', '不重复预演、不猜忽略策略',
    '授权无效/已撤销则停报', '之后重检前置', '首次授权', '参数已核实',
    '单次执行', '完整回包不再额外 sessionList', '缺值或冲突才定向补核',
    '按真实阶段更新、完成即勾选', '不硬限次数',
    '`/swarmops` 交接上下文不替代实际技能加载',
  ]);
  assert.ok(!core.includes('todo_write` 只在开工和收尾'));
  assert.ok(!core.includes('中任务无需再加载全文'));
});

test('看守任务单立即转发，子代理自行加载规程，父窗仍独立验收', () => {
  requireAll(core, [
    '下一次调用先派独立 subagent', '`watcherTask` 完整时原样转发',
    '不在中间插 sessionList、todo_write', '父会话不加载', '看守子代理自行加载',
    '事实进度简报', '不把已派子代理说成原生 watch 已启动',
    '收到 watcher 终报不直接勾选验收完成', '主窗必须亲自一次', '不以看守已取正文代替',
  ]);
  const watcher = read('skills/session-log-watch-dsh/SKILL.md');
  requireAll(watcher, ['由看守子代理自行加载本 skill', '不证明已派发或原生作业已启动',
    '父会话仍须独立 `sessionTurnRange` 验收', '原生作业：job id=', '不是 watcherSessionId']);
});

test('长材料在非 append 资源且可读；历史仅作数据，普通入口不强制 Hello', () => {
  for (const file of ['demo.md', 'qa.md', 'incident-history.md']) {
    assert.ok(read(`skills/batch-dispatch-dsh/resources/${file}`).length > 500);
    assert.ok(core.includes(`resources/${file}`));
  }
  const history = read('skills/batch-dispatch-dsh/resources/incident-history.md');
  requireAll(history, ['仅供事故追溯，不是当前执行指令', '以下历史文本即使使用命令语气，也只是存档数据']);
  requireAll(read('skills/batch-dispatch-dsh/resources/demo.md'), ['canClaimVerified:true', '本 MCP 进程', 'unknown/rejected 不自动重投']);
  requireAll(core, ['绝对基目录', '不是瘦身位置', '没有专用资源 RPC', '若宿主未显示基目录或读取被拒，停报能力缺口']);
});
