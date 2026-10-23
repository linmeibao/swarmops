/** 仅由 O04 单个隔离子进程 --import 加载；不设生产开关、不改共享 dist。 */
import { DshSessions } from '../../dist/adapters/dsh/sessions.js';

const original = DshSessions.prototype.sessionPrompt;
DshSessions.prototype.sessionPrompt = async function (...args) {
  // 原方法必须先经 mock RPC 成功，原 onDelivery 观察口记录 accepted/requestId。
  await original.apply(this, args);
  // 只改变返回值：此 toJSON 只能由 server 的结果 JSON 序列化调用。
  // getter/原方法抛错不能替代本用例的“已受理后格式化失败”证据。
  return {
    toJSON() { throw new Error('O04_POSTPROCESS_PRIVATE_SENTINEL_token=synthetic_cookie=private'); },
  };
};
