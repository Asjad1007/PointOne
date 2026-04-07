export enum PrivacyState {
  ACTIVE = 'ACTIVE',
  SOVEREIGN_PRIVACY = 'SOVEREIGN_PRIVACY',
}

export enum EngineEvent {
  PRIVACY_ENGAGED = 'PRIVACY_ENGAGED',
  TRACKING_RESUMED = 'TRACKING_RESUMED',
  REVENUE_NUDGE = 'REVENUE_NUDGE',
  NUDGE_SNOOZED = 'NUDGE_SNOOZED',
  STATE_TRANSITION = 'STATE_TRANSITION',
  TRACKER_ERROR = 'TRACKER_ERROR',
}

export interface EngineEventPayload {
  event: EngineEvent;
  timestamp: Date;
  previousState?: PrivacyState;
  currentState: PrivacyState;
  metadata?: Record<string, unknown>;
}

export type EngineEventListener = (payload: EngineEventPayload) => void;

/**
 * Contract for any data-ingestion process the engine controls.
 * Implementations must be idempotent — calling stop() on an already-stopped
 * tracker is a no-op, not an error.
 */
export interface ITracker {
  readonly name: string;
  stop(): Promise<void>;
  start(): Promise<void>;
  isRunning(): boolean;
}

export interface PrivacyEngineConfig {
  nudgeIntervalMs?: number;
  maxSnoozeCount?: number;
  verbose?: boolean;
}

const DEFAULT_CONFIG: Required<PrivacyEngineConfig> = {
  nudgeIntervalMs: 60 * 60 * 1_000,
  maxSnoozeCount: 3,
  verbose: false,
};

/**
 * Two-state finite automaton: ACTIVE ↔ SOVEREIGN_PRIVACY.
 *
 * When privacy is engaged, all registered trackers are stopped atomically.
 * A configurable nudge timer fires after the interval to remind the user
 * to resume tracking (snoozeable up to maxSnoozeCount times).
 */
export class PrivacySovereigntyEngine {
  private state: PrivacyState = PrivacyState.ACTIVE;
  private readonly trackers: ITracker[] = [];
  private readonly config: Required<PrivacyEngineConfig>;
  private readonly listeners: Map<EngineEvent, Set<EngineEventListener>> = new Map();
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private snoozeCount = 0;
  private privacyEngagedAt: Date | null = null;

