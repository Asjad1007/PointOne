/**
 * PrivacySovereigntyEngine — Integration Test Suite
 *
 * Validates the state machine, tracker lifecycle, nudge timer, and event system.
 * Designed to run with any test runner (Jest, Vitest, Node test runner).
 */

import {
  PrivacySovereigntyEngine,
  PrivacyState,
  EngineEvent,
  MockTracker,
  type EngineEventPayload,
} from './PrivacyEngine';

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Collect events emitted by the engine during a test */
function createEventCollector(engine: PrivacySovereigntyEngine, event: EngineEvent) {
  const events: EngineEventPayload[] = [];
  engine.on(event, (payload) => events.push(payload));
  return events;
}

/** Advance fake timers by a given duration */
function advanceTimers(ms: number): void {
  jest.advanceTimersByTime(ms);
}

// ─── Test Suite ─────────────────────────────────────────────────────────────

describe('PrivacySovereigntyEngine', () => {
  let engine: PrivacySovereigntyEngine;

  beforeEach(() => {
    jest.useFakeTimers();
    engine = new PrivacySovereigntyEngine({
      nudgeIntervalMs: 5_000, // 5s for fast tests
      maxSnoozeCount: 3,
      verbose: false,
    });
  });

  afterEach(() => {
    engine.destroy();
    jest.useRealTimers();
  });

  // ── Initial State ─────────────────────────────────────────────────────

  describe('Initial State', () => {
    it('starts in ACTIVE state', () => {
      expect(engine.getCurrentState()).toBe(PrivacyState.ACTIVE);
    });

    it('reports privacy as not active', () => {
      expect(engine.isPrivacyActive()).toBe(false);
    });

    it('returns null for privacy duration when active', () => {
      expect(engine.getPrivacyDuration()).toBeNull();
    });

    it('starts with zero snooze count', () => {
      expect(engine.getSnoozeCount()).toBe(0);
    });
  });

  // ── Tracker Registration ──────────────────────────────────────────────

  describe('Tracker Registration', () => {
    it('registers a tracker', () => {
      const tracker = new MockTracker('screen-capture');
      engine.registerTracker(tracker);
      expect(engine.getTrackerStatus()).toEqual([
        { name: 'screen-capture', running: true },
      ]);
    });

    it('rejects duplicate tracker names', () => {
      engine.registerTracker(new MockTracker('screen-capture'));
      expect(() => engine.registerTracker(new MockTracker('screen-capture'))).toThrow(
        'Duplicate tracker name',
      );
    });

    it('unregisters a tracker by name', () => {
      engine.registerTracker(new MockTracker('screen-capture'));
      expect(engine.unregisterTracker('screen-capture')).toBe(true);
      expect(engine.getTrackerStatus()).toEqual([]);
    });

    it('returns false when unregistering non-existent tracker', () => {
      expect(engine.unregisterTracker('ghost')).toBe(false);
    });

    it('stops a running tracker registered during SOVEREIGN_PRIVACY', async () => {
      await engine.engagePrivacy();
      const tracker = new MockTracker('late-joiner', true);
      engine.registerTracker(tracker);
      // Flush the microtask queue so the async stop() resolves
      await Promise.resolve();
      await Promise.resolve();
      expect(tracker.isRunning()).toBe(false);
    });
  });

  // ── Hard-Kill: Privacy Engagement ─────────────────────────────────────

  describe('engagePrivacy()', () => {
    it('transitions to SOVEREIGN_PRIVACY', async () => {
      await engine.engagePrivacy();
      expect(engine.getCurrentState()).toBe(PrivacyState.SOVEREIGN_PRIVACY);
      expect(engine.isPrivacyActive()).toBe(true);
    });

    it('stops all registered trackers', async () => {
      const t1 = new MockTracker('screen');
      const t2 = new MockTracker('keystrokes');
      const t3 = new MockTracker('calendar');
      engine.registerTracker(t1);
      engine.registerTracker(t2);
      engine.registerTracker(t3);

      await engine.engagePrivacy();

      expect(t1.isRunning()).toBe(false);
      expect(t2.isRunning()).toBe(false);
      expect(t3.isRunning()).toBe(false);
    });

    it('emits PRIVACY_ENGAGED and STATE_TRANSITION events', async () => {
      const stateEvents = createEventCollector(engine, EngineEvent.STATE_TRANSITION);
      const privacyEvents = createEventCollector(engine, EngineEvent.PRIVACY_ENGAGED);

      await engine.engagePrivacy();

      expect(stateEvents).toHaveLength(1);
      expect(stateEvents[0].metadata?.previousState).toBe(PrivacyState.ACTIVE);
      expect(privacyEvents).toHaveLength(1);
    });

    it('is idempotent when already in SOVEREIGN_PRIVACY', async () => {
      await engine.engagePrivacy();
      const result = await engine.engagePrivacy();
      expect(result.success).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it('handles tracker stop() failures gracefully', async () => {
      const badTracker: MockTracker = new MockTracker('broken');
      badTracker.stop = () => Promise.reject(new Error('hardware fault'));
      engine.registerTracker(badTracker);

      const errorEvents = createEventCollector(engine, EngineEvent.TRACKER_ERROR);
      const result = await engine.engagePrivacy();

      // State still transitions (fail-safe)
      expect(engine.getCurrentState()).toBe(PrivacyState.SOVEREIGN_PRIVACY);
      expect(result.success).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(errorEvents).toHaveLength(1);
    });
  });

  // ── Resume Tracking ───────────────────────────────────────────────────

  describe('resumeTracking()', () => {
    it('transitions back to ACTIVE', async () => {
      await engine.engagePrivacy();
      await engine.resumeTracking();
      expect(engine.getCurrentState()).toBe(PrivacyState.ACTIVE);
      expect(engine.isPrivacyActive()).toBe(false);
    });

    it('restarts all registered trackers', async () => {
      const t1 = new MockTracker('screen');
      const t2 = new MockTracker('keystrokes');
      engine.registerTracker(t1);
      engine.registerTracker(t2);

      await engine.engagePrivacy();
      await engine.resumeTracking();

      expect(t1.isRunning()).toBe(true);
      expect(t2.isRunning()).toBe(true);
    });

    it('returns the duration spent in privacy mode', async () => {
      await engine.engagePrivacy();
      advanceTimers(10_000); // 10 seconds
      const result = await engine.resumeTracking();
      expect(result.privacyDurationMs).toBeGreaterThanOrEqual(10_000);
    });

    it('emits TRACKING_RESUMED event', async () => {
      const events = createEventCollector(engine, EngineEvent.TRACKING_RESUMED);
      await engine.engagePrivacy();
      await engine.resumeTracking();
      expect(events).toHaveLength(1);
    });

    it('is idempotent when already ACTIVE', async () => {
      const result = await engine.resumeTracking();
      expect(result.success).toBe(true);
      expect(result.privacyDurationMs).toBeNull();
    });

    it('cancels the nudge timer on resume', async () => {
      const nudgeEvents = createEventCollector(engine, EngineEvent.REVENUE_NUDGE);
      await engine.engagePrivacy();
      await engine.resumeTracking();
      advanceTimers(60_000);
      expect(nudgeEvents).toHaveLength(0);
    });
  });

  // ── Revenue Safety Nudge Timer ────────────────────────────────────────

  describe('Nudge Timer', () => {
    it('fires a nudge after the configured interval', async () => {
      const nudgeEvents = createEventCollector(engine, EngineEvent.REVENUE_NUDGE);
      await engine.engagePrivacy();
      advanceTimers(5_000);
      expect(nudgeEvents).toHaveLength(1);
    });

    it('fires recurring nudges', async () => {
      const nudgeEvents = createEventCollector(engine, EngineEvent.REVENUE_NUDGE);
      await engine.engagePrivacy();
      advanceTimers(5_000); // 1st nudge
      advanceTimers(5_000); // 2nd nudge
      advanceTimers(5_000); // 3rd nudge
      expect(nudgeEvents).toHaveLength(3);
    });

    it('does not fire after tracking resumes', async () => {
      const nudgeEvents = createEventCollector(engine, EngineEvent.REVENUE_NUDGE);
      await engine.engagePrivacy();
      await engine.resumeTracking();
      advanceTimers(15_000);
      expect(nudgeEvents).toHaveLength(0);
    });

    it('can be snoozed', async () => {
      const snoozeEvents = createEventCollector(engine, EngineEvent.NUDGE_SNOOZED);
      await engine.engagePrivacy();
      const count = engine.snoozeNudge();
      expect(count).toBe(1);
      expect(snoozeEvents).toHaveLength(1);
    });

    it('respects max snooze count', async () => {
      await engine.engagePrivacy();
      engine.snoozeNudge(); // 1
      engine.snoozeNudge(); // 2
      engine.snoozeNudge(); // 3
      const result = engine.snoozeNudge(); // denied
      expect(result).toBe(-1);
    });

    it('returns -1 when snoozing outside of SOVEREIGN_PRIVACY', () => {
      expect(engine.snoozeNudge()).toBe(-1);
    });

    it('resets snooze count on resume', async () => {
      await engine.engagePrivacy();
      engine.snoozeNudge();
      engine.snoozeNudge();
      await engine.resumeTracking();
      expect(engine.getSnoozeCount()).toBe(0);
    });
  });

  // ── Event System ──────────────────────────────────────────────────────

  describe('Event System', () => {
    it('supports unsubscribing via returned function', async () => {
      const events: EngineEventPayload[] = [];
      const unsub = engine.on(EngineEvent.PRIVACY_ENGAGED, (p) => events.push(p));

      await engine.engagePrivacy();
      expect(events).toHaveLength(1);

      unsub();
      await engine.resumeTracking();
      await engine.engagePrivacy();
      expect(events).toHaveLength(1); // no new events
    });

    it('swallows listener errors without crashing', async () => {
      engine.on(EngineEvent.PRIVACY_ENGAGED, () => {
        throw new Error('bad listener');
      });
      // Should not throw
      await expect(engine.engagePrivacy()).resolves.toBeDefined();
    });
  });

  // ── Diagnostics ───────────────────────────────────────────────────────

  describe('diagnostics()', () => {
    it('returns a complete snapshot', async () => {
      engine.registerTracker(new MockTracker('screen'));
      await engine.engagePrivacy();
      engine.snoozeNudge();

      const diag = engine.diagnostics();
      expect(diag.state).toBe(PrivacyState.SOVEREIGN_PRIVACY);
      expect(diag.snoozeCount).toBe(1);
      expect(diag.maxSnoozeCount).toBe(3);
      expect(diag.nudgeTimerArmed).toBe(true);
      expect(diag.trackers).toEqual([{ name: 'screen', running: false }]);
    });
  });

  // ── Cleanup ───────────────────────────────────────────────────────────

  describe('destroy()', () => {
    it('cancels timers and clears listeners', async () => {
      const events: EngineEventPayload[] = [];
      engine.on(EngineEvent.REVENUE_NUDGE, (p) => events.push(p));

      await engine.engagePrivacy();
      engine.destroy();

      advanceTimers(60_000);
      expect(events).toHaveLength(0);
    });
  });
});
