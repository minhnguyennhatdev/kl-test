# Video script — 8 minutes

A shot list, not a speech. Every command below is real and has been run; nothing
here needs to be mocked or edited around.

**Before recording:** `docker compose down -v && docker compose up --build -d`,
wait for `/readyz`, and have three things open — a terminal, the harness at
<http://localhost:3000/harness>, and `docs/adr/`.

---

### 0:00 — 0:45 · The one hard thing

> "A service department sells technician hours in a bay. Both are scarce, both are
> needed for the whole job. The brief says: before confirming, check a bay *and* a
> qualified technician are free. Written the obvious way that's a check-then-act
> race — two advisors both check, both see free, both book."

Draw it. Say plainly: **this is the only genuinely hard thing in the scenario, and
it is also the default output of a code generator.** Everything else is CRUD.

### 0:45 — 2:00 · Where the invariant lives

Open `migrations/0004_appointments.sql`. Show the three `EXCLUDE` constraints.

> "It isn't in the service layer. It's in the schema. A double-booked technician,
> bay or vehicle is unrepresentable — from this service, from a future admin tool,
> from a migration, from psql at 2am."

Point at `WHERE (status <> 'CANCELLED')` — that one predicate is what makes a
cancellation free the slot instantly, with no second code path.

Point at the half-open range `[start, end)`.

> "Half-open is load-bearing. 9-to-10 and 10-to-11 are adjacent, not overlapping.
> Make the upper bound inclusive and every back-to-back booking in the workshop is
> rejected."

### 2:00 — 3:15 · Prove it, with no application code

```bash
npm run test:int -- appointment-constraints
```

> "M1 was the schema and these tests, before a line of application code. They
> contain none — they're SQL against a real PostgreSQL in Testcontainers. Twelve
> simultaneous inserts for the last slot: one wins, eleven get 23P01."

Scroll to `G4 · deadlocks when two bookings reach for each other's resources`.

> "And this one is why the write path retries whole transactions rather than just
> candidate pairs."

### 3:15 — 5:00 · The demo

Harness. Pick a date, **Find slots**.

> "Availability is advisory and says so. Capacity four means four of these could be
> booked at once. Times are the dealership's clock, not mine — I'm seven hours
> ahead of Reading and the server knows which of us is right."

Book one. Watch capacity drop 4 → 3 on the overlapping rows.

Book the same vehicle into an overlapping slot → `409 vehicle-already-booked`.

> "Problem+JSON, RFC 9457. The client branches on `type`, never on the English."

Switch to **EV battery health** — one qualified technician, one EV bay, so every
row reads capacity 1. **Find slots**, and leave that list on screen.

Now take 08:00 from the terminal, behind the harness's back. A second client is
the entire point:

```bash
DATE=2026-12-09                                 # the date showing in the harness
DEALER=11111111-1111-1111-1111-111111111111

curl -sS -X POST localhost:3000/api/v1/appointments \
  -H 'content-type: application/json' \
  -H "x-dealership-id: $DEALER" \
  -H "idempotency-key: $(uuidgen)" \
  -d "{\"dealershipId\":\"$DEALER\",
       \"vin\":\"KMHC851HFNU000003\",
       \"serviceTypeCode\":\"EV_BATTERY_HEALTH\",
       \"desiredStart\":\"${DATE}T08:00:00Z\"}"
```

London is on UTC in December, so `08:00Z` is the 08:00 on the board. Record
between late March and late October and you must send `+01:00` instead, or you
will quietly book the wrong hour.

Two harness tabs do the same job if you would rather not cut to a terminal: book
08:00 in one, then click 08:00 in the other.

Now **don't refresh the harness.** Pick the Corsa, click the 08:00 row it is
still showing, and book.

> "That list was true when it was drawn, and it isn't any more. Availability is a
> read, and every read is slightly historical — so the write is the one that
> decides. 409 `no-qualified-technician`, carrying the three nearest bookable
> starts. The advisor offers one while the customer is still on the phone. And
> the first of them begins at exactly ten — the instant the booking that beat us
> ends. Adjacent is not overlapping, all the way out to the UI."

Say why it took two clients, because it is the design rather than a limitation:
the moment the harness re-reads, 08:00 comes back at capacity 0, greyed, with its
button disabled. There is no bookable row left to click unless someone takes it
while you are looking at the old list — which is exactly the situation the
booking path exists to lose safely. ADR 0003, in one gesture.

Point at the greyed row while you are there: it is still listed. "Taken" and "we
are closed" are different answers, and an advisor on the phone needs both.

Click **10:00** in the alternatives — it books. Cancel both; the rows come back.

### 5:00 — 6:15 · The race, for real

```bash
RACE_ATTEMPTS=24 npm run race
```

> "Twenty-four simultaneous bookings for one slot, over HTTP, through everything a
> real client touches. Availability advertised capacity four. Four got in. Twenty
> were told why, in machine-readable form. And then the script asks the *database*
> — not the service that just wrote to it — whether any technician, bay or vehicle
> is double-booked. Zero."

> "This script is committed. It isn't a demo I rehearsed; it's a test you can
> re-run, and it found three real bugs while I was building this."

### 6:15 — 7:00 · Operability

```bash
curl -s localhost:3000/metrics | grep -E 'booking_conflicts|bay_utilisation'
```

> "`booking_conflicts_total` by reason, because a spike in `slot-unavailable` and a
> spike in `no-bay-available` are different pages. `bay_utilisation_ratio` is the
> business number: sold bay-minutes over sellable ones, per dealership, in its own
> time zone."

Show a failing request's `x-correlation-id`, then the same id in the logs.

`/readyz` → mention it reports *pending migrations*, so a replica ahead of the
schema refuses traffic rather than failing bookings.

### 7:00 — 8:00 · How it was built, and what I'd fix

Open `docs/ai-collaboration.md`.

> "This was built with AI, and the log is the honest version. Three entries matter."

1. **`z.uuid()` vs `z.guid()`** — 152 green tests, and the first real HTTP request
   returned 400. The fixtures and the code shared the same wrong assumption.
   *Tests written alongside code inherit its blind spots.*
2. **The Postgres probe** — I reasoned my way to a confident, wrong conclusion
   about MVCC and a two-statement workaround. A twenty-line probe against a real
   database overturned it in two minutes. *The database was sitting right there.*
3. **Deterministic fixture ids** — fixing a flake immediately exposed an
   intermittent 500 the randomness had been hiding.

End on the limitations, from the README: greedy assignment past the pair cap, no
overrun cascade, an outbox with no relay.

> "Those are written down, not discovered. If I had another week, the first one is
> a matching pass over the whole candidate set."
