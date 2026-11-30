import type { Room, RoutineTask } from '@am/shared';
import type { AmDatabase } from './db.js';
import type { EventHub } from './hub.js';

/** 计算定时例行任务的下一次触发时间 */
export function computeNextRunAt(
  scheduleKind: RoutineTask['scheduleKind'],
  scheduleValue: string,
  fromDate = new Date(),
): string {
  const base = new Date(fromDate.getTime());

  if (scheduleKind === 'interval_minutes') {
    const mins = Math.max(5, Number.parseInt(scheduleValue, 10) || 60);
    return new Date(base.getTime() + mins * 60_000).toISOString();
  }

  // daily_time 格式 "HH:MM"（本地时间；严格保留 00 点与 00 分，避免 0 || 9 的假值误判）
  const [hhRaw, mmRaw] = scheduleValue.split(':');
  const hhParsed = Number.parseInt(hhRaw ?? '', 10);
  const mmParsed = Number.parseInt(mmRaw ?? '', 10);
  const hh = Number.isFinite(hhParsed) ? Math.min(23, Math.max(0, hhParsed)) : 9;
  const mm = Number.isFinite(mmParsed) ? Math.min(59, Math.max(0, mmParsed)) : 0;
  const next = new Date(base.getTime());
  next.setHours(hh, mm, 0, 0);
  if (next.getTime() <= base.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

export type RoutineTriggerHandler = (routine: RoutineTask) => Promise<Room>;

/**
 * 定时例行任务调度器（借鉴 OpenBot Routines，但遵循 AM 的可控审批策略）
 */
export class RoutineScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningIds = new Set<string>();

  constructor(
    private db: AmDatabase,
    private hub: EventHub,
    private onTrigger: RoutineTriggerHandler,
    private isRoomRunning?: (roomId: string) => boolean,
  ) {}

  start(pollMs = 30_000) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick() {
    const now = Date.now();
    const routines = this.db.listRoutines();
    for (const r of routines) {
      if (!r.enabled || !r.nextRunAt) continue;
      if (this.runningIds.has(r.id)) continue;
      // 若上一轮由该例行任务拉起的房间仍在运行，跳过本次定时重入，避免叠罗汉并发
      if (r.lastRoomId && this.isRoomRunning?.(r.lastRoomId)) continue;
      const due = new Date(r.nextRunAt).getTime();
      if (!Number.isNaN(due) && due <= now) {
        await this.triggerNow(r.id).catch(() => {});
      }
    }
  }

  /** 立即触发一次例行任务（供定时轮询或用户在界面手动点“立即试跑”） */
  async triggerNow(routineId: string): Promise<{ routine: RoutineTask; room: Room }> {
    const routine = this.db.getRoutine(routineId);
    if (!routine) throw new Error('定时例行任务不存在');
    if (this.runningIds.has(routineId)) {
      throw new Error('该例行任务正在触发中，请稍候');
    }

    this.runningIds.add(routineId);
    try {
      const room = await this.onTrigger(routine);
      const nowIso = new Date().toISOString();
      // 回写前重新读取最新记录，避免覆盖触发期间用户做的停用或删除
      const latest = this.db.getRoutine(routineId);
      if (!latest) {
        return { routine, room };
      }
      const updated: RoutineTask = {
        ...latest,
        lastRunAt: nowIso,
        lastRoomId: room.id,
        nextRunAt: computeNextRunAt(latest.scheduleKind, latest.scheduleValue),
        updatedAt: nowIso,
      };
      this.db.saveRoutine(updated);
      this.hub.broadcast({ type: 'routine:updated', routine: updated });
      return { routine: updated, room };
    } finally {
      this.runningIds.delete(routineId);
    }
  }
}
