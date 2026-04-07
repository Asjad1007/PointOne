# PointOne — Privacy Sovereignty Engine

A deterministic privacy state machine for enterprise law firms. Always-on activity monitoring with a one-click "Hard Kill" privacy toggle, 60-minute countdown nudge, and full session logging.

---

## Quick Start

```bash
git clone https://github.com/Asjad1007/PointOne.git
cd PointOne
npm install
npm run demo       # demo mode — nudge fires in 15s so you can see the full flow
```

> **`npm start`** runs in production mode (60-min privacy timeout, 30-min snooze).
> **`npm run demo`** shortens timers to 15s/10s so reviewers can see the nudge and snooze cycle immediately.
> **`npm test`** runs 31 unit tests against the core engine.

### What You'll See

1. A small floating pill appears in the **top-right corner** of your screen (stays on top of everything)
2. It says **"Private Mode: Off"** — monitoring is active, captures are streaming to your terminal
3. **Click the toggle** → privacy engages, dot turns purple, countdown starts
4. **After 15s** (demo) → nudge alert pops up: "Resume Tracking" or "Snooze 30 min"
5. **Click snooze** → 10s countdown, then alerts again
6. **Click resume** (or toggle off manually) → monitoring restarts
7. Check `logs/` for the timestamped session file

---

## Table of Contents

