/** Read-only generation readiness: directory names are identities, never semantic version guesses. */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { FirstRunCheck } from './firstrun.js';

export interface CandidateGeneration { version: string; hash: string; tag: string; path: string }
export interface CandidateGenerationObservation {
  state: 'same' | 'different' | 'unknown'; matches: boolean | null;
  loaded: CandidateGeneration | null; live: CandidateGeneration | null; livePath: string; reason: string;
}
function identity(path: string): CandidateGeneration | null {
  const hits = path.split(/[\\/]/).map(tag => {
    const match = /^swarmops\+([^\\/]+)\+([a-f0-9]{8,64})$/i.exec(tag);
    return match === null ? null : { version: match[1]!, hash: match[2]!.toLowerCase(), tag, path };
  }).filter((entry): entry is CandidateGeneration => entry !== null);
  return hits.length === 1 ? hits[0]! : null;
}
export function inspectCandidateGeneration(entry: string | null, harnessHome: string): CandidateGenerationObservation {
  const livePath = join(harnessHome, 'profiles', '.generations', 'live');
  const loaded = entry === null ? null : identity(entry);
  const unknown = (reason: string): CandidateGenerationObservation => ({ state: 'unknown', matches: null, loaded, live: null, livePath, reason });
  if (loaded === null) return unknown('当前 entry 不是可唯一解析的 SwarmOps version+hash generation 布局；不猜版本。');
  try {
    const actualLive = realpathSync(livePath);
    if (!lstatSync(actualLive).isDirectory()) return unknown('live 实际目标不是可核目录。');
    let candidates: CandidateGeneration[] = [];
    if (/^swarmops\+/.test(basename(actualLive))) {
      const candidate = identity(actualLive);
      if (candidate !== null) candidates.push(candidate);
    } else {
      const entries = readdirSync(actualLive).filter(name => name === 'swarmops' || /^swarmops\+/.test(name));
      if (entries.length !== 1) return unknown('live 中没有唯一的 SwarmOps generation；缺失或歧义均不推断。');
      const actual = realpathSync(join(actualLive, entries[0]!));
      if (!lstatSync(actual).isDirectory()) return unknown('live 的 SwarmOps 实际目标不是目录。');
      const candidate = identity(actual);
      if (candidate !== null) candidates = [candidate];
    }
    if (candidates.length !== 1) return unknown('无法从 live 实际目标唯一读取 SwarmOps version+hash。');
    const live = candidates[0]!;
    const matches = loaded.version === live.version && loaded.hash === live.hash;
    return { state: matches ? 'same' : 'different', matches, loaded, live, livePath,
      reason: matches ? '当前 MCP entry 与磁盘 live 的 SwarmOps version+hash 一致；不证明完整依赖图。'
        : '磁盘 live 已指向另一 SwarmOps generation，但当前 MCP entry 仍是旧 generation。' };
  } catch { return unknown('live 实际目标无法安全读取；generation 就绪情况未知，不猜。'); }
}
export function candidateGenerationReadyCheck(observation: CandidateGenerationObservation): FirstRunCheck | null {
  if (observation.matches !== false) return null; // Unknown stays in candidateIdentity; never invent another prerequisite.
  return {
    id: 'candidate-ready', label: '当前进程候选版本就绪', state: 'missing-prerequisite',
    detail: `磁盘 live=${observation.live!.tag}，当前进程=${observation.loaded!.tag}；磁盘已是新版但当前进程仍旧版。`,
    hint: '装的是新版但当前进程仍旧版，请手动重开 DSH 一次；插件不能自动重启宿主。',
  };
}
