# Video script: full recording script, about 9 minutes 35 seconds

This is the word-for-word version of [`video-script.md`](video-script.md). That
file is the shot list; this one says what to say, what is on screen while you
say it, and what to do if a beat goes wrong.

Narration is about 1,390 words: roughly 9 minutes 35 seconds at a calm 145 words
a minute, inside the brief's 5–10 minutes, with room to breathe on the demo.
Every command is real. Nothing needs to be mocked, edited around or
pre-recorded.

**The brief asks the video to cover five things. Here is where each one is:**

| Brief asks for | Segment |
|---|---|
| A brief introduction to yourself and your chosen scenario | 0:00 Who I am, and what I chose |
| A walkthrough of the system design and implementation highlights | 1:00 The design, and where the invariant lives · 2:30 Prove it |
| A summary of the AI collaboration story (1–2 minutes) | 7:15 How it was built with AI (80 s) |
| A brief demonstration of the application | 3:40 The demo · 5:25 The race · 6:35 Operability |
| What you learned, and the challenges you faced | 8:35 What I learned, and what was hard |

---

## Before you press record

### The stack

```bash
docker compose down -v && docker compose up --build -d
until curl -fsS localhost:3000/readyz >/dev/null; do sleep 1; done
curl -s localhost:3000/readyz        # every check "up", migrations included
```

`down -v` matters: it drops the volume, so the seed is fresh and every capacity
on screen matches this script.

### The date

Pick a **weekday at least two days out, inside the seeded shift horizon**. The
script uses `2026-12-09`, a Wednesday. Check three things before recording:

- It isn't a Sunday (closed) or a Saturday (only Liam and Priya work, so the
  capacities below won't match). Not 25 December either, because the seed closes
  it.
- Shifts are seeded for 60 days from the moment the seed ran, while bookings are
  accepted up to 90 days out. Stay inside the 60.
- It's outside the 120-minute lead time, or the first booking fails with a 422
  instead of a 201.

London is on UTC from late October to late March. If you record in that window,
`08:00Z` is 08:00 on the board. If you record in summer, send `+01:00` in every
curl below, or you'll quietly book the wrong hour on camera.

### On screen, in this order of tabs

1. Your camera, or a title card with your name and "Scenario A: the Unified
   Service Scheduler, backend".
2. A terminal, font at 18 pt or larger, prompt trimmed to `$`.
3. The harness at <http://localhost:3000/harness>, with the date already set.
4. `docs/system-design.md`, scrolled to **§1.1 Layers inside the service**.
5. `migrations/0004_appointments.sql`, scrolled to the first `EXCLUDE`.
6. `docs/ai-collaboration.md`.
7. `README.md`, scrolled to **Known limitations**.

### Shell variables, set off camera

```bash
export DATE=2026-12-09
export DEALER=11111111-1111-1111-1111-111111111111
export IONIQ=51111111-0000-0000-0000-000000000003     # Hyundai Ioniq 5, Kwame Osei
```

### The seed, so nothing on screen surprises you

| | |
|---|---|
| Opening hours | Mon–Fri 08:00–18:00, Sat 08:30–13:00, Sun closed (Europe/London) |
| Bays | Bay 1, Bay 2 (lift) · Bay 3 (lift and alignment rig) · Bay 4 EV (lift, EV charger, HV safe zone) |
| Technicians | Dave, Priya, Tomasz, Aisha, Liam, all `GENERAL`. Only **Aisha** holds `EV_HV`. |
| Interim service | 60 min, any general technician, any lift: capacity **4** (four bays bound it) |
| EV battery health | 120 min, Aisha and Bay 4 only: capacity **1** |
| Vehicles | Golf and Transit (Margaret Hale) · Ioniq 5 (Kwame Osei) · Corsa (Elena Novak) |

**A full start stays on the grid at capacity 0, greyed, with its button disabled.**
The demo below relies on that.

---

## 0:00 – 0:20 · Who I am, and what I chose

