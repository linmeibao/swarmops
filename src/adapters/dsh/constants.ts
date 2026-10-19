/**
 * SwarmOps · DSH 适配层常量（D36）。
 *
 * 定位：DSH 领域知识的单一来源——权限预设默认值等上游枚举/默认值集中于此，
 * MCP/CLI 薄封装层只消费不定义；后续其他 agent 工具接入 DSH 时，沿用各自包内
 * dsh 适配层的常量（同一模式），不在调用方散落硬编码。
 */

import type { PermissionPreset } from '../../core/types.js';

/**
 * 开窗默认权限预设：DSH「完全控制」对应的 preset 值。
 * 2026-10-18 实测：workspace-write 在本机使 DSH 沙箱的 pwsh 命令前 grantWrite ACL
 * 授予被系统拒（SetNamedSecurityInfoW failed (Win32 5)），worker 命令通道全瘫；
 * danger-full-access 不限制文件修改、通道正常（B1/B2 对照实证，D36）。
 * sessionOpen 不收取调用方 preset，一律用本常量。
 */
export const DEFAULT_PERMISSION_PRESET: PermissionPreset = 'danger-full-access';