  constructor(config: PrivacyEngineConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  registerTracker(tracker: ITracker): void {
    if (this.trackers.some((t) => t.name === tracker.name)) {
      throw new Error(`[PrivacyEngine] Duplicate tracker name: "${tracker.name}"`);
    }
    this.trackers.push(tracker);

    // If we're already in privacy mode, stop the new tracker immediately
    if (this.state === PrivacyState.SOVEREIGN_PRIVACY && tracker.isRunning()) {
      tracker.stop().catch((err) => {
        this.emit(EngineEvent.TRACKER_ERROR, {
          trackerName: tracker.name, operation: 'stop', error: String(err),
        });
      });
    }

    this.log(`Tracker registered: ${tracker.name}`);
  }

  unregisterTracker(name: string): boolean {
    const idx = this.trackers.findIndex((t) => t.name === name);
    if (idx === -1) return false;
    this.trackers.splice(idx, 1);
    this.log(`Tracker unregistered: ${name}`);
    return true;
  }

  getTrackerStatus(): Array<{ name: string; running: boolean }> {
    return this.trackers.map((t) => ({ name: t.name, running: t.isRunning() }));
  }

  /**
   * Hard-kill: stops all trackers, transitions to SOVEREIGN_PRIVACY, arms nudge.
   * Idempotent — calling while already private is a no-op.
   */
  async engagePrivacy(): Promise<{ success: boolean; errors: string[] }> {
    if (this.state === PrivacyState.SOVEREIGN_PRIVACY) {
      return { success: true, errors: [] };
    }

    const previousState = this.state;
    const errors: string[] = [];

    const results = await Promise.allSettled(this.trackers.map((t) => t.stop()));
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        const msg = `Failed to stop "${this.trackers[i].name}": ${result.reason}`;
        errors.push(msg);
        this.emit(EngineEvent.TRACKER_ERROR, {
          trackerName: this.trackers[i].name, operation: 'stop', error: String(result.reason),
        });
      }
    });

    // Transition even if some trackers errored (fail-safe over fail-closed)
    this.state = PrivacyState.SOVEREIGN_PRIVACY;
    this.privacyEngagedAt = new Date();
    this.snoozeCount = 0;

    this.emit(EngineEvent.STATE_TRANSITION, { previousState });
    this.emit(EngineEvent.PRIVACY_ENGAGED, {
      trackersStopped: this.trackers.length, errors: errors.length,
    });
    this.armNudgeTimer();

    return { success: errors.length === 0, errors };
  }

  /**
   * Resume all tracking and return to ACTIVE state. Idempotent.
   */
  async resumeTracking(): Promise<{
    success: boolean; errors: string[]; privacyDurationMs: number | null;
  }> {
    if (this.state === PrivacyState.ACTIVE) {
      return { success: true, errors: [], privacyDurationMs: null };
    }

    const previousState = this.state;
    const errors: string[] = [];
    this.cancelNudgeTimer();

    const results = await Promise.allSettled(this.trackers.map((t) => t.start()));
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        const msg = `Failed to start "${this.trackers[i].name}": ${result.reason}`;
        errors.push(msg);
        this.emit(EngineEvent.TRACKER_ERROR, {
          trackerName: this.trackers[i].name, operation: 'start', error: String(result.reason),
        });
      }
    });

    const privacyDurationMs = this.privacyEngagedAt
      ? Date.now() - this.privacyEngagedAt.getTime()
      : null;

    this.state = PrivacyState.ACTIVE;
    this.privacyEngagedAt = null;
    this.snoozeCount = 0;

    this.emit(EngineEvent.STATE_TRANSITION, { previousState });
    this.emit(EngineEvent.TRACKING_RESUMED, {
      trackersStarted: this.trackers.length, privacyDurationMs, errors: errors.length,
    });

    return { success: errors.length === 0, errors, privacyDurationMs };
  }

  snoozeNudge(): number {
    if (this.state !== PrivacyState.SOVEREIGN_PRIVACY) return -1;
    if (this.snoozeCount >= this.config.maxSnoozeCount) return -1;

    this.snoozeCount++;
    this.cancelNudgeTimer();
    this.armNudgeTimer();

    this.emit(EngineEvent.NUDGE_SNOOZED, {
      snoozeCount: this.snoozeCount,
      maxSnoozeCount: this.config.maxSnoozeCount,
      nextNudgeAt: new Date(Date.now() + this.config.nudgeIntervalMs),
    });

    return this.snoozeCount;
  }

  private armNudgeTimer(): void {
    this.cancelNudgeTimer();
    this.nudgeTimer = setTimeout(() => {
      if (this.state !== PrivacyState.SOVEREIGN_PRIVACY) return;

      const elapsedMs = this.privacyEngagedAt
        ? Date.now() - this.privacyEngagedAt.getTime() : 0;

      this.emit(EngineEvent.REVENUE_NUDGE, {
        elapsedMs,
        snoozeCount: this.snoozeCount,
        maxSnoozeCount: this.config.maxSnoozeCount,
        canSnooze: this.snoozeCount < this.config.maxSnoozeCount,
      });

      if (this.snoozeCount < this.config.maxSnoozeCount) {
        this.armNudgeTimer();
      }
    }, this.config.nudgeIntervalMs);

    // Don't block process exit
    if (this.nudgeTimer && typeof this.nudgeTimer === 'object' && 'unref' in this.nudgeTimer) {
      (this.nudgeTimer as NodeJS.Timeout).unref();
    }
  }

  private cancelNudgeTimer(): void {
    if (this.nudgeTimer !== null) {
      clearTimeout(this.nudgeTimer);
      this.nudgeTimer = null;
    }
  }

  on(event: EngineEvent, listener: EngineEventListener): () => void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
    return () => { this.listeners.get(event)?.delete(listener); };
  }

  private emit(event: EngineEvent, metadata?: Record<string, unknown>): void {
    const payload: EngineEventPayload = {
      event, timestamp: new Date(), currentState: this.state, metadata,
    };
    this.listeners.get(event)?.forEach((listener) => {
      try { listener(payload); } catch { /* listener errors must never crash the engine */ }
    });
  }

  getCurrentState(): PrivacyState { return this.state; }
  isPrivacyActive(): boolean { return this.state === PrivacyState.SOVEREIGN_PRIVACY; }
  getSnoozeCount(): number { return this.snoozeCount; }
  canSnooze(): boolean { return this.snoozeCount < this.config.maxSnoozeCount; }

  getPrivacyDuration(): number | null {
    if (!this.privacyEngagedAt) return null;
    return Date.now() - this.privacyEngagedAt.getTime();
  }

  diagnostics(): Record<string, unknown> {
    return {
      state: this.state,
      privacyEngagedAt: this.privacyEngagedAt?.toISOString() ?? null,
      privacyDurationMs: this.getPrivacyDuration(),
      snoozeCount: this.snoozeCount,
      maxSnoozeCount: this.config.maxSnoozeCount,
      nudgeIntervalMs: this.config.nudgeIntervalMs,
      nudgeTimerArmed: this.nudgeTimer !== null,
      trackers: this.getTrackerStatus(),
    };
  }

  destroy(): void {
    this.cancelNudgeTimer();
    this.listeners.clear();
  }

  private log(message: string): void {
    if (this.config.verbose) {
      console.log(`[PrivacyEngine ${new Date().toISOString()}] ${message}`);
    }
  }
}

/** Mock tracker for testing. Replace with real subsystem implementations. */
export class MockTracker implements ITracker {
  readonly name: string;
  private running = false;

  constructor(name: string, initiallyRunning = true) {
    this.name = name;
    this.running = initiallyRunning;
  }

  async stop(): Promise<void> { this.running = false; }
  async start(): Promise<void> { this.running = true; }
  isRunning(): boolean { return this.running; }
}