**Screen:** your camera, or the title card.

**Say** (fill in the brackets):

> Hi, I'm [your name], [your role, and one line about what you work on].
>
> I chose Scenario A, the Unified Service Scheduler, and built the backend: a REST
> API on PostgreSQL that books a service appointment for a vehicle, at a
> dealership, against a service bay and a qualified technician.

---

## 0:20 – 1:00 · The one hard thing

**Screen:** a whiteboard, or a blank slide. Draw two advisors, one slot, and two
arrows that both say "free?" and both come back "yes".

**Say:**

> A service department sells technician hours in a bay. Both are scarce, and a job
> needs both for its whole length.
>
> The brief says: before you confirm, check that a bay and a qualified technician
> are free. Written the obvious way, that's a check-then-act race. Two advisors
> check at the same moment, both see "free", and both book.
>
> That's the one genuinely hard thing in this scenario, and it's exactly what a
> code generator writes by default. So that's where I spent the time.

---

## 1:00 – 2:30 · The design, and where the invariant lives

**Screen:** `docs/system-design.md`, §1.1. Hold it for about fifteen seconds.

**Say:**

> The shape first. Two feature modules. Availability is the read side: which
> times are free. Appointment is the write side: book, move, cancel. Appointment
> depends on availability, never the other way round. Under each module there's
> a pure domain folder with the rules: opening hours, lead time, the status
> machine. No database and no clock, so those tests run in about a second.

**Cut to** `migrations/0004_appointments.sql`. Highlight each `EXCLUDE` as you
name it.

> But the rule that matters isn't in any of that. It's in the schema.
>
> Three exclusion constraints. One technician can't overlap themselves, one bay
> can't overlap itself, and one vehicle can't be in two places at once. A double
> booking isn't something the code checks for. It's a row Postgres refuses to
> store, whether it comes from this service, a future admin tool, a migration,
> or someone in psql at two in the morning.

**Highlight** `WHERE (status <> 'CANCELLED')`.

> This one predicate is the whole cancellation feature. A cancelled row stops
> conflicting the moment it commits. There's no second code path that "frees" a
> slot, so there's no second code path to get wrong.

**Highlight** `'[)'` in the range.

> And the ranges are half-open: start included, end excluded. Nine-to-ten and
> ten-to-eleven are adjacent, not overlapping. Make that upper bound inclusive and
> every back-to-back booking in the workshop gets rejected.

---

## 2:30 – 3:40 · Prove it, with no application code

**Screen:** terminal.

```bash
npm run test:int -- appointment-constraints
```

**While Testcontainers starts (about ten seconds), say:**

> The first milestone was the schema and these tests, before any application code
> existed. They still contain none. It's raw SQL against a real PostgreSQL in a
> container, because the thing under test *is* a Postgres feature. A mock would
> assert nothing.

**When the results land, scroll to the concurrency test.**

> Twelve simultaneous inserts for the last slot. One wins. Eleven get 23P01, an
> exclusion violation.

**Scroll to** `G4 · deadlocks when two bookings reach for each other's resources`.

> And here, two bookings reach for each other's technician and bay in opposite
> order, and Postgres picks a victim. That's why the write path retries whole
> transactions, and why retrying the next candidate inside one transaction needs
> a savepoint.

**If the run fails or Docker is slow:** cut, and use a recording of this command
from a rehearsal. Don't troubleshoot on camera.

---

## 3:40 – 5:25 · The demo

### Browse (3:40)

**Screen:** harness. Service **Interim service**, the chosen date. Click **Find
slots**, and say this while it loads:

> Finding slots. This is a read.

**When the grid appears:**

> Availability is advisory, and says so. Capacity four means four of these could be
> booked at once. Four bays bound it, not five technicians. And these are the
> dealership's hours, not mine. I'm seven hours ahead of Reading, and the server
> knows which of us is right.

### Book, and watch it count down (4:00)

