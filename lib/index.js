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
 * mcp-client owns that connection. This file only handles skills.
 */
import { readFile } from 'node:fs/promises';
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
    dir: '../skills/batch-dispatch-dsh',
    description:
      'DSH + SwarmOps multi-session batch dispatch: open worker windows, freeze '
      + 'cursors, deliver task orders, dispatch watchers, then retrieve and verify.',
  },
  {
    name: 'session-log-watch-dsh',
    dir: '../skills/session-log-watch-dsh',
    description:
      'Independent watcher protocol: a read-only CLI watch loop that classifies '
      + 'RELAY_* terminal states and reports back in a fixed shape.',
  },
  {
    name: 'session-handoff',
    dir: '../skills/session-handoff',
    description:
      'Session handoff archiving: turn a finished batch into an actionable '
      + 'handoff document plus a cold-start prompt.',
  },
];

/**
 * Read a skill's SKILL.md plus any `references/*.md` alongside it.
 *
 * References are appended so a skill can keep its main file short. Missing
 * directories are not an error — a skill without references is normal.
 */
async function readSkillContent(skillRoot) {
  const main = await readFile(path.join(skillRoot, 'SKILL.md'), 'utf8');
  const refsDir = path.join(skillRoot, 'references');
  const parts = [main];

  let entries;
  try {
    const { readdir } = await import('node:fs/promises');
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
 * Build the provider. `list()` and `get()` both read from disk on demand so an
 * edit to a skill file is picked up without reinstalling the plugin.
 */
function createProvider(skillsRoot) {
  const roots = new Map(
    SKILLS.map((s) => [s.name, path.resolve(skillsRoot, s.dir)]),
  );

  const candidate = (skill) => ({
    name: skill.name,
    description: skill.description,
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    locator: path.join(roots.get(skill.name), 'SKILL.md'),
  });

  return {
    name: PROVIDER_NAME,

    async list() {
      const out = [];
      for (const skill of SKILLS) {
        const root = roots.get(skill.name);
        try {
          // Only advertise a skill whose SKILL.md is actually readable.
          await readFile(path.join(root, 'SKILL.md'), 'utf8');
          out.push(candidate(skill));
        } catch {
          // Missing or unreadable: skip rather than fail the whole listing.
        }
      }
      return out;
    },

    async get(selected) {
      const skill = SKILLS.find((s) => s.name === selected?.name);
      if (!skill) return undefined;
      const root = roots.get(skill.name);
      try {
        const content = await readSkillContent(root);
        return { ...candidate(skill), content };
      } catch {
        return undefined;
      }
    },
  };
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
  const skillsRoot = fileURLToPath(new URL('.', import.meta.url));

  // Allow overriding the skills directory for tests, but default to the package.
  const root = typeof config.skillsRoot === 'string' && config.skillsRoot
    ? config.skillsRoot
    : skillsRoot;

  try {
    const provider = createProvider(root);
    ctx.skills.registerProvider(() => provider);
    ctx.logger?.info?.('[swarmops] registered %d bundled skills', SKILLS.length);
  } catch (error) {
    ctx.logger?.warn?.(
      '[swarmops] could not register bundled skills: %s',
      error instanceof Error ? error.message : String(error),
    );
  }
}
