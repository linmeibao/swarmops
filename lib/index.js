/**
 * SwarmOps DSH bundle — host half.
 *
 * Registers the three batch-protocol skills from this package's own `skills/`
 * directory as a bundled skill provider. Nothing is copied to the user's skill
 * directories: the provider reads straight from the installed package, so
 * installing the plugin grants the skills and uninstalling it removes them.
 *
 * Why a provider and not a physical copy: `$DSH_HOME/skills` (rank 400) would
 * shadow a user's own copy in `~/.agents/skills` (rank 500). This package must
 * never overwrite what the user maintains themselves. Provider-registered
 * skills sit at rank 600, so a user who wants to edit or pin their own version
 * simply installs one at a lower rank and it wins.
 *
 * The MCP server itself is wired by `cordis.patch.yml`, not here — the host's
 * mcp-client owns that connection. This file handles skills and the `/swarmops`
 * slash command.
 *
 * OB3.1 — why the command lives here and not behind a new subpath:
 * the host loads `exports["./dsh"]` (this file) for the bundle's own row. Adding
 * a third `insert` row or a new export subpath would need matching `exports`,
 * `cordis.patch.yml` and packaging assertions, and would buy nothing: the
 * `commands` service is available to this very context. So the command is
 * registered from here, and a missing `commands` service degrades to a stderr
 * line plus a `ctx.inject` retry — never a silent disappearance and never a
 * host boot failure. `exports["."]` (the library API) stays untouched.
 *
 * OB2.5 — why the old startup line was not evidence:
 * `registered ${SKILLS.length} bundled skills` printed a **constant**. It said
 * nothing about whether the three SKILL.md files were readable, whether the
 * provider actually answered `list()`, or which copy an agent would end up
 * using (a user copy at rank 500 shadows ours at rank 600). The fix below:
 *
 *   1. Read every SKILL.md during registration and report the **real** count,
 *      each file's size, and any that failed — never a constant.
 *   2. Expose the same probe as a callable so it can be re-run after an edit
 *      (`provider.list()` / `get()`), and log the answer, not an assumption.
 *   3. State the shadowing situation explicitly: we cannot see the user's
 *      directory from here, so we say "unknown, and here is how to check"
 *      instead of implying our copy is the effective one.
 *
 * Diagnostics go to stderr on purpose: the desktop host bridges only warnings
 * and errors into harness.log, so a `logger.info` line would be invisible to
 * anyone diagnosing a plugin that silently did nothing.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** Rank for skills that ship inside a package rather than a user directory. */
const BUNDLED_SKILL_RANK = 600;

/** Provider name, surfaced in skill listings. */
const PROVIDER_NAME = 'swarmops-bundled';

/**
 * The three skills this package ships. `dir` is resolved relative to this file
 * so it keeps working wherever the bundle is installed.
 */
const SKILLS = [
  {
    name: 'batch-dispatch-dsh',
    dir: 'skills/batch-dispatch-dsh',
    description:
      '用户说「用SwarmOps…」即自然任务入口，无需先学两个 skill；按需调度、核验并交付。'
      + '没有具体任务时可选短真实体验：新开会话只看当前文件夹第一层文件类型，不读内容、不改原文件；'
      + '不强制 Hello 演示。批次派发、继续下一批、run a batch 也用此规程。',
  },
  {
    name: 'session-log-watch-dsh',
    dir: 'skills/session-log-watch-dsh',
    description:
      'SwarmOps 内部独立 watcher：由总调度按需加载，不要求用户先学此 skill。'
      + '只读后台 CLI 看守、锁定冻结游标后的首终态、按 RELAY_* 与原生作业证据回报；'
      + '用户单说「用SwarmOps…」先走总调度入口。',
  },
  {
    name: 'session-handoff',
    dir: 'skills/session-handoff',
    description:
      'Session handoff archiving: turn a finished batch into an actionable '
      + 'handoff document plus a cold-start prompt.',
  },
];

