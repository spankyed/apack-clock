# Won't Do: Unconditional Wall Observation on `resume()` (Option A)

**Status:** Declined (`2026-12-09`, evaluated against `62b9d66` and `docs/temporal-contract.md` §3).
**Principle:** Correctness comes from a coherent, explicitly stated contract rather than adding semantic obligations merely for symmetry. Because wall observations can irreversibly latch `said` and admit deadlines, adding an unconditional observation boundary to `resume()` is a behavioral contract change, not an internal cleanup.

---

## Idea

In `@apackdev/clock/deadline-clock` and `@apackdev/clock/exact-clock`, `suspend()` calls `if (deadlines.length > 0) look(raw)` unconditionally before disarming, whereas `resume()` restores active-time anchors (`finishSuspend(suspended, raw)`) and delegates wall observation and timer reconciliation to `arm(raw)`. Because `arm()` returns early when a turn is already queued (`turning === true`) or a callback is actively executing (`running === true`), `resume()` defers wall observation until that turn dispatches (`next()`) or the callback's `finally` block reconciles.

Option A proposed calling `if (deadlines.length > 0) look(raw)` unconditionally inside `resume()` (passing the observed `wall` reading into `arm(raw, wall)`), making `resume()` symmetric with `suspend()` and guaranteeing that `resume()` itself always acts as a wall-observation boundary.

---

## Concrete Scenario

Suppose a wall deadline is scheduled for 9:00 AM (`until(target)`), and a due duration wait (`after(0)`) has already queued a turn (`turning === true`):

| Event | Wall time |
|---|---|
| Clock suspended (`suspend()`) | 8:00 AM |
| Clock resumed (`resume()`) | 9:05 AM |
| System time corrected backward (e.g., NTP step) | 8:55 AM |
| Previously queued turn executes (`next()`) | 8:55 AM |

- **Under Option A (declined):** `resume()` unconditionally observes 9:05 AM while the deadline is pending, latching `said` to 9:05 AM and admitting the deadline immediately; the subsequent backward correction to 8:55 AM cannot revoke that eligibility.
- **Under Option B (adopted):** `resume()` immediately restores active-time accounting and requests reconciliation. Because a turn is already queued, wall observation defers until that turn executes, observing 8:55 AM and leaving the deadline pending.

Neither outcome is mathematically incorrect; they express different contracts.

---

## Why We Are Not Doing It

- **Separation of responsibilities:** `apack-clock` separates **active-time accounting** (controlled directly by `suspend()` / `resume()`) from **observing and servicing pending work** (`arm()` / `next()`). When a turn is already queued or a callback is already finishing, the controller already has an imminent servicing point to observe `wall` and arbitrate pending work; restoring active-time accounting does not require an extra mandatory observation boundary.
- **Meaningful behavioral change without demonstrated need:** Adding an unconditional wall read to `resume()` changes which deadlines become eligible on identical call sequences, invalidates the pinned coupled-observation regression test in `tests/support/numerical-corpus.ts` (`until(100) / after(0) / suspend() / setWall(200) / resume() / setWall(0) / next()`), and alters both deadline-capable production controllers (`src/deadline-clock/clock.ts`, `src/exact-clock/clock.ts`) with no demonstrated application requirement.
- **Honest contract documentation instead:** The genuine tradeoff of Option B — that whether a transient wall crossing is observed across `resume()` can depend on whether a turn is already queued or a callback is actively executing — is explicitly documented in [docs/temporal-contract.md](../temporal-contract.md) §3 rather than concealed.

---

## Revisit Only If

1. A concrete host integration requires `resume()` itself (independent of queued turns or running callbacks) to act as an irreversible wall-observation barrier across transient post-wake clock corrections, **and**
2. The contract update, coupled-observation conformance tests, both deadline-capable controllers (`deadline-clock` and `exact-clock`), and source-bound mutation ledger (`mutation-equivalents.json`) are updated together as an explicit behavioral revision.
