# Video script — full recording script, 8 minutes

The word-for-word version of [`video-script.md`](video-script.md). That file is the
shot list; this one is what to say, what is on screen while you say it, and what
to do if a beat goes wrong. Narration is about 1,150 words — eight minutes at a
calm 145 words a minute, with room to breathe on the demo.

Every command is real. Nothing needs to be mocked, edited around or pre-recorded.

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

Pick a **weekday at least two days out and inside the seeded shift horizon**. The
script uses `2026-12-09`, a Wednesday. Check two things before recording:

- It is not a Sunday (closed) or a Saturday (only Liam and Priya work, so the
  capacities below will not match). Not 25 December either — the seed closes it.
- Shifts are seeded for 60 days from the moment the seed ran, and bookings are
  accepted up to 90 days out; stay inside the 60.
- It is outside the 120-minute lead time and inside the booking horizon, or the
  first booking fails with a 422 instead of a 201.

London is on UTC from late October to late March. Recording in that window,
`08:00Z` is 08:00 on the board. Recording in summer, send `+01:00` in every curl
below, or you will quietly book the wrong hour on camera.

### On screen, in this order of tabs

1. A terminal, font at 18pt or larger, prompt trimmed to `$`.
2. The harness — <http://localhost:3000/harness> — with the date already set.
3. `migrations/0004_appointments.sql`, scrolled to the first `EXCLUDE`.
4. `docs/adr/` in the file tree.
5. `docs/ai-collaboration.md`.
6. `README.md`, scrolled to **Known limitations**.

### Shell variables, set off camera

```bash
export DATE=2026-12-09
export DEALER=11111111-1111-1111-1111-111111111111
export IONIQ=KMHC851HFNU000003     # Hyundai Ioniq 5, Kwame Osei
```

### The seed, so nothing on screen surprises you

| | |
|---|---|
| Opening hours | Mon–Fri 08:00–18:00, Sat 08:30–13:00, Sun closed — Europe/London |
| Bays | Bay 1, Bay 2 (lift) · Bay 3 (lift + alignment rig) · Bay 4 — EV (lift + EV charger + HV safe zone) |
| Technicians | Dave, Priya, Tomasz, Aisha, Liam — all `GENERAL`; only **Aisha** holds `EV_HV` |
| Interim service | 60 min, any general technician, any lift → capacity **4** (four bays bound it) |
| EV battery health | 120 min, Aisha + Bay 4 only → capacity **1** |
| Vehicles | Golf and Transit (Margaret Hale) · Ioniq 5 (Kwame Osei) · Corsa (Elena Novak) |

---

## 0:00 – 0:45 · The one hard thing

**Screen:** your face or a blank whiteboard. Draw two advisors, one slot, two
arrows that both say "free?" and both come back "yes".

**Say:**

> A service department sells technician hours in a bay. Both are scarce, and a job
> needs both for its whole length.
>
> The brief says: before you confirm a booking, check that a bay and a qualified
> technician are free. Written the obvious way, that is a check-then-act race. Two
> advisors check at the same moment, both see "free", and both book.
>
> That is the only genuinely hard thing in this scenario. It is also exactly what a
> code generator writes by default. Everything else here is CRUD — so that is where
> I spent the time.

**Cut to** the migration.

---

## 0:45 – 2:00 · Where the invariant lives

**Screen:** `migrations/0004_appointments.sql`. Highlight each `EXCLUDE` as you name
it.

**Say:**

> The rule isn't in the service layer. It's in the schema.
>
> Three exclusion constraints: one technician can't overlap themselves, one bay
> can't overlap itself, and one vehicle can't be in two places at once. A
> double-booking isn't something the code checks for — it's a row Postgres refuses
> to store. From this service, from a future admin tool, from a migration, from
> someone in psql at two in the morning.

**Highlight** `WHERE (status <> 'CANCELLED')`.

> This one predicate is the whole cancellation feature. A cancelled row stops
> conflicting the moment it commits. There is no second code path that "frees" a
> slot, so there is no second code path to get wrong.

**Highlight** `'[)'` in the range.

> And the ranges are half-open — start included, end excluded. Nine-to-ten and
> ten-to-eleven are adjacent, not overlapping. Make that upper bound inclusive and
> every back-to-back booking in the workshop gets rejected.

**Optional, if you are ahead of time:** open `docs/adr/0002-exclusion-constraints.md`
for two seconds. "The why is written down."