**Pick the Golf. Click 09:00. Book.** The rows that overlap drop from 4 to 3.

> Booked. I named a car, a job and a time, which is exactly what the brief lists.
> Not a technician, not a bay: it assigned them. And the overlapping rows dropped
> from four to three.

### The vehicle constraint (4:15)

**Same Golf, click 09:30, Book.** The result is `409 vehicle-already-booked`.

> Same car, overlapping time. There's a free technician and a free bay. What
> refused it is the vehicle constraint: a car can't be on two ramps.
>
> This is problem-JSON, RFC 9457. The client branches on `type`, never on the
> English.

### The race a list can't see (4:30)

**Switch to EV battery health. Find slots.** Every row reads capacity 1.

> EV battery health: one qualified technician, one EV bay, so every row is
> capacity one. I'm going to leave this list on screen and not refresh it.

**Cut to the terminal** and run:

```bash
curl -sS -X POST localhost:3000/api/v1/appointments \
  -H 'content-type: application/json' \
  -H "x-dealership-id: $DEALER" \
  -H "idempotency-key: $(uuidgen)" \
  -d "{\"dealershipId\":\"$DEALER\",\"vehicleId\":\"$IONIQ\",
       \"serviceTypeCode\":\"EV_BATTERY_HEALTH\",
       \"desiredStart\":\"${DATE}T08:00:00Z\"}"
```

> That's a second client, another advisor, taking eight o'clock behind the
> harness's back.

**Back to the harness. Don't refresh.** Pick the **Corsa**, click the **08:00** row
the list is still showing, and **Book**.

The result is `409 no-qualified-technician`, with three alternatives.

> That list was true when it was drawn. It isn't any more. Every read is slightly
> historical, so the write is the one that decides.
>
> 409, no qualified technician, and it carries the three nearest times that *are*
> bookable, so the advisor can offer one while the customer's still on the phone.
> Look at the first one: ten o'clock exactly, the instant the booking that beat
> us ends. Adjacent isn't overlapping, all the way out to the UI.

**Refresh now.** 08:00 comes back at capacity 0, greyed, button disabled.

> The moment the harness re-reads, eight o'clock is greyed out. There's nothing
> left to click. The only way to lose is to act on an old list, and that's exactly
> the case the booking path exists to lose safely.
>
> And notice it's still *listed*. "Taken" and "we're closed" are different
> answers, and an advisor on the phone needs both.

### Take the alternative, then give it all back (5:10)

**Click 10:00 in the alternatives.** The result is 201. **Cancel** each booking from
the list; the rows come back.

> The alternative books. And cancelling puts every row straight back. That's the
> one predicate from the migration, doing its job.

**Two-tab fallback,** if you'd rather not cut to a terminal: open the harness twice,
book 08:00 in tab one, then click 08:00 in tab two without refreshing it.

---

## 5:25 – 6:35 · The race, for real

**Screen:** terminal.

```bash
RACE_ATTEMPTS=24 npm run race
```

**While it runs (under two seconds), start talking. The output lands
mid-sentence:**

> Twenty-four simultaneous bookings for one slot, over HTTP, through everything a
> real client touches.

**Point at each line of the output as you say it:**

> Availability advertised capacity four. Four got in. Twenty were refused, and
> told why, in machine-readable form.
>
> Then the script asks the *database*, not the service that just wrote to it,
> whether any technician, bay or vehicle is double-booked. Zero.
>
> This script is committed. It isn't a rehearsed demo; it's a test you can re-run.

---

## 6:35 – 7:15 · Operability

**Screen:** terminal.

```bash
curl -s localhost:3000/metrics | grep -E 'appointments_created|booking_conflicts|bay_utilisation'
```

> Conflicts are counted by reason, because a spike in `no-bay-available` and a
> spike in `lead-time-violation` are different pages at three in the morning. And
> bay utilisation is the business number, per dealership, in its own time zone.

**Show a correlation id.** Re-send any refused request with `-i`, copy the
`x-correlation-id` header, then run:

