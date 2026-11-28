import {
  type Agent,
  formatPushMessage,
  isIncomingMessage,
  type Message,
  type PoolEvent,
  type Snapshot,
  type Task,
} from '@agent-meetpoint/protocol';

export class Bridge {
  private agent: string;
  private channels = new Set<string>();
  private lastSeq = 0;
  private pending: Message[] = [];
  private receipts: number[] = [];
  private agents = new Map<string, Agent>();
  private taskStatuses = new Map<string, Task['status']>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending = false;
  private stopped = false;
  private retryMs = 1000;
  private deliver: ((text: string, seqs: number[]) => Promise<void>) | undefined;
  private record: ((seqs: number[]) => Promise<void>) | undefined;
  private log: (text: string) => void;
  private hubWakeEnabled = false;
  private online = false;

  constructor(agent: string, log: (text: string) => void) {
    this.agent = agent;
    this.log = log;
  }

  snapshot(snapshot: Snapshot) {
    this.agents = new Map(snapshot.agents.map((agent) => [agent.name, agent]));
    this.taskStatuses = new Map(snapshot.tasks.map((task) => [task.id, task.status]));
    const agent = snapshot.agents.find((entry) => entry.name === this.agent);
    this.hubWakeEnabled = Boolean(agent?.wake?.enabled && agent.wake.target);
    this.online = agent?.presence === 'online';
    this.channels = new Set(
      snapshot.channels.filter((channel) => channel.members.some((member) => member.agent === this.agent)).map((c) => c.name),
    );
    this.lastSeq = snapshot.lastEventSeq;
  }

  event(event: PoolEvent) {
    if (this.stopped || event.seq <= this.lastSeq) return;
    this.lastSeq = event.seq;
    if (event.type === 'agent.joined') this.agents.set(event.payload.name, event.payload);
    if (event.type === 'task.created') this.taskStatuses.set(event.payload.id, event.payload.status);
    if (event.type === 'task.status') this.taskStatuses.set(event.payload.taskId, event.payload.status);
    if (event.type === 'agent.joined' && event.payload.name === this.agent) {
      this.hubWakeEnabled = Boolean(event.payload.wake?.enabled && event.payload.wake.target);
      this.online = event.payload.presence === 'online';
    } else if (event.type === 'agent.presence' && event.payload.agent === this.agent) {
      this.online = event.payload.presence === 'online';
    }
    if (event.type === 'channel.created') {
      if (event.payload.members.some((member) => member.agent === this.agent)) this.channels.add(event.payload.name);
    } else if (event.type === 'channel.member' && event.payload.agent === this.agent) {
      if (event.payload.change === 'left') this.channels.delete(event.payload.channel);
      else this.channels.add(event.payload.channel);
    } else if (event.type === 'message.created') {
      if (this.hubWakeEnabled && !this.online) return;
      const message = event.payload;
      const direct = message.channel.startsWith('dm:') && message.channel.slice(3).split('+').includes(this.agent);
      if (!isIncomingMessage(message, this.agent) || (!direct && !this.channels.has(message.channel))) return;
      this.pending.push(message);
      this.schedule(300);
    }
  }

  setDelivery(
    deliver: ((text: string, seqs: number[]) => Promise<void>) | undefined,
    record?: (seqs: number[]) => Promise<void>,
  ) {
    this.deliver = deliver;
    this.record = record;
    if (deliver && (this.pending.length || this.receipts.length)) this.schedule(300);
  }

  private schedule(ms: number) {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, ms);
  }

  private async flush() {
    if (this.stopped || this.sending || !this.deliver || (!this.pending.length && !this.receipts.length)) return;
    if (this.receipts.length && !this.record) return;
    const deliver = this.deliver;
    const record = this.record;
    this.sending = true;
    let batch: Message[] = [];
    let nextDelay = 300;
    try {
      if (!this.receipts.length) {
        batch = this.pending.splice(0, 50);
        const seqs = batch.map((message) => message.seq);
        const lines = batch.map((message) =>
          formatPushMessage(message, message.taskId ? this.taskStatuses.get(message.taskId) : undefined, [
            ...this.agents.values(),
          ]),
        );
        await deliver(`[agents-pool] ${lines.join('\n')}\nReply with pool_send or pool_task.`, seqs);
        if (record) this.receipts.push(...seqs);
        // Receipt failure must retry only the receipt, never repeat an accepted turn.
        batch = [];
      }
      if (record && this.receipts.length) {
        const seqs = this.receipts.slice(0, 50);
        await record(seqs);
        this.receipts.splice(0, seqs.length);
      }
      this.retryMs = 1000;
    } catch (error) {
      this.pending.unshift(...batch);
      this.log(error instanceof Error ? error.message : 'Delivery failed');
      nextDelay = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    } finally {
      this.sending = false;
      if (this.pending.length || this.receipts.length) this.schedule(nextDelay);
    }
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
