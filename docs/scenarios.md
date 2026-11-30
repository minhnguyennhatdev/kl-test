# Scenarios and evidence

Every scenario in the [36-row test matrix](build-plan.md#5-test-matrix), what
proves it, and how to run that proof yourself. Nothing on this page is a claim
without a command beside it, and every transcript below was captured from a
running stack rather than written by hand.

Captured on 2026-11-30 against `docker compose up --build`, with the seed the
compose file loads.

---

## 1 · Three commands reproduce all of it

```bash
npm test        # unit and property — no Docker
npm run test:int # real PostgreSQL via Testcontainers
npm run race    # the concurrency proof, over HTTP, against docker compose
```

```
 Test Files  14 passed (14)
      Tests  160 passed (160)
   Duration  422ms
```

```
 Test Files  6 passed (6)
      Tests  83 passed (83)
   Duration  15.41s
```

```
  24 simultaneous bookings for 2026-12-01T08:00:00.000Z
  availability says capacity is 4

  201 booked    4
  409 refused   20
                  20 × no-bay-available
  wall clock    1654 ms

  PASSED
    - winners matched the advertised capacity exactly
    - the database holds no double-booked technician, bay or vehicle
    - 20 losers were told why, in machine-readable form
```

`npm run lint` and `tsc --noEmit` are clean. CI runs all four on every push.

### Where the 243 tests live

| Suite | Tests | What it covers |
|---|---|---|
| `domain/*.spec.ts` | 131 | the rules, with no I/O and no Docker |
| `dtos/*.spec.ts` | 19 | the request and response contracts |
| `openapi.document.spec.ts` | 7 | the generated contract, and that it has not drifted |
| `range.spec.ts` | 3 | the `tstzrange` helpers |
| `booking.int-spec.ts` | 27 | the write path |
| `lifecycle.int-spec.ts` | 19 | cancel, reschedule, no-show, alternatives |
| `availability.int-spec.ts` | 12 | the read path |
| `appointment-constraints.int-spec.ts` | 12 | the invariant, in SQL, with no application code |
| `reference.int-spec.ts` | 7 | the data a booking is assembled from |
| `paging.int-spec.ts` | 6 | limit, offset and a total that counts the filter |

`reference` and `paging` were written after the matrix and have no scenario ids.

---

## 2 · The matrix, scenario by scenario

★ marks the scenarios that appear in the [video](video-script.md).

| ID | Scenario | Proved by |
|---|---|---|
| A1 | Standard booking, ample capacity → technician + bay assigned | [`booking:62`](../tests/modules/scheduling/booking.int-spec.ts#L62) assigns a qualified technician and a capable bay |
| A2 ★ | Browse availability, book an offered slot | [`availability:65`](../tests/modules/scheduling/availability.int-spec.ts#L65) four tests: offers the grid, books from it, stops offering it, counts what is left |
| A3 | Specialist job needs an EV-HV technician **and** an EV-charger bay | [`qualification:15`](../tests/modules/scheduling/domain/qualification.spec.ts#L15) · [`booking:74`](../tests/modules/scheduling/booking.int-spec.ts#L74) · [`availability:158`](../tests/modules/scheduling/availability.int-spec.ts#L158) |
| A4 ★ | Back-to-back 09:00–10:00 then 10:00–11:00 must **succeed** | [`time-slot:10`](../tests/modules/scheduling/domain/time-slot.spec.ts#L10) · [`constraints:49`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L49) |
| B1 | Technician free, no bay → `no-bay-available` | [`booking:208`](../tests/modules/scheduling/booking.int-spec.ts#L208) |
| B2 | Bay free, no *qualified* technician → `no-qualified-technician` | [`booking:187`](../tests/modules/scheduling/booking.int-spec.ts#L187) |
| B3 | Tail overlap: the start is free, the duration does not fit | [`time-slot:37`](../tests/modules/scheduling/domain/time-slot.spec.ts#L37) · [`constraints:75`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L75) |
| B4 ★ | N concurrent requests for the last slot → one row | [`constraints:211`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L211) twelve inserts, eleven `23P01` · [`booking:357`](../tests/modules/scheduling/booking.int-spec.ts#L357) · [`scripts/race.ts`](../scripts/race.ts) |
| B5 | Greedy assignment falsely rejects a feasible pair | [`lifecycle:381`](../tests/modules/scheduling/lifecycle.int-spec.ts#L381) — a test that **documents a known limitation** |
| B6 | A turnaround buffer rejects a literally adjacent booking | [`time-slot:78`](../tests/modules/scheduling/domain/time-slot.spec.ts#L78) · [`booking-policy:35`](../tests/modules/scheduling/domain/booking-policy.spec.ts#L35) · [`constraints:119`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L119) |
| B7 | A skill nobody holds is permanent, not "try later" | [`booking:218`](../tests/modules/scheduling/booking.int-spec.ts#L218) skill · [`booking:224`](../tests/modules/scheduling/booking.int-spec.ts#L224) equipment |
| C1 | Starts before the dealership opens | [`opening-hours:82`](../tests/modules/scheduling/domain/opening-hours.spec.ts#L82) · [`booking:258`](../tests/modules/scheduling/booking.int-spec.ts#L258) |
| C2 | Starts open, finishes after closing | [`opening-hours:88`](../tests/modules/scheduling/domain/opening-hours.spec.ts#L88) · [`booking:264`](../tests/modules/scheduling/booking.int-spec.ts#L264) |
| C3 | Closed day — weekly, or a dated closure | [`opening-hours:43`](../tests/modules/scheduling/domain/opening-hours.spec.ts#L43) · [`availability:146`](../tests/modules/scheduling/domain/availability.spec.ts#L146) |
| C4 | A shift ends mid-service | [`availability:123`](../tests/modules/scheduling/domain/availability.spec.ts#L123) · [`booking-policy:134`](../tests/modules/scheduling/domain/booking-policy.spec.ts#L134) |
| C5 ★ | DST: a 2h job from 01:30 on the clocks-change morning | [`zone:79`](../tests/modules/scheduling/domain/zone.spec.ts#L79) |
| C6 | A start in the past | [`booking-policy:59`](../tests/modules/scheduling/domain/booking-policy.spec.ts#L59) |
| C7 | Minimum lead time and maximum horizon | [`booking-policy:65`](../tests/modules/scheduling/domain/booking-policy.spec.ts#L65) including the boundary · [`booking:270`](../tests/modules/scheduling/booking.int-spec.ts#L270) |
| C8 | A service spanning two calendar days | [`booking-policy:97`](../tests/modules/scheduling/domain/booking-policy.spec.ts#L97) |
| D1 ★ | Cancel → the slot is immediately rebookable | [`lifecycle:79`](../tests/modules/scheduling/lifecycle.int-spec.ts#L79) six tests · [`constraints:138`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L138) in SQL alone |
| D2 | Reschedule is atomic and ignores the slot it is vacating | [`lifecycle:189`](../tests/modules/scheduling/lifecycle.int-spec.ts#L189) nine tests |
| D3 | A no-show does **not** free the slot | [`lifecycle:173`](../tests/modules/scheduling/lifecycle.int-spec.ts#L173) · [`constraints:155`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L155) |
| D4 | Overrun cascade | **nothing.** Not built — see §5 |
| D5 | Illegal status transitions | [`appointment-status:33`](../tests/modules/scheduling/domain/appointment-status.spec.ts#L33) every illegal pair · [`lifecycle:141`](../tests/modules/scheduling/lifecycle.int-spec.ts#L141) |
| E1 | Unknown VIN, or a vehicle this dealership does not hold | [`booking:232`](../tests/modules/scheduling/booking.int-spec.ts#L232) · [`booking:238`](../tests/modules/scheduling/booking.int-spec.ts#L238) without admitting it exists |
| E2 | A service type this dealership does not offer | [`booking:244`](../tests/modules/scheduling/booking.int-spec.ts#L244) |
| E3 | The same vehicle in two places → the database refuses | [`constraints:104`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L104) · [`booking:278`](../tests/modules/scheduling/booking.int-spec.ts#L278) |
| E4 ★ | A duplicate submit replays and creates nothing | [`booking:294`](../tests/modules/scheduling/booking.int-spec.ts#L294) five tests, including the retry of a booking that took the last pair — see §4 |
| E5 | Malformed input, every problem reported at once | [`time-slot:51`](../tests/modules/scheduling/domain/time-slot.spec.ts#L51) · [`book-appointment.dto:33`](../tests/modules/scheduling/dtos/book-appointment.dto.spec.ts#L33) |
| F1 | Technician sickness | shares F2's blackout path; bulk reassignment is out of scope |
| F2 | A bay blackout behaves exactly like a booking | [`availability:143`](../tests/modules/scheduling/availability.int-spec.ts#L143) removes the starts it covers, and no others |
| F3 | Dealer A cannot read or book dealer B | [`availability:225`](../tests/modules/scheduling/availability.int-spec.ts#L225) · [`booking:250`](../tests/modules/scheduling/booking.int-spec.ts#L250) · [`lifecycle:153`](../tests/modules/scheduling/lifecycle.int-spec.ts#L153) · [`lifecycle:313`](../tests/modules/scheduling/lifecycle.int-spec.ts#L313) |
| F4 | A week × 12 bays × 20 technicians stays cheap | cut, and replaced by [`availability:201`](../tests/modules/scheduling/availability.int-spec.ts#L201) costs the same for a week as for an hour |
| G1 | A failure mid-booking leaves no row and emits no event | [`booking:103`](../tests/modules/scheduling/booking.int-spec.ts#L103) no row, no event, no claimed key |
| G2 | A conflict on candidate #1 does not poison the transaction | [`booking:432`](../tests/modules/scheduling/booking.int-spec.ts#L432) books the next pair in the same transaction |
| G3 | Stale availability offering a gone slot fails cleanly | [`booking:407`](../tests/modules/scheduling/booking.int-spec.ts#L407) |
| G4 | Two bookings reaching for each other's resources deadlock | [`constraints:243`](../tests/databases/postgres/appointment-constraints.int-spec.ts#L243) the loser retries |
| — | Property: no two accepted bookings for one resource overlap | [`time-slot.property.spec.ts`](../tests/modules/scheduling/domain/time-slot.property.spec.ts) |
| ASM-1 | A preferred technician is a hint, never a guarantee | [`assignment-strategy:24`](../tests/modules/scheduling/domain/assignment-strategy.spec.ts#L24) · [`booking:160`](../tests/modules/scheduling/booking.int-spec.ts#L160) · [`booking:176`](../tests/modules/scheduling/booking.int-spec.ts#L176) never over qualification |
| ASM-3 | A refusal carries the nearest bookable alternatives | [`lifecycle:326`](../tests/modules/scheduling/lifecycle.int-spec.ts#L326) and offers none when the job is impossible |

---

## 3 · The same scenarios, over HTTP

Captured end to end against `docker compose`. The dealership is the seeded
`11111111-…`, the date a Wednesday in December, and `jq` trims each response to
the fields under discussion.

### A2 · browse, then book what was offered

```
GET  /dealerships/{id}/availability?serviceTypeCode=EV_BATTERY_HEALTH
{"startsAt":"2026-12-09T08:00:00.000Z","endsAt":"2026-12-09T10:00:00.000Z","technicians":1,"serviceBays":1,"capacity":1}

POST /appointments  EV_BATTERY_HEALTH 2026-12-09T08:00Z  ->  201
{"id":"719ba025-…","status":"CONFIRMED","technician":"Aisha Bello","bay":"Bay 4 — EV","from":"2026-12-09T08:00:00.000Z","to":"2026-12-09T10:00:00.000Z"}
```

The request named a vehicle, a service, a dealership and a time. It did **not**
name a technician or a bay; the system assigned the only pair that can do an EV
battery check. Re-reading the same slot:

```
{"startsAt":"2026-12-09T08:00:00.000Z","endsAt":"2026-12-09T10:00:00.000Z","technicians":0,"serviceBays":0,"capacity":0}
```

Still listed, at capacity 0. "Ten o'clock is taken" and "we are shut at ten" are
different answers and the grid keeps them apart.

### B2 + G3 · a second client books the slot its list is still showing

```
POST /appointments  the same start, a different car  ->  409
{"type":"no-qualified-technician","status":409,
 "detail":"Every qualified technician is busy or off shift for that slot",
 "qualifiedTechnicians":1,
 "alternatives":[{"startsAt":"2026-12-09T10:00:00.000Z","capacity":1},
                 {"startsAt":"2026-12-09T10:30:00.000Z","capacity":1},
                 {"startsAt":"2026-12-09T11:00:00.000Z","capacity":1}]}
```

This is the whole of [ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)
in one exchange: the read was true when it was drawn, the write is what decides,
and the refusal is useful rather than merely correct. The first alternative starts
at exactly 10:00 — the instant the booking that won ends, because adjacency is not
overlap. Every alternative is filtered to `capacity > 0`; offering a full slot to
someone who has just lost a race would be worse than offering nothing.

### ASM-3 · book the alternative the refusal carried

```
POST /appointments  2026-12-09T10:00:00.000Z  ->  201
{"id":"9402df57-…","status":"CONFIRMED","technician":"Aisha Bello","bay":"Bay 4 — EV","from":"2026-12-09T10:00:00.000Z","to":"2026-12-09T12:00:00.000Z"}
```

### E3 · the same car, an overlapping time, a different job

```
POST /appointments  INTERIM_SERVICE 2026-12-09T09:00Z  ->  409
{"type":"vehicle-already-booked","status":409,
 "detail":"This vehicle already has an appointment that overlaps the requested time"}
```

A different technician and a different bay were free. The vehicle exclusion
constraint is what refused it — a car cannot be on two ramps at once.

### D1 · cancel, and read the slot again

```
the slot while it is held:
{"startsAt":"2026-12-09T08:00:00.000Z","technicians":0,"serviceBays":0,"capacity":0}

POST /appointments/{id}/cancellation  ->  200
{"id":"1ccab871-…","status":"CANCELLED"}

the same slot, immediately after:
{"startsAt":"2026-12-09T08:00:00.000Z","technicians":1,"serviceBays":1,"capacity":1}

a retried cancellation  ->  200
{"id":"1ccab871-…","status":"CANCELLED"}
```

No second code path frees the slot: `WHERE (status <> 'CANCELLED')` on the
exclusion constraints means the row stops conflicting the moment it commits.
Cancelling asks for a *state*, so a retry answers 200 rather than 409.

### D2 · reschedule keeps the appointment's identity

```
POST  /appointments  FULL_SERVICE 09:00  ->  201
{"id":"83b6aa15-…","technician":"Dave Okafor","from":"2026-12-09T09:00:00.000Z","to":"2026-12-09T11:00:00.000Z"}

PATCH /appointments/{id}  desiredStart 10:00  ->  200
{"id":"83b6aa15-…","technician":"Dave Okafor","from":"2026-12-09T10:00:00.000Z","to":"2026-12-09T12:00:00.000Z","movedFrom":"2026-12-09T09:00:00.000Z"}
```

The same id, so a booking reference already given to a customer stays valid, and
the move does not collide with the slot it is vacating — Postgres checks an
exclusion constraint against *other* rows only.

### E1, E2, C7 · the refusals that are not about capacity

```
unknown VIN               ->  404  {"type":"vehicle-not-found","detail":"No vehicle with that VIN is registered to a customer of this dealership"}
service not offered here  ->  422  {"type":"service-not-offered","detail":"This dealership does not offer BODY_REPAIR"}
inside the lead time      ->  422  {"type":"lead-time-violation","detail":"An appointment must be booked at least 120 minutes ahead"}
```

409 is "not then" and carries alternatives. 422 is "not ever", and carries none,
because there is no later time at which this dealership starts offering body
repair. A client branches on `type`, never on the English.

### E5 · every problem at once

```
POST /appointments  ->  400
{"type":"bad-request","status":400,
 "detail":["dealershipId: Invalid GUID",
           "vin: Too small: expected string to have >=5 characters",
           "serviceTypeCode: Too small: expected string to have >=1 characters",
           "desiredStart: Invalid ISO datetime"]}
```

### F3 · a scope that is not the caller's

```
GET /dealerships/22222222-…/availability  ->  403
{"type":"dealership-scope-violation","status":403,"detail":"You cannot read another dealership’s diary"}
```

### The business metrics, after all of the above and one `npm run race`

```
appointments_created_total{service_type="EV_BATTERY_HEALTH"} 7
appointments_created_total{service_type="INTERIM_SERVICE"} 6
appointments_created_total{service_type="MOT"} 1
appointments_created_total{service_type="FULL_SERVICE"} 2
booking_conflicts_total{reason="no-qualified-technician"} 5
booking_conflicts_total{reason="vehicle-already-booked"} 2
booking_conflicts_total{reason="lead-time-violation"} 2
booking_conflicts_total{reason="outside-opening-hours"} 2
booking_conflicts_total{reason="idempotency-key-reused"} 1
booking_conflicts_total{reason="no-bay-available"} 20
bay_utilisation_ratio{dealership="11111111-1111-1111-1111-111111111111"} 0.1111111111111111
```

Conflicts are counted *by reason*, because a spike in `no-bay-available` and a
spike in `lead-time-violation` are different pages at three in the morning.

---

## 4 · What capturing this found

Writing this page broke E4. The scenario had a passing test and an ADR saying
retries were safe; running it against a live stack said otherwise.

### What it did

With a service several technicians can do, a retry replayed correctly. With
`EV_BATTERY_HEALTH` — one qualified technician, one capable bay, so the booking
took the last pair — the client got someone else's answer:

```
POST /appointments  EV_BATTERY_HEALTH 2026-12-09T08:00Z ->  201  {"id":"acaf65ca-…","status":"CONFIRMED"}
POST /appointments  the same key, the same body         ->  409  {"type":"no-qualified-technician"}
```

`book()` planned a technician–bay pair *before* anything read the idempotency
table: the key was claimed and replayed inside `createAppointment`, which the
planner stands in front of. When the original booking consumed the last pair the
planner refused the retry first — and a planner cannot tell a retry from a rival.
Only the key can.

The test at [`booking:295`](../tests/modules/scheduling/booking.int-spec.ts#L295)
passed throughout, because its fixture has spare capacity and the replay path was
always reachable in it. A double-clicked button on a specialist job — the case
idempotency exists for — was the case that did not work.

### What it does now

`book()` reads the key before it plans anything and answers from it when the key
is `COMPLETED`
([`booking-service.implement.ts:91`](../src/modules/scheduling/implements/booking-service.implement.ts#L91)).
The transactional claim is untouched and still does the real work: an uncommitted
claim is invisible to that read, so two simultaneous retries still meet at the
unique index rather than at the lookup. One primary-key read per booking buys it.

```
POST /appointments  EV_BATTERY_HEALTH 2026-12-09T08:00Z ->  201  {"id":"45f7052a-…","status":"CONFIRMED"}
POST /appointments  the same key, the same body         ->  200  {"id":"45f7052a-…","status":"CONFIRMED"}
POST /appointments  the same key, a different car       ->  422  {"type":"idempotency-key-reused"}
POST /appointments  a fresh key, the same full slot     ->  409  {"type":"no-qualified-technician"}
```

The last line is the point of the other three: a genuine rival for a full slot is
still refused exactly as before. The fix recognises retries, it does not swallow
conflicts.

Two tests now cover it, and both fail if the lookup is removed —
[`booking:312`](../tests/modules/scheduling/booking.int-spec.ts#L312) replays
although the booking took the last pair, and
[`booking:334`](../tests/modules/scheduling/booking.int-spec.ts#L334) keeps a
reused key an `idempotency-key-reused` rather than letting the full slot answer
for it. [ADR 0004](adr/0004-idempotent-booking.md) carries the amendment.

### Why the suite missed it

The matrix in [`build-plan.md`](build-plan.md#5-test-matrix) sets the gate: no
rule is accepted until a test exists that fails when the rule is removed. E4's
test met that gate — delete the idempotency table and it goes red. What it did
not do is vary the *resource pressure* around the rule, and that was the axis the
bug lived on. A fixture chosen for comfort tests the comfortable case.

---

## 5 · The rows with no test, and why

| ID | Why there is no evidence |
|---|---|
| D4 · overrun cascade | Not built. A job that runs long should push the rest of the bay's day; deciding *what* it pushes is a product question this brief does not answer, and guessing it would be worse than leaving the seam. Listed in the README's known limitations. |
| F1 · technician sickness | The blackout path F2 proves is the same path — a blackout over a technician removes their starts exactly as a bay's does. What is missing is *bulk reassignment* of the appointments already booked against them, which is out of scope and said so. |
| F4 · a week × 12 bays × 20 technicians | Cut, because a wall-clock assertion on a laptop measures the laptop. Replaced by a test that pins the thing that actually degrades: the **number of queries**, which is fixed whether the window is an hour or a week. |
| B5 · greedy assignment | Has a test, but it asserts the *limitation*: assignment is greedy and the candidate list is capped, so a feasible pair beyond the cap is missed. The test fails if that ever silently changes. |

---

## 6 · Evidence that is not a test

| | |
|---|---|
| [`docs/api/openapi.json`](api/openapi.json) | Generated from the Zod schemas that validate requests, so the contract cannot describe something the service does not accept. A unit test regenerates it and fails if the committed file has drifted. |
| <http://localhost:3000/harness> | A one-file client served by the API. Browse, book, watch a slot go to capacity 0, cancel it back. Two tabs reproduce the race by hand. |
| [`kl-test-ui`](https://github.com/minhnguyennhatdev/kl-test-ui) | The Next.js front end: filters in the URL, server-side paging, full slots greyed out, refusals as toasts carrying their alternatives and correlation id. |
| `x-correlation-id` | On every response, including every problem document above, and on every log line the request produced. |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Lint, types, unit, integration — in that order, on every push. The integration job brings up its own PostgreSQL through Testcontainers, so it is the same database the suite uses locally. |
| [`docs/ai-collaboration.md`](ai-collaboration.md) | A dated log written while building, including the three times the AI was confidently wrong and what caught it. |
