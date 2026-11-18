import { Client } from "pg";

// One connection that LISTENs on run_updates and tells the open event streams which run changed.
// claim_job, complete_job and the dead-job sweep send the run's id there.

export class RunUpdates {
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly client: Client;

  constructor(databaseUrl: string, onFailure: (error: Error) => void) {
    this.client = new Client({ connectionString: databaseUrl });
    this.client.on("error", onFailure);
    this.client.on("notification", (notification) => {
      if (notification.channel !== "run_updates" || !notification.payload) return;
      for (const listener of this.listeners.get(notification.payload) ?? []) listener();
    });
  }

  async start() {
    await this.client.connect();
    await this.client.query("LISTEN run_updates");
  }

  // returns the function that unsubscribes
  subscribe(runId: string, listener: () => void): () => void {
    let runListeners = this.listeners.get(runId);
    if (!runListeners) {
      runListeners = new Set();
      this.listeners.set(runId, runListeners);
    }
    runListeners.add(listener);
    return () => {
      runListeners.delete(listener);
      if (runListeners.size === 0) this.listeners.delete(runId);
    };
  }

  async stop() {
    await this.client.end();
  }
}
