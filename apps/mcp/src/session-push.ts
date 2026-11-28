import { connect, type Socket } from 'node:net';

export type PushTarget = { socket: string; token: string };

export function detectPushTarget(
  env: NodeJS.ProcessEnv,
  clientInfo: { name: string; version: string } | undefined,
): PushTarget | undefined {
  if (clientInfo?.name !== 'claude-code') return undefined;
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(clientInfo.version.trim());
  if (!match) return undefined;
  const minimum = [2, 1, 234];
  for (let i = 0; i < minimum.length; i++) {
    const part = Number(match[i + 1]);
    const required = minimum[i];
    if (required === undefined || !Number.isSafeInteger(part) || part < required) return undefined;
    if (part > required) break;
  }
  const socket = env.CLAUDE_CODE_MESSAGING_SOCKET?.trim();
  const token = env.CLAUDE_CODE_MESSAGING_TOKEN?.trim();
  if (!socket || !token || token.length > 512) return undefined;
  const pipe = /^\\\\\.\\pipe\\[\w.\\-]{1,200}$/u.test(socket);
  const unix = socket.startsWith('/') && socket.length <= 300 && !socket.includes('\0');
  return pipe || unix ? { socket, token } : undefined;
}

// Own-child delivery to a local inbox. The token never leaves memory or enters logs.
// A successful write does not acknowledge that Claude has acted on the message.
export function postToSession(target: PushTarget, text: string, timeoutMs = 5000, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let socket: Socket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket?.destroy();
      resolve(ok);
    };
    const abort = () => finish(false);
    try {
      if (signal?.aborted || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        finish(false);
        return;
      }
      socket = connect(target.socket);
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref();
      socket.once('error', () => finish(false));
      socket.once('close', () => finish(false));
      socket.once('connect', () => {
        try {
          const lines = `${JSON.stringify({ type: 'auth', token: target.token })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
          socket?.end(lines, () => finish(true));
        } catch {
          finish(false);
        }
      });
    } catch {
      finish(false);
    }
  });
}