---

## 2:00 – 3:15 · Prove it, with no application code

**Screen:** terminal.

```bash
npm run test:int -- appointment-constraints
```

**While Testcontainers starts (about ten seconds), say:**

> The first milestone was the schema and these tests — before any application code
> existed. They still contain none. It's raw SQL against a real PostgreSQL in a
> container, because the thing under test *is* a Postgres feature. A mock would
> assert nothing.

**When the results land, scroll to the concurrency test.**

> Twelve simultaneous inserts for the last slot. One wins. Eleven get 23P01 —
> exclusion violation.

**Scroll to** `G4 · deadlocks when two bookings reach for each other's resources`.

> And this one is two bookings reaching for each other's technician and bay in
> opposite order. Postgres picks a victim. That's why the write path retries whole
> transactions — and why retrying the next candidate pair inside one transaction
> needs a savepoint, or the retry dies with "transaction aborted".

**If the run fails or Docker is slow:** cut, and replay from the transcript in
`docs/scenarios.md` §1. Don't troubleshoot on camera.

---

## 3:15 – 5:00 · The demo

### Browse (3:15)

**Screen:** harness. Service **Interim service**, the chosen date. Click
**Find slots**. Say the next line while it loads:

> Finding slots — this is a read.

**When the grid appears:**

> Availability is advisory, and says so. Capacity four means four of these could be
> booked at once — four bays bound it, not five technicians. And these are the
> dealership's hours, not mine. I'm seven hours ahead of Reading, and the server
> knows which of us is right.

### Book, and watch it count down (3:35)

**Pick the Golf. Click 09:00. Book.** The rows that overlap drop 4 → 3.

> Booked. I named a car, a job and a time — not a technician, not a bay. It
> assigned them. And the overlapping rows dropped from four to three.

### The vehicle constraint (3:50)

**Same Golf, click 09:30, book.** → `409 vehicle-already-booked`.

> Same car, overlapping time. There's a free technician and a free bay — what
> refused it is the vehicle constraint. A car can't be on two ramps.
>
> This is problem-JSON, RFC 9457. The client branches on `type`, never on the
> English.

### The race a list can't see (4:05)

**Switch to EV battery health. Find slots.** Every row reads capacity 1.

> EV battery health: one qualified technician, one EV bay. Every row is capacity
> one. I'm going to leave this list on screen and not refresh it.

**Cut to terminal.** Run:

```bash
curl -sS -X POST localhost:3000/api/v1/appointments \
  -H 'content-type: application/json' \
  -H "x-dealership-id: $DEALER" \
  -H "idempotency-key: $(uuidgen)" \
  -d "{\"dealershipId\":\"$DEALER\",\"vin\":\"$IONIQ\",
       \"serviceTypeCode\":\"EV_BATTERY_HEALTH\",
       \"desiredStart\":\"${DATE}T08:00:00Z\"}"
```

> That's a second client — another advisor — taking eight o'clock behind the
> harness's back.

**Back to the harness. Do not refresh.** Pick the **Corsa**, click the **08:00**
row the list is still showing, **Book**.

→ `409 no-qualified-technician`, with three alternatives.

> That list was true when it was drawn. It isn't any more. Every read is slightly
> historical — so the write is the one that decides.
>
> 409, no qualified technician. And it carries the three nearest times that *are*
> bookable, so the advisor offers one while the customer's still on the phone.
> Look at the first one: ten o'clock exactly — the instant the booking that beat
> us ends. Adjacent isn't overlapping, all the way out to the UI.

**Refresh now.** 08:00 comes back at capacity 0, greyed, button disabled.

> That's why it took two clients. The moment the harness re-reads, eight o'clock is
> greyed out — there's nothing left to click. The only way to lose is to act on an
> old list, which is exactly the case the booking path exists to lose safely.
> That's ADR 0003 in one gesture.
>
> And notice the full slot is still *listed*. "Taken" and "we're closed" are
> different answers, and an advisor on the phone needs both.

### Take the alternative, then give it all back (4:45)

**Click 10:00 in the alternatives** → 201. **Cancel** each booking from the list;
the rows come back to capacity.

> The alternative books. And cancelling puts every row straight back — that's the
> one predicate from the migration, doing its job.

**Two-tab fallback** if you'd rather not cut to a terminal: open the harness twice,
book 08:00 in tab one, then click 08:00 in tab two without refreshing it.

---

