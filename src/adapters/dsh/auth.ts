/**
 * SwarmOps · DSH 适配器 · 鉴权（骨架占位，无实现）
 *
 * 职责规划（阶段 1 实现）：
 * 1. token 自愈：读 %DSH_HOME%\..\logs\harness.log 最后一条
 *    `dsh web: http://127.0.0.1:<port>/?token=<TOKEN>`（DSH 重启必变 → 每次调用前解析）
 * 2. GET /?token=<TOKEN> → 303 + dsh-auth-* HttpOnly Cookie（HTTP 层无取 token 的 API，读日志是官方路径）
 * 3. CookieJar 常驻；401 时自动重解析一次
 *
 * EN04 实测要点（移植自孵化项目 tmp/api_*.py 系列脚本）：
 * - harness.log 路径 = dirname(DSH_HOME)/logs/harness.log（本机实测 DSH_HOME=%APPDATA%\dsh-desktop\harness）
 * - 正则：/dsh web: http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_\-]+)/ 取最后一条
 */
export {}; // 骨架占位
