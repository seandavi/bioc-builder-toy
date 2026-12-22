// The Worker with a few handles for test/runtime.test.ts: things only the object itself can do.
import worker, { Scheduler as Real } from "../src/index.ts";

// No network: every site the scheduler asks is out of order.
globalThis.fetch = async () => new Response("", { status: 503 });

export class Scheduler extends Real {
  async loseAlarm() {
    await this.ctx.storage.deleteAlarm();
  }
  alarmAt() {
    return this.ctx.storage.getAlarm();
  }
  /** As if every page had stopped pinging this long ago. */
  silence(ms: number) {
    this.dropIdle(Date.now() + ms);
  }
  openSockets() {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).length;
  }
  async failTick() {
    this.core.tick = () => Promise.reject(new Error("broken on purpose"));
    await this.ctx.storage.deleteAlarm();
    await this.alarm();
  }
  countSnapshots() {
    const snapshot = this.core.snapshot.bind(this.core);
    this.core.snapshot = () => {
      this.snapshots++;
      return snapshot();
    };
  }
  snapshots = 0;
  snapshotCount() {
    return this.snapshots;
  }
}

export default worker;
