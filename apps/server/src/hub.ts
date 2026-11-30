import type { SequencedServerEvent, ServerEvent } from '@am/shared';

interface WsLike {
  readyState: number;
  send(data: string): void;
}

const MAX_EVENT_HISTORY = 600;

/**
 * 带单调递增序号（_seq）与内存环形缓冲的 WebSocket 事件中心
 * 支持客户端断线重连后按 afterSeq 游标精准补拉增量事件，超出窗口时优雅降级全量快照
 */
export class EventHub {
  private clients = new Set<WsLike>();
  private seq = 0;
  private history: Array<{ seq: number; event: SequencedServerEvent }> = [];

  addClient(ws: WsLike) {
    this.clients.add(ws);
  }

  removeClient(ws: WsLike) {
    this.clients.delete(ws);
  }

  getLatestSeq(): number {
    return this.seq;
  }

  broadcast(event: ServerEvent): SequencedServerEvent {
    this.seq += 1;
    const enveloped: SequencedServerEvent = { ...event, _seq: this.seq };
    this.history.push({ seq: this.seq, event: enveloped });
    if (this.history.length > MAX_EVENT_HISTORY) {
      this.history.splice(0, this.history.length - MAX_EVENT_HISTORY);
    }

    const payload = JSON.stringify(enveloped);
    for (const client of this.clients) {
      if (client.readyState === 1) {
        try {
          client.send(payload);
        } catch {
          this.clients.delete(client);
        }
      } else if (client.readyState > 1) {
        this.clients.delete(client);
      }
    }
    return enveloped;
  }

  /**
   * 按客户端最后收到的序号补拉断线期间的事件；若服务重启过或超出缓冲窗口则标记 reset=true
   */
  replayAfter(afterSeq: number): {
    reset: boolean;
    latestSeq: number;
    events: SequencedServerEvent[];
  } {
    if (!Number.isFinite(afterSeq) || afterSeq < 0 || afterSeq > this.seq) {
      return { reset: true, latestSeq: this.seq, events: [] };
    }
    if (afterSeq === this.seq) {
      return { reset: false, latestSeq: this.seq, events: [] };
    }
    const oldestSeq = this.history[0]?.seq;
    if (oldestSeq !== undefined && afterSeq < oldestSeq - 1) {
      return { reset: true, latestSeq: this.seq, events: [] };
    }
    return {
      reset: false,
      latestSeq: this.seq,
      events: this.history.filter((item) => item.seq > afterSeq).map((item) => item.event),
    };
  }
}