/**
 * Read a skill's SKILL.md plus any `references/*.md` alongside it.
 *
 * Legacy references are still appended for the independent preflight body
 * contract. They do NOT reduce prompt size. Optional long material lives in
 * `resources/`, resolved via the public resourceBase directory metadata and
 * read only when needed. Never append that directory or inject paths into the
 * body: the native skill result must retain the independently expected SHA.
 * Missing reference directories are normal.
 */
async function readSkillContent(skillRoot) {
  const main = await readFile(path.join(skillRoot, 'SKILL.md'), 'utf8');
  const refsDir = path.join(skillRoot, 'references');
  const parts = [main];

  let entries;
  try {
    entries = await readdir(refsDir, { withFileTypes: true });
  } catch {
    return main;
  }

  const files = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort();

  for (const file of files) {
    try {
      const body = await readFile(path.join(refsDir, file), 'utf8');
      parts.push(`\n\n<!-- references/${file} -->\n\n${body}`);
    } catch {
      // A single unreadable reference must not hide the skill entirely.
    }
  }
  return parts.join('');
}

/**
 * Probe every declared skill: can SKILL.md be read, how big is it, what is its
 * locator. This is the real evidence the old constant log pretended to be.
 *
 * Returns one entry per declared skill, `ok: false` for the ones that failed,
 * so a partial install is visible instead of silently reported as "3".
 */