- [Quick Start](#quick-start)
- [The Problem](#the-problem)
- [The Solution](#the-solution)
- [Architecture](#architecture)
- [Desktop Overlay](#desktop-overlay)
- [Nudge System](#nudge-system)
- [Activity Log Output](#activity-log-output)
- [Core Engine (TypeScript)](#core-engine-typescript)
- [Configuration](#configuration)
- [Tests](#tests)

---

## The Problem

Enterprise law firms run always-on monitoring to maximize billable hour capture. But lawyers have an ethical obligation under **ABA Formal Opinion 512** to halt surveillance when handling privileged work — merger negotiations, whistleblower matters, attorney-client calls.

This creates two failure modes:

1. **No kill-switch** → The firm violates privilege and faces malpractice exposure.
2. **Manual pause with no reminder** → A partner billing $800/hr forgets to resume. Two hours of forgotten tracking = $1,600 in lost revenue. Across a 200-attorney firm, annualized leakage exceeds **$2M**.

## The Solution: The "Revenue Safety Nudge"

A standard pause toggle is fundamentally flawed—human memory is fallible, especially during deep legal work. If a lawyer relies entirely on their memory to turn tracking back on, they will inevitably forget, bleeding revenue for the rest of the day.

PointOne can solve this by pairing a **deterministic privacy automaton** with an automated **Revenue Safety Nudge**.

Monitoring runs continuously by default. When a lawyer needs to go dark, they flip a single "Hard Kill" toggle. Every data-ingestion process halts atomically. But instead of leaving it to chance, a background countdown starts immediately. 

After 60 minutes, the system proactively disrupts the "forgotten toggle" state and nudges the lawyer:

**Why this is a game-changer for law firms:**
- **Builds Trust with AI-Skeptical Lawyers:** Many lawyers are inherently distrustful of "always-on" AI monitoring, frequently expressing concerns (on Reddit and software reviews) about sensitive client data leakage. Giving them a genuine, absolute "Hard Kill" switch reassures them they have sovereign control over their privacy when they need it most.
- **Zero Malpractice Exposure:** Instantly fulfills ABA ethical obligations with an ironclad, undeniable kill-switch.
- **Mathematically Capped Leakage:** By forcing a prompt after 60 minutes, the firm's maximum "forgotten tracking" time is strictly capped. You never lose a half-day of billable tracking just because a partner took a phone call and forgot to flip a switch back.
- **Respects Autonomy:** The snooze feature means we never forcefully resume tracking on a lawyer who is *actually* still in a privileged session—we just gently verify they haven't forgotten.

```
┌──────────┐  toggle on   ┌─────────────────────┐
│  ACTIVE  │ ───────────► │  SOVEREIGN_PRIVACY  │
│          │ ◄─────────── │                     │
└──────────┘  toggle off  └─────────────────────┘
                                  │
                                  ├─ All capture HALTED
                                  ├─ 60-min countdown ARMED
                                  └─ Snoozeable (30 min)
```

No partial states. No race conditions. Full shutdown.

## Architecture

```
├── main.js                  # Electron main — state machine, capture loop, nudge timer
├── preload.js               # IPC bridge (contextIsolation)
├── renderer/
│   ├── overlay.html         # Always-on-top floating toggle (screen-saver window level)
│   └── alert.html           # Revenue Safety Nudge dialog
├── src/
│   ├── PrivacyEngine.ts     # Core state machine (framework-agnostic, zero deps)
│   └── PrivacyEngine.test.ts  # 31 unit tests
├── logs/                    # Session logs (auto-created at runtime)
└── package.json
```

**Two layers by design:**

- **`src/PrivacyEngine.ts`** — Pure TypeScript state machine with typed events, tracker registry, and snooze logic. No Electron dependency. Drop into any Node.js service, VS Code extension, or background daemon.
- **`main.js` + `renderer/`** — Electron desktop agent that wires the engine to a real UI overlay and macOS window capture via osascript.

## Desktop Overlay

A frameless, transparent pill sits in the top-right corner of every screen, every workspace, every fullscreen app (`screen-saver` window level on macOS).

| State | Overlay |
|---|---|
| **Monitoring** (default) | Muted slate dot · `Private Mode: Off` · toggle left |
| **Privacy engaged** | Purple pulsing dot · `Private Mode: On · 58:42` · toggle right |

The overlay is draggable. The file icon opens the `logs/` directory.

## Nudge System

When privacy has been active for 60 minutes (15s in demo mode), a centered dialog appears:

- **Resume Tracking** → kills privacy, restarts capture
- **Snooze 30 min** → extends privacy, rearms the countdown

This fires again after each snooze until the lawyer resumes.

## Activity Log Output

Every session writes a timestamped log to `logs/`. Here's an actual capture from a live demo:

```
════════════════════════════════════════════════════════════════
  PointOne — Activity Session Log
  Started: 2026-04-07T05:15:47.224Z
  Capture Interval: 1000ms
  Mode: Always-On Monitoring (Privacy toggle available)
════════════════════════════════════════════════════════════════

[00:00:00.006] ▶ MONITORING: Active — capturing every 1000ms
[00:00:05.729] 📋 CAPTURE: Google Chrome — System Design Simulator
[00:00:09.841] 📋 CAPTURE: Google Chrome — System Design Simulator
[00:00:12.737] 🔒 PRIVACY_ON: Hard-Kill engaged — all capture halted
                  ← zero capture entries during privacy window →
[00:00:22.743] 🔔 NUDGE: 60 min in privacy mode — awaiting response
[00:00:28.093] 🔓 PRIVACY_OFF: Privacy disengaged — monitoring resumed
[00:00:28.094] ▶ MONITORING: Active — capturing every 1000ms
[00:00:29.474] 📋 CAPTURE: Google Chrome
[00:00:38.487] 📋 CAPTURE: Electron — PointOne — PrivacyEngine.ts
[00:00:43.048] 📋 CAPTURE: Electron — PointOne — main.js
[00:00:48.984] 🔒 PRIVACY_ON: Hard-Kill engaged — all capture halted
[00:00:58.985] 🔔 NUDGE: 60 min in privacy mode — awaiting response
[00:01:08.228] 💤 SNOOZED: 30 min snooze extension (#1)
[00:01:10.779] 🔓 PRIVACY_OFF: Privacy disengaged — monitoring resumed
[00:01:12.104] 📋 CAPTURE: Google Chrome — System Design Simulator
```

**Key observations:**
- **Zero captures** between `PRIVACY_ON` and `PRIVACY_OFF` — hard-kill works
- **NUDGE fires deterministically** at the configured interval
- **Snooze** extends privacy and rearms the timer
- **Millisecond timestamps** for audit trails

## Core Engine (TypeScript)

`src/PrivacyEngine.ts` is standalone with zero dependencies. Key API:

| Method | Description |
|---|---|
| `registerTracker(tracker)` | Plug in any `ITracker` implementation |
| `engagePrivacy()` | Atomically stops all trackers, arms nudge timer |
| `resumeTracking()` | Starts all trackers, returns privacy duration |
| `snoozeNudge()` | Resets the countdown |
| `on(event, listener)` | Typed event subscriptions with unsubscribe |
| `diagnostics()` | Full state snapshot for admin dashboards |

The `ITracker` interface is the integration point. In production, implement it for each subsystem: screen capture, keystroke analytics, calendar sync, document access logging.

## Configuration

In `main.js`, top of file:

| Variable | Demo Mode | Production |
|---|---|---|
| `PRIVACY_TIMEOUT_MS` | 15 seconds | 60 minutes |
| `SNOOZE_DURATION_MS` | 10 seconds | 30 minutes |
| `CAPTURE_INTERVAL_MS` | 1 second | 1 second (configurable to ms) |

Demo mode is activated automatically by `npm run demo`. No code changes needed.

## Tests

```
 PASS  src/PrivacyEngine.test.ts
  PrivacySovereigntyEngine
    Initial State ....................................... 4 tests
    Tracker Registration ................................ 5 tests
    engagePrivacy() ..................................... 5 tests
    resumeTracking() .................................... 6 tests
    Nudge Timer ......................................... 7 tests
    Event System ........................................ 2 tests
    diagnostics() ....................................... 1 test
    destroy() ........................................... 1 test

Tests:       31 passed, 31 total
```

---

**Requires:** Node.js 18+ · macOS (uses osascript for window capture)

**License:** Proprietary — PointOne Inc.
