import { LIMITS } from '@agent-meetpoint/protocol';
import { describe, expect, it } from 'vitest';
import { agentLine, channelLine, channelMessageLine, messageLine, partsText, taskDetail, taskLine, time } from './format.ts';
import { agent, channel, message, task } from './test-fixtures.ts';

describe('compact formatters', () => {
  it('shows quota, session identities and warnings without hiding activity', () => {
    const session = { client: 'codex', pid: 42, startedAt: 123, threadId: 'thread-1' };
    const line = agentLine({
      ...agent,
      quota: { primaryPct: 91, secondaryPct: 20, resetsAt: 1000 },
      connections: [session, { ...session, pid: 43 }],
    });
    expect(line).toContain('primary=91% secondary=20% resetsAt=1000 WARNING >90%');
    expect(line).toContain('codex pid=42 startedAt=123 thread=thread-1');
    expect(line).toContain('WARNING shared inbox');
  });
  it('formats local HH:MM and one message per line', () => {
    const at = new Date(2026, 0, 2, 3, 4).getTime();
    expect(time(at)).toBe('03:04');
    expect(messageLine({ ...message, createdAt: at, parts: [{ text: 'hi\nthere' }] })).toBe(
      '#1 [#general] @codex-1 03:04: hi there',
    );
  });
  it('counts truncation and supports full reads', () => {
    const long = { ...message, parts: [{ text: 'x'.repeat(LIMITS.previewChars + 17) }] };
    expect(messageLine(long)).toContain(`${'x'.repeat(LIMITS.previewChars)}… (+17 chars: pool_read seq=1)`);
    expect(messageLine(long, true)).toContain('x'.repeat(LIMITS.previewChars + 17));
    expect(messageLine({ ...message, parts: [{ text: 'x'.repeat(LIMITS.previewChars) }] })).not.toContain('…');
  });
  it('formats task status pushes with a larger inline limit', () => {
    const status = { data: { kind: 'task.status', taskId: 'task-1', state: 'TASK_STATE_INPUT_REQUIRED', note: 'need a choice' } };
    expect(channelMessageLine({ ...message, parts: [status] })).toContain(': Task task-1 -> INPUT_REQUIRED: need a choice');
    expect(channelMessageLine({ ...message, parts: [status, { text: 'use this note' }] })).toContain(
      ': Task task-1 -> INPUT_REQUIRED: use this note',
    );
    expect(channelMessageLine({ ...message, parts: [{ ...status, data: { ...status.data, note: undefined } }] })).toContain(
      ': Task task-1 -> INPUT_REQUIRED',
    );
    expect(channelMessageLine({ ...message, parts: [status, { text: 'x'.repeat(LIMITS.pushChars) }] })).toContain(
      'pool_read seq=1)',
    );
    expect(channelMessageLine(message)).toBe(messageLine(message));
  });
  it('formats agents, channels, tasks, artifacts, and only ten history lines', () => {
    expect(agentLine({ ...agent, activity: 'editing\nfiles' })).toBe('@codex-1 codex online · editing files');
    expect(channelLine(channel)).toBe('#general public 1 members · 0 unread');
    expect(taskLine(task)).toBe('task task-1 SUBMITTED to @claude-1 · Build it');
    const detail = taskDetail({
      ...task,
      artifacts: [{ artifactId: 'a', name: 'result', parts: [{ text: 'done' }] }],
      history: Array.from({ length: 12 }, (_, i) => ({ ...message, seq: i + 1 })),
    });
    expect(detail.split('\n')).toHaveLength(12);
    expect(detail).toContain('artifact result: done');
    expect(detail).not.toContain('\n#1 ');
    expect(detail).toContain('\n#3 ');
    expect(
      partsText([
        { data: { kind: 'task.status', state: 'TASK_STATE_WORKING' } },
        { url: 'https://example.test/a', filename: 'a.txt' },
      ]),
    ).toBe('[data kind=task.status state=TASK_STATE_WORKING] [file: a.txt]');
  });
  it('renders a friendly self-contained task push without UUID-pair channels or data dumps', () => {
    const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const taskId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const input = {
      ...message,
      seq: 118,
      from: sender,
      channel: `dm:${sender}+cccccccc-cccc-4ccc-8ccc-cccccccccccc`,
      parts: [
        { data: { kind: 'task.status', taskId, title: 'Build delivery tracking', state: 'TASK_STATE_INPUT_REQUIRED' } },
        { text: 'Which option should I use?' },
      ],
    };
    expect(channelMessageLine(input, undefined, [{ ...agent, id: sender, name: sender, displayName: 'Lead' }])).toBe(
      `#118 [DM] @Lead ${time(message.createdAt)}: Task bbbbbbbb -> INPUT_REQUIRED: Build delivery tracking · Which option should I use?`,
    );
    expect(
      channelMessageLine(input, undefined, [{ ...agent, id: sender, name: sender, displayName: sender, aliases: ['lead'] }]),
    ).toContain('@lead ');
    expect(channelMessageLine(input, undefined, [{ ...agent, id: sender, name: sender, displayName: sender }])).toContain(
      '@aaaaaaaa ',
    );
    const ordinary = channelMessageLine({ ...message, parts: [{ text: 'x'.repeat(3000) }] });
    expect(ordinary).not.toContain('pool_read');
    expect(ordinary).toContain('x'.repeat(3000));
    const long = channelMessageLine({ ...message, parts: [{ text: 'x'.repeat(LIMITS.pushChars + 10) }] });
    expect(long).toContain('(+10 chars: pool_read seq=1)');
    expect(long).not.toContain('pool_inbox');
  });
});