```bash
docker compose logs api | grep <that id>
```

> Every response carries a correlation id, including every refusal, and every log
> line the request produced carries the same one. And readiness checks for pending
> migrations, so a replica that's behind its schema refuses traffic.

---

## 7:15 – 8:35 · How it was built with AI

**Screen:** `docs/ai-collaboration.md`. Scroll to each entry as you name it.

**The strategy (about 25 seconds):**

> I used the AI as a design adversary before I used it as a code generator. Before
> any scaffolding, it broke the brief into thirty-six concrete scenarios and
> eighteen ambiguities. That's where the race was found, and why the schema was
> built first.
>
> Then one rule decided what was accepted: no business rule counts until a test
> exists that fails when the rule is removed. And I checked that by breaking
> things on purpose. Changing one less-than to less-or-equal turns three tests
> red.

**Three catches (about 55 seconds):**

**1 · `z.uuid()`, "M3: the bug no test could have caught"**

> A hundred and fifty green tests, and the first real HTTP request returned 400.
> The validator demanded a strict UUID version, the database doesn't, and the
> seed ids aren't one. The fixtures used random v4 ids, so the tests and the code
> shared the same wrong assumption.

**2 · The probe, "M4: a twenty-line probe beat a confident argument"**

> I reasoned my way to a confident, wrong conclusion about how Postgres treats an
> update, with a workaround to match. A twenty-line probe against a real database
> overturned it in two minutes, and the workaround was never written.

**3 · The fixtures, "M4: random test data was hiding a deadlock"**

> Fixing a flaky test by making fixture ids predictable immediately exposed an
> intermittent 500, a real deadlock under load. The randomness had been hiding it.

---

## 8:35 – 9:35 · What I learned, and what was hard

**Screen:** `README.md`, **Known limitations**.

**Say:**

> What I learned. Put the invariant where it can't be skipped, and the rest of the
> code gets simpler. Read the log before trusting a theory: my first fix for a
> contention bug made it worse, and the log named the real cause in ten seconds.
> And a fixture chosen for comfort only tests the comfortable case.
>
> The hardest part was contention. Making the race fair meant moving on from a
> busy technician instead of waiting for them, and that took the race from ten
> seconds to under two.
>
> Writing the scenarios up against a live stack also broke one. A double-clicked
> booking on the EV job, the one with a single technician, got a 409 instead of
> its own booking back. Its test passed, because the fixture had spare capacity.
> It's fixed now: the key is read before anything is planned.
>
> What's left is written down, not discovered. Assignment is greedy past eight
> candidate pairs, and an overrun doesn't push the day back. With another week,
> the first thing I'd build is a matching pass over every candidate, so a busy
> slot is never refused while an assignment exists.

**Hold on the README for two seconds. Stop.**

---

## If you are running long

Cut in this order. Each cut is self-contained:

1. The correlation-id log grep at 6:50 (–15 s). Mention it in one sentence instead.
2. AI entry 3, the fixtures (–15 s).
3. The G4 deadlock scroll at 3:20 (–15 s).
4. The design-shape paragraph at 1:00 (–15 s), keeping the migration.

Never cut the introduction, the two-client 409, the race, the AI strategy or the
learned-and-challenges close. The brief asks for each of them.

## If something goes wrong on camera

| Symptom | Cause | Do this |
|---|---|---|
| First booking returns 422 `lead-time-violation` | Date too close | Re-record with a date at least two days out |
| Capacities read 2, not 4 | You picked a Saturday | Pick a weekday |
| Booking lands an hour off the board | Summer time, sent `Z` | Send `+01:00` |
| 08:00 already capacity 0 before the curl | A previous take left a booking | `docker compose down -v` and start again |
| `uuidgen` not found | Not on this shell | Use `$(node -e "console.log(crypto.randomUUID())")` |
| Race prints `FAILED` | Stale data from a take | Fresh stack. If it still fails, that's a real bug: stop recording |