async function probeSkills(roots) {
  const results = [];
  for (const skill of SKILLS) {
    const root = roots.get(skill.name);
    const locator = path.join(root, 'SKILL.md');
    try {
      const info = await stat(locator);
      const body = await readFile(locator, 'utf8');
      results.push({
        name: skill.name,
        ok: true,
        locator,
        bytes: info.size,
        chars: body.length,
        // 空文件也算"不可用"：provider 会返回空内容，agent 拿到的是空规程。
        empty: body.trim() === '',
        error: null,
      });
    } catch (error) {
      results.push({
        name: skill.name,
        ok: false,
        locator,
        bytes: null,
        chars: null,
        empty: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

/** 一行一条的紧凑诊断（供 stderr 与 provider.describe() 共用） */
function formatProbeLines(probe) {
  return probe.map((item) => item.ok
    ? `skill ok ${item.name} bytes=${item.bytes} chars=${item.chars}${item.empty ? ' EMPTY' : ''} locator=${item.locator}`
    : `skill FAILED ${item.name} locator=${item.locator} error=${item.error}`);
}

/**
 * Build the provider. `list()` and `get()` both read from disk on demand so an
 * edit to a skill file is picked up without reinstalling the plugin.
 */
function createProvider(skillsRoot, log) {
  const roots = new Map(
    SKILLS.map((s) => [s.name, path.resolve(skillsRoot, s.dir)]),
  );

  const candidate = (skill) => ({
    name: skill.name,
    description: skill.description,
    // 解决问题：宿主在请求模型前读取调用策略，第三方 provider 需显式提供。
    invocation: { modelInvocable: true, userInvocable: true },
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    path: path.join(roots.get(skill.name), 'SKILL.md'),
    // Public dsh-skill API: renderSkillContent exposes this absolute base to the
    // model. Resources remain ordinary files read on demand, not appended body
    // text or an invented provider resource RPC. Keep content byte-for-byte for
    // sessionFirstRunCheck's independent native skill-body SHA verification.
    resourceBase: { kind: 'directory', path: roots.get(skill.name) },
    locator: path.join(roots.get(skill.name), 'SKILL.md'),
  });

  const provider = {
    name: PROVIDER_NAME,

    async list() {
      const out = [];
      const failures = [];
      for (const skill of SKILLS) {
        const root = roots.get(skill.name);
        try {
          // Only advertise a skill whose SKILL.md is actually readable.
          await readFile(path.join(root, 'SKILL.md'), 'utf8');
          out.push(candidate(skill));
        } catch (error) {
          // Missing or unreadable: skip rather than fail the whole listing —
          // but record it so `describe()` can report the gap instead of a
          // short list that looks intentional.
          failures.push(`${skill.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (failures.length > 0) log(`provider.list skipped ${failures.length} skill(s): ${failures.join('; ')}`);
      return out;
    },

    async get(selected) {
      const skill = SKILLS.find((s) => s.name === selected?.name);
      if (!skill) return undefined;
      const root = roots.get(skill.name);
      try {
        const content = await readSkillContent(root);
        return { ...candidate(skill), content };
      } catch (error) {
        log(`provider.get(${skill.name}) failed: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
    },

    /**
     * 可重复调用的自检：读取真实文件、返回真实计数。
     * 这是"注册成功"的**可验证**判据——不是常量，也不是"列表里看见三个"。
     */
    async describe() {
      const probe = await probeSkills(roots);
      return {
        provider: PROVIDER_NAME,
        rank: BUNDLED_SKILL_RANK,
        skillsRoot,
        declared: SKILLS.length,
        readable: probe.filter((item) => item.ok && !item.empty).length,
        skills: probe,
        // 遮蔽提示：本进程看不到用户目录，所以只说"未知 + 怎么查"。
        shadowing: {
          ours: BUNDLED_SKILL_RANK,
          note:
            'rank 600 (bundled) 会被 rank 500 的用户级同名 skill（~/.agents/skills/<name>）'
            + '与 rank 400 的 harness 级（<DSH_HOME>/skills/<name>）遮蔽。本进程看不到那两个目录，'
            + '因此不能断言"当前生效的是 bundled 版"——只能在目标机器/独立用户环境里确认。',
          howToCheck:
            '在 DSH 的 skill 列表里看同名 skill 的 provider 字段：swarmops-bundled = 我们的；'
            + '其他 provider 或 user/agents 来源 = 被遮蔽。',
        },
      };
    },
  };
  return provider;
}

/**
 * Cordis entry point.
 *
 * `skills` is injected as a service dependency. Everything is wrapped so a
 * failure here cannot take down profile boot — a broken skill provider is a
 * degraded plugin, not a fatal one.
 */
export const name = 'swarmops';

export const inject = ['skills'];

export function apply(ctx, config = {}) {
  // This file lives in `lib/`, so the package root is one level up.
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));

  // Allow overriding the skills directory for tests, but default to the package.
  const root = typeof config.skillsRoot === 'string' && config.skillsRoot
    ? config.skillsRoot
    : packageRoot;

  // Startup diagnostics go to stderr on purpose: the desktop host bridges only
  // warnings and errors into harness.log, so a `logger.info` line would be
  // invisible to anyone diagnosing a plugin that silently did nothing. These
  // print once per process, at boot, and are the only observable proof that the
  // provider actually registered.
  const note = (message) => {
    ctx.logger?.info?.(message);
    process.stderr.write(`[swarmops] ${message}\n`);
  };
  const warn = (message) => {
    ctx.logger?.warn?.(`[swarmops] ${message}`);
    process.stderr.write(`[swarmops] ${message}\n`);
  };

  try {
    const provider = createProvider(root, warn);
    ctx.skills.registerProvider(() => provider);

    // 注册是同步的，但"注册成功"不等于"内容可读"。这里立刻做一次真实探测，
    // 把真实计数、每份文件的大小与失败原因写进 stderr——**不再打印常量**。
    // 探测是异步的，不能让 boot 等它；失败也只报，不影响 provider 已注册的事实。
    void probeSkills(new Map(SKILLS.map((s) => [s.name, path.resolve(root, s.dir)])))
      .then((probe) => {
        const ok = probe.filter((item) => item.ok && !item.empty);
        const failed = probe.filter((item) => !item.ok);
        const empty = probe.filter((item) => item.ok && item.empty);
        note(
          `registered bundled skill provider "${PROVIDER_NAME}" (rank ${BUNDLED_SKILL_RANK}) from ${root}; `
          + `readable ${ok.length}/${SKILLS.length}`,
        );
        for (const line of formatProbeLines(probe)) {
          if (line.includes('FAILED') || line.includes('EMPTY')) warn(line);
          else note(line);
        }
        if (failed.length > 0) {
          warn(
            `declared ${SKILLS.length} skill(s) but ${failed.length} could not be read: `
            + `${failed.map((item) => item.name).join(', ')} — `
            + 'the plugin is installed but those skills will not be advertised',
          );
        }
        if (empty.length > 0) {
          warn(`${empty.length} SKILL.md file(s) are empty: ${empty.map((item) => item.name).join(', ')}`);
        }
        note(
          'shadowing: rank 600 (bundled) loses to rank 500 (~/.agents/skills) and rank 400 '
          + '(<DSH_HOME>/skills) copies with the same name; seeing a same-named skill in the list '
          + 'does NOT prove this bundled copy is the one in use — check its provider field',
        );
      })
      .catch((error) => {
        warn(`skill probe failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    ctx.logger?.warn?.(`[swarmops] could not register bundled skills: ${text}`);
    process.stderr.write(`[swarmops] FAILED to register bundled skills: ${text}\n`);
  }

  // Model-facing identity discovery is independent of both skills and slash
  // commands. Schedule injection synchronously while this plugin fiber is live;
  // do not add tools to the required inject list and hold skills hostage to it.
  registerCurrentContextToolBridge(ctx, { warn });

  // OB3.1：`/swarmops` 命令。**独立于** skill provider 的 try/catch——
  // 两者是两条互不相干的注册路径，一条失败不得让另一条消失（这是"缺服务不静默消失"的一半）。
  //
  // 分层：判定逻辑只有一份，在 `src/core/firstrun.ts`；命令的宿主侧实现只有一份，在
  // `src/host/commands.ts` → 编译产物 `dist/host/commands.js`。本文件只做接线与降级，
  // 不复制任何判定（OB2 的教训：同一事实两处实现，迟早对不上）。
  //
  // 为什么是动态 import + 降级而不是静态 import：`dist/host/commands.js` 可能不存在
  // （开发树未构建，或安装包产物缺失）。**静态 import 会让整个 host 入口加载失败**，
  // 连带三份 skill 一起消失——那正是 OB3.1 明令禁止的"缺服务静默消失/崩宿主"。
  // 降级时仍然**注册一个命令**，让 `/swarmops` 给出一句真话（缺哪一层、下一步做什么），
  // 而不是"命令不存在"这种无从查起的静默。
  //
  // apply 保持同步（宿主按同步插件处理）：命令注册是异步的，用 `void` 起一条独立链路，
  // 与上面 skill 探测同款；它不阻塞 boot，也不会把异常漏到宿主。
  void (async () => {
    let commandModule = null;
    let importError = null;
    try {
      commandModule = await import('../dist/host/commands.js');
    } catch (error) {
      importError = error instanceof Error ? error.message : String(error);
    }
    try {
      const outcome = commandModule !== null && typeof commandModule.registerSwarmopsCommand === 'function'
        ? await commandModule.registerSwarmopsCommand(ctx, { packageRoot: root })
        : registerDegradedCommand(ctx, importError ?? 'dist/host/commands.js 未导出 registerSwarmopsCommand');
      if (!outcome.registered) {
        warn(`/swarmops command not registered (${outcome.via}): ${outcome.reason ?? 'unknown reason'}`);
      }
    } catch (error) {
      // 理论上不可达（两条路径内部都已包），但保持"绝不拖垮宿主"的同一纪律。
      warn(`/swarmops command registration threw: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
}

/**
 * Wire the public, per-execution current-context tool when tools becomes ready.
 * Loader injection is only a test seam. Production imports remain explicit:
 * the host SDK is preferred. If its peer cannot resolve from the plugin (as
 * can happen on Mac), the registration module supplies an explicitly reported,
 * equivalent local definition for this one zero-argument read-only tool. It
 * does not replace or emulate the host's registry/execution lifecycle.
 *
 * The injection child owns the cancellation marker and native registration.
 * A disposed child may finish importing, but must never register into a later
 * service generation. tools.register already owns its exact native disposer;
 * do not return/re-wrap it as another effect or retain it in a global closure.
 */
export function registerCurrentContextToolBridge(ctx, {
  loadSdk = () => import('@deepseek-ai/dsh-tools'),
  loadRegistration = () => import('../dist/host/current-context.js'),
  warn = (message) => process.stderr.write(`[swarmops] ${message}\n`),
} = {}) {
  if (typeof ctx.inject !== 'function') {
    warn('swarmops_current_context unavailable: host ctx.inject is missing; skills and MCP remain independent');
    return { scheduled: false, via: 'none' };
  }
  try {
    ctx.inject(['tools'], async (child) => {
      let cancelled = false;
      try {
        if (typeof child.effect !== 'function') {
          throw new Error('host injection child has no public lifecycle effect');
        }
        // Register before the first await so teardown can cancel pending loads.
        child.effect(() => () => { cancelled = true; }, 'swarmops.current-context.loader');
        let factory;
        let sdkProblem;
        try {
          const sdk = await loadSdk();
          if (typeof sdk?.defineTool !== 'function') {
            throw new Error('@deepseek-ai/dsh-tools does not export public defineTool');
          }
          factory = sdk.defineTool;
        } catch (error) {
          sdkProblem = error instanceof Error ? error.message : String(error);
        }
        if (cancelled) return;
        const registration = await loadRegistration();
        if (cancelled) return;
        if (typeof registration?.registerCurrentContextTool !== 'function') {
          throw new Error('dist/host/current-context.js does not export registerCurrentContextTool');
        }
        if (factory === undefined) {
          if (typeof registration.fallbackToolFactory !== 'function') {
            throw new Error(`host SDK unavailable (${sdkProblem}); dist/host/current-context.js does not export fallbackToolFactory`);
          }
          factory = registration.fallbackToolFactory;
        }
        // Always register through the original injection child and the host's
        // native tools service, including the explicitly reported local fallback.
        registration.registerCurrentContextTool(child, factory);
        if (sdkProblem !== undefined) {
          warn('宿主 SDK 不可解析，已用等价本地定义降级（swarmops_current_context；仍由宿主原生 tools 服务执行）');
        }
      } catch (error) {
        if (!cancelled) {
          warn(`swarmops_current_context unavailable: ${error instanceof Error ? error.message : String(error)}; skills and MCP remain independent`);
        }
      }
    });
    return { scheduled: true, via: 'inject' };
  } catch (error) {
    warn(`swarmops_current_context injection failed: ${error instanceof Error ? error.message : String(error)}; skills and MCP remain independent`);
    return { scheduled: false, via: 'none' };
  }
}

/**
 * 降级命令（OB3.1）：编译产物缺失时仍然让 `/swarmops` 存在，并说清缺哪一层与下一步。
 * 不假装成功——handler 返回 `kind: 'error'`。
 */
function registerDegradedCommand(ctx, reason) {
  const commands = typeof ctx.get === 'function' ? ctx.get('commands', false) : ctx.commands;
  const register = commands?.register;
  if (typeof register !== 'function') {
    return { registered: false, via: 'none', reason };
  }
  register.call(commands, {
    definitionId: '@swarmops/dsh-command-degraded',
    name: 'swarmops',
    description:
      'SwarmOps：把一批工作交给它（当前降级：缺编译产物，只报原因与下一步，不交接）。',
    input: { hint: '<要做的活>' },
    handler: async () => ({
      kind: 'error',
      text: [
        'SwarmOps · /swarmops 当前不可用（缺编译产物）',
        '',
        `原因：${reason}`,
        '影响：本命令无法检查前置，也无法把活交接给当前会话；MCP 工具与三份 skill 不受影响（它们各自独立加载）。',
        '',
        '不要用自然语言假装已经交接：这条命令没有接住任何一批工作。',
        '',
        '下一步：',
        '  - 开发树：先跑构建（tsc），再重载插件。',
        '  - 安装包用户：这是包内产物缺失，属安装缺陷，请按发行说明重装该版本。',
        '  - 想立刻自查环境：swarmops doctor（不需要本命令）。',
      ].join('\n'),
    }),
  });
  process.stderr.write(`[swarmops] /swarmops registered in DEGRADED form: ${reason}\n`);
  return { registered: true, via: 'degraded', reason };
}
