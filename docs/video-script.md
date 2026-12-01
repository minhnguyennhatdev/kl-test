# Video script: shot list, about 9 minutes 35 seconds

A shot list, not a speech. The word-for-word version, with preflight checks and a
troubleshooting table, is [`video-script-full.md`](video-script-full.md). Every
command below is real.

**Before recording:** `docker compose down -v && docker compose up --build -d`,
then wait for `/readyz`. Have these open: a title card or camera, a terminal, the
harness at <http://localhost:3000/harness>, `docs/system-design.md` §1.1,
`migrations/0004_appointments.sql`, `docs/ai-collaboration.md`, and the known
limits at the end of `docs/system-design.md` §8.

| Brief asks for | Segment |
|---|---|
| Introduction to yourself and the scenario | 0:00 |
| System design and implementation highlights | 1:00, 2:30 |
| AI collaboration story (1–2 minutes) | 7:15 (80 s) |
| Demonstration | 3:40, 5:25, 6:35 |
| What you learned, and the challenges | 8:35 |

---

### 0:00 – 0:20 · Who I am, and what I chose

Name, role, one line. "Scenario A, the Unified Service Scheduler, backend: a REST
API on PostgreSQL that books an appointment against a bay and a qualified
technician."

### 0:20 – 1:00 · The one hard thing

Draw two advisors and one slot. "Check, then book" is a race: both check, both see
free, both book. **This is the one genuinely hard thing in the scenario, and the
default output of a code generator.**

### 1:00 – 2:30 · The design, and where the invariant lives

`system-design.md` §1.1 for fifteen seconds. Availability is the read side,
appointment the write side, and the dependency runs one way. The rules are a pure
domain, tested in about a second.

Then `0004_appointments.sql`:

- **The three `EXCLUDE` constraints.** A double booking is a row Postgres refuses
  to store.
- **`WHERE (status <> 'CANCELLED')`.** This one predicate is the whole
  cancellation feature.
- **Half-open `[)`.** Nine-to-ten and ten-to-eleven are adjacent, not overlapping.

### 2:30 – 3:40 · Prove it, with no application code

```bash
npm run test:int -- appointment-constraints
```

Raw SQL against a real PostgreSQL. Twelve simultaneous inserts: one wins, eleven
get `23P01`. Then G4: a deadlock, and why the write path retries whole
transactions.

### 3:40 – 5:25 · The demo

1. Interim service, **Find slots**: capacity 4, shown in the dealership's hours.
2. Golf at 09:00, **Book**: overlapping rows drop from 4 to 3. Car, job and time
   only; the system assigns the rest.
3. Golf at 09:30: `201`. Only the technician and bay are held, not the car, so
   the same vehicle can have a second job.
4. EV battery health, list left on screen. A `curl` takes 08:00 behind its back.
   Corsa at 08:00 from the stale list: `409 no-qualified-technician`, with three
   alternatives, the first at exactly 10:00.
5. Refresh: 08:00 is listed at capacity 0, greyed. "Taken" isn't "closed". Book
   the 10:00 alternative, then cancel everything; the rows come back.

### 5:25 – 6:35 · The race, for real

```bash
RACE_ATTEMPTS=24 npm run race
```

Capacity 4 advertised, 4 booked, 20 told why, and zero double bookings according
to the database itself. A committed test, not a rehearsed demo.

### 6:35 – 7:15 · Operability

`/metrics`: conflicts by reason, and bay utilisation. One correlation id from a
response, then the same id in `docker compose logs`. `/readyz` checks pending
migrations.

### 7:15 – 8:35 · How it was built with AI

**Strategy:** the AI as a design adversary first (36 scenarios, 18 ambiguities);
no rule accepted without a test that fails when the rule is removed; checked by
mutation.

**Three catches:** `z.uuid()` against real seed ids; the twenty-line probe that
overturned a confident argument; predictable fixture ids exposing a hidden
deadlock.

### 8:35 – 9:35 · What I learned, and what was hard

- **Learned:** put the invariant where it can't be skipped; read the log before
  trusting a theory; comfortable fixtures only test the comfortable case.
- **Hardest:** contention. Moving on instead of waiting took the race from ten
  seconds to under two.
- **Broke while writing it up:** a double-click on the last EV slot got a 409;
  the test's fixture had spare capacity. Fixed by reading the key first.
- **Left:** greedy assignment past 8 pairs, no overrun cascade. Next week's first
  job is a matching pass over every candidate.
