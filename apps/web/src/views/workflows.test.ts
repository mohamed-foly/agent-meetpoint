import type { Message, PoolEvent, Task } from '@agent-meetpoint/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fixtureNow, usabilitySnapshot } from '../../tests/fixture.ts';
import { fromSnapshot } from '../data/store.ts';
import { activityRows } from './Feed.tsx';
import { Scheduled } from './Scheduled.tsx';
import { TaskBoard } from './TaskBoard.tsx';

function fixtures() {
  const snapshot = usabilitySnapshot();
  const task = snapshot.tasks[0];
  const message = snapshot.messages[0];
  if (!task || !message) throw new Error('Required fixtures are missing');
  return { snapshot, task, message };
}

function taskEvent(task: Task, seq: number, at = fixtureNow): PoolEvent {
  return {
    type: 'task.status',
    seq,
    at,
    payload: {
      taskId: task.id,
      by: task.assignee,
      status: { state: 'TASK_STATE_WORKING', timestamp: at, message: [{ text: 'Checking the result' }] },
    },
  };
}
function systemMessage(task: Task, message: Message, at = fixtureNow + 1): Message {
  return {
    ...message,
    messageId: 'matching-system-message',
    seq: 12,
    taskId: task.id,
    contextId: task.contextId,
    from: task.assignee,
    createdAt: at,
    parts: [{ data: { kind: 'task.status', taskId: task.id, state: 'TASK_STATE_WORKING' } }, { text: 'Checking the result' }],
  };
}

describe('workflow history integrity', () => {
  it('shows one entry for a status event and its generated message while retaining the delivery message sequence', () => {
    const { snapshot, task, message } = fixtures();
    snapshot.messages = [systemMessage(task, message)];
    snapshot.events = [taskEvent(task, 900)];
    snapshot.lastEventSeq = 900;
    const rows = activityRows(fromSnapshot(snapshot));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.messageSeq).toBe(12);
    expect(rows[0]?.key).toBe('m-matching-system-message');
    expect(rows[0]?.parts).toHaveLength(2);
    expect(rows[0]?.text).toContain('Checking the result');
  });

  it('matches each system message only once, preserving another transition even when state and timing are similar', () => {
    const { snapshot, task, message } = fixtures();
    snapshot.messages = [systemMessage(task, message)];
    snapshot.events = [taskEvent(task, 900), taskEvent(task, 901, fixtureNow + 100)];
    const rows = activityRows(fromSnapshot(snapshot));
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.key === 'e-901')).toBe(true);
  });

  it('retains a status event when nearby messages came from another sender or context', () => {
    const { snapshot, task, message } = fixtures();
    const matching = systemMessage(task, message);
    snapshot.messages = [
      { ...matching, from: task.requester },
      { ...matching, messageId: 'another-context', seq: 13, contextId: 'another-context' },
    ];
    snapshot.events = [taskEvent(task, 900)];
    expect(activityRows(fromSnapshot(snapshot)).map((row) => row.key)).toContain('e-900');
  });

  it('retains status observations outside the matching time window and uses timestamps across independent sequences', () => {
    const { snapshot, task, message } = fixtures();
    snapshot.messages = [systemMessage(task, message, fixtureNow + 3000)];
    snapshot.events = [taskEvent(task, 900)];
    const rows = activityRows(fromSnapshot(snapshot));
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.key)).toEqual(['e-900', 'm-matching-system-message']);
  });

  it('keeps unknown structured data available without dumping JSON into the activity preview', () => {
    const { snapshot, message } = fixtures();
    snapshot.messages = [{ ...message, parts: [{ data: { important: 'retained', count: 3 } }] }];
    snapshot.events = [];
    const row = activityRows(fromSnapshot(snapshot))[0];
    expect(row?.text).toBe('Structured data');
    expect(row?.parts).toEqual([{ data: { important: 'retained', count: 3 } }]);
  });
});

describe('complete workflow inspection', () => {
  it('exposes task artifact bodies, state notes, exact identifiers and terminal states', () => {
    const { snapshot, task } = fixtures();
    task.artifacts = [
      {
        artifactId: 'artifact-verified',
        name: 'Result file',
        description: 'Reviewer evidence',
        parts: [{ text: 'Full result body' }],
      },
    ];
    task.status.message = [{ text: 'Full detailed status note' }];
    const html = renderToStaticMarkup(createElement(TaskBoard, { state: fromSnapshot(snapshot) }));
    expect(html).toContain('Full result body');
    expect(html).toContain('Reviewer evidence');
    expect(html).toContain('Full detailed status note');
    expect(html).toContain(task.id);
    expect(html).toContain('TASK_STATE_CANCELED');
    expect(html).toContain('TASK_STATE_REJECTED');
    expect(html).toContain('Task updates are made by the participating agents');
    expect(html).not.toContain('draggable=');
  });

  it('labels bounded schedule outcomes and distinguishes posting to the pool from recipient acknowledgement', () => {
    const { snapshot } = fixtures();
    const html = renderToStaticMarkup(createElement(Scheduled, { state: fromSnapshot(snapshot), onChanged: () => undefined }));
    expect(html).toContain('Older runs may be outside this view');
    expect(html).toContain('The message was posted to the pool');
    expect(html).toContain('Recipient delivery and reading are tracked separately');
    expect(html).toContain('Type <code>delete</code> to confirm');
    expect(html).not.toContain('type="password"');
    expect(html).toContain('New schedule');
    expect(html).toContain('Confirm cancel');
    expect(html).toContain('Keep schedule');
    expect(html).toContain('Recipient unavailable');
  });
});
