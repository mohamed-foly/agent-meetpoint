import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { AgentKind } from '@agent-meetpoint/protocol';

export function clientKind(name: string): AgentKind {
  const client = name.toLowerCase();
  if (client === 'claude-code') return 'claude';
  if (client.includes('codex')) return 'codex';
  return 'other';
}
export function projectLabel(cwd: string, clientName: string): string | undefined {
  const client = clientName.toLowerCase();
  const label =
    client === 'claude-code'
      ? 'claude'
      : client.includes('codex')
        ? 'codex'
        : client.includes('opencode')
          ? 'opencode'
          : undefined;
  if (!label) return undefined;
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = homedir().replace(/\\/g, '/').replace(/\/+$/, '');
  const privateRoot =
    normalized.toLowerCase() === home.toLowerCase() ||
    /^(?:[a-z]:)?\/(?:users|home)\/[^/]+$/i.test(normalized) ||
    /^[a-z]:$/i.test(normalized);
  const folder = privateRoot
    ? 'project'
    : basename(normalized)
        .replace(/[\r\n\t]/g, ' ')
        .trim() || 'project';
  const suffix = ` (${label})`;
  return `${folder.slice(0, 200 - suffix.length)}${suffix}`;
}