## 5:00 – 6:15 · The race, for real

**Screen:** terminal.

```bash
RACE_ATTEMPTS=24 npm run race
```

**While it runs (under two seconds), start talking — the output lands mid-sentence:**

> Twenty-four simultaneous bookings for one slot, over HTTP, through everything a
> real client touches.

**Point at each line of the output as you say it:**

> Availability advertised capacity four. Four got in. Twenty were refused — and
> told why, in machine-readable form.
>
> Then the script asks the *database* — not the service that just wrote to it —
> whether any technician, bay or vehicle is double-booked. Zero.
>
> This script is committed. It isn't a rehearsed demo; it's a test you can re-run.
> And it found three real bugs while I was building this, in a codebase with over
> two hundred green tests. The assertion that caught them was one line: winners
> must equal the capacity availability advertised.

---

## 6:15 – 7:00 · Operability

**Screen:** terminal.

```bash
curl -s localhost:3000/metrics | grep -E 'appointments_created|booking_conflicts|bay_utilisation'
```

> Conflicts are counted by reason, because a spike in `no-bay-available` and a
> spike in `lead-time-violation` are different pages at three in the morning.
>
> And `bay_utilisation_ratio` is the business number — sold bay-minutes over
> sellable ones, per dealership, in the dealership's own time zone.

**Show a correlation id.** Re-send any refused request with `-i`, copy the
`x-correlation-id` header, then:

```bash
docker compose logs api | grep <that id>
```

> Every response carries a correlation id — including every refusal — and every log
> line the request produced carries the same one.

```bash
curl -s localhost:3000/readyz
```

> And readiness checks for pending migrations. A replica that's ahead of the schema
> refuses traffic, instead of accepting bookings and failing them.

---

## 7:00 – 8:00 · How it was built, and what I'd fix

**Screen:** `docs/ai-collaboration.md`. Scroll to each entry as you name it.

> This was built with AI, and this log is the honest version — written while
> building, not after. Three entries.

**1 · `z.uuid()` — "M3 — the bug no test could have caught"**

> A hundred and fifty green tests, and the first real HTTP request returned 400. The
> validator demanded a strict UUID version; the database doesn't, and the seed ids
> aren't one. The fixtures used random v4 ids, so the tests and the code shared the
> same wrong assumption. Tests written alongside code inherit its blind spots.

**2 · The probe — "M4 — a twenty-line probe beat a confident argument"**

> I reasoned my way to a confident, wrong conclusion about how Postgres would
> behave, and a workaround to match. A twenty-line probe against a real database
> overturned it in two minutes. The database was sitting right there.

**3 · The evidence page — "Writing the evidence down broke a scenario"**

> And the most recent one. Writing up the scenarios against a live stack, a
> double-clicked booking on the EV job — the one with a single technician — got a
> 409 instead of its own booking back. The test for it passed, because its fixture
> had spare capacity. Fixed, and it's in the ADR. A fixture chosen for comfort tests
> the comfortable case.

**Cut to** `README.md`, Known limitations.

> The limitations are written down, not discovered. Assignment is greedy past a
> cap of eight candidate pairs. A job that overruns doesn't push the rest of the
> day. Events go to an outbox that nothing relays yet.
>
> If I had another week, the first one is a matching pass over the whole candidate
> set — so a busy slot is never refused while an assignment exists.

**Hold on the README for two seconds. Stop.**

---

## If you are running long

Cut in this order — each is self-contained:

1. The `/readyz` line at 6:50 (–10 s).
2. The correlation-id log grep (–20 s). Mention it in one sentence instead.
3. AI entry 2, the probe (–15 s).
4. The G4 deadlock scroll at 3:00 (–15 s).

Never cut the two-client 409 or the race. They are the argument.

## If something goes wrong on camera

| Symptom | Cause | Do this |
|---|---|---|
| First booking returns 422 `lead-time-violation` | Date too close | Re-record with a date at least two days out |
| Capacities read 2, not 4 | You picked a Saturday | Pick a weekday |
| Booking lands an hour off the board | Summer time, sent `Z` | Send `+01:00` |
| 08:00 already capacity 0 before the curl | A previous take left a booking | `docker compose down -v` and start again |
| `uuidgen` not found | Not on this shell | Use `$(node -e "console.log(crypto.randomUUID())")` |
| Race prints `FAILED` | Stale data from a take | Fresh stack; if it still fails, that is a real bug — stop recording |
