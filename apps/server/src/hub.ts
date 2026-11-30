import type { ServerEvent } from '@am/shared';

interface WsLike {
  readyState: number;
  send(data: string): void;
}

/** 轻量 WebSocket 实时事件广播中心 */
export class EventHub {
  private clients = new Set<WsLike>();

  addClient(ws: WsLike) {
    this.clients.add(ws);
  }

  removeClient(ws: WsLike) {
    this.clients.delete(ws);
  }

  broadcast(event: ServerEvent) {
    const payload = JSON.stringify(event);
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
  }
}
