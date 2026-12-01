# User stories

These stories come from **Scenario A, the Unified Service Scheduler**, in the
Keyloop brief. Its task is to *build an appointment scheduler application to
replace manual booking systems*. It has three core requirements:

| | Brief requirement | In short |
|---|---|---|
| **R1** | Resource-constrained booking | A user requests a service appointment for a specific **vehicle**, **service type** and **dealership** at a **desired time**. |
| **R2** | Real-time availability check | Before confirming, check that **both a service bay and a qualified technician** are available **for the entire service duration**. |
| **R3** | Confirmed appointment record | On success, create a **persistent** appointment record associating the **customer, vehicle, technician and service bay**. |

Each requirement below becomes one or more stories. Each story has acceptance
criteria tied to a scenario id from the [test matrix](build-plan.md#5-test-matrix)
and to the answer the API gives, so every criterion has a test behind it.

Where the brief leaves something open, the story names the assumption it rests
on (`ASM-n`). All assumptions are listed in
[`system-design.md` §7](system-design.md#7-ambiguities-and-assumptions).

The later sections hold stories that go **beyond the three requirements**: what
a real replacement for a manual diary needs, and the brief's "build for the
future" qualities. They are marked as such.

**Status key.** **Done** means a test proves every criterion. **Partial** means
part of the story works and the gap is named. **Not built** means it is out of
scope and said so.

---

## Who "a user" is

The brief says only "a user". This build assumes **a service advisor** at one
dealership, booking on behalf of a customer, usually with the customer on the
phone (ASM-13). The advisor's dealership arrives as the `x-dealership-id` header,
which stands in for a real identity provider.

The customer is never a caller. They appear in the appointment record (R3)
because the vehicle belongs to them.

---

## Traceability

| Brief | Story | Status |
|---|---|---|
| R1 | US-1 · Request an appointment with a vehicle, service type, dealership and desired time | Done |
| R1 | US-2 · Only accept a desired time the dealership can actually serve | Done |
| R1, R2 | US-3 · See which desired times are free before asking | Done |
| R2 | US-4 · Confirm only when a bay and a technician are both free for the whole job | Done |
| R2 | US-5 · Confirm only with a technician who is qualified and a bay that is equipped | Done |
| R2 | US-6 · Keep the check true when several advisors book at once | Done |
| R2 | US-7 · When the check fails, say why and offer the nearest times that pass | Done |
| R3 | US-8 · Create a persistent record of customer, vehicle, technician and bay | Done |
| R3 | US-9 · Create exactly one record per booking, even when the request is sent twice | Done |
| Beyond | US-10 · Cancel, and free the slot at once | Done |
| Beyond | US-11 · Move an appointment and keep its reference | Done |
| Beyond | US-12 · A no-show keeps its slot | Partial |
| Beyond | US-13 · Take a bay or technician out of service | Partial |
| Beyond | US-14 · Keep each dealership's diary private | Done |
| Beyond | US-15 · Look up what can be booked | Done |
| Beyond | US-16 · Push the day back when a job overruns | Not built |
| Future | US-17 · Operate it: see why bookings fail and trace any request | Done |
| Future | US-18 · Stay fast and correct as the diary grows | Done |

---

## R1 · Resource-constrained booking

### US-1 · Request an appointment with a vehicle, service type, dealership and desired time

> **As a** service advisor, **I want** to request an appointment by giving the
> vehicle, the service type, the dealership and the time the customer wants,
> **so that** I can book without knowing who is free or which bay has the right
> equipment.

`POST /api/v1/appointments` with `{ dealershipId, vehicleId, serviceTypeCode, desiredStart }`

The request names **exactly the four things the brief lists**. It does not name a
technician or a bay: the system assigns both (ASM-1). An optional
`preferredTechnicianId` is a hint only.

| | Given | Then |
|---|---|---|
| A1 | A vehicle, service type, dealership and time with spare capacity | `201 CONFIRMED`, with a technician and a bay assigned. |
| E1 | A vehicle that isn't registered to a customer of this dealership | `404 vehicle-not-found`. It doesn't reveal whether another dealership holds the car. |
| E2 | A service type this dealership doesn't offer | `422 service-not-offered`. |
| — | A dealership that doesn't exist | `404 dealership-not-found`. |
| E5 | Malformed input: a bad id, a missing vehicle, a missing code, a non-ISO time | `400`, listing every problem at once. |
| — | No `Idempotency-Key` header | `400 idempotency-key-required` (see US-9). |

*Assumptions:* ASM-1 (the system assigns), ASM-4 (one service type per
appointment), ASM-5 (duration comes from the service type).

### US-2 · Only accept a desired time the dealership can actually serve

> **As a** service advisor, **I want** a time the workshop can't serve refused
> straight away with the reason, **so that** I never confirm a slot nobody can
> work.

The brief doesn't mention opening hours, shifts or lead time. Without them the
system would book a service at 3 am on Christmas Day (ASM-9).

| | Given | Then |
|---|---|---|
| C1 | Starting before the dealership opens | `422 outside-opening-hours`. |
| C2 | Starting inside opening hours but finishing after closing | `422 outside-opening-hours`. |
| C3 | A weekly closed day, or a dated closure such as a bank holiday | Refused, and no starts are offered that day. |
| C6 | A time in the past | `422 start-in-the-past`. |
| C7 | Less than 2 hours ahead, or more than 90 days ahead | `422 lead-time-violation` or `422 beyond-booking-horizon`. The boundary itself is tested. |
| C8 | A job that would run past midnight | `422 service-spans-multiple-days`. |
| C5 | A two-hour job from 01:30 on the morning the clocks change | Times resolve through the dealership's IANA zone, and the job holds two *real* hours. |

All of these are `422`, meaning *never*: no other attempt at the same request
will succeed. *Assumptions:* ASM-9, ASM-10, ASM-12.

### US-3 · See which desired times are free before asking

> **As a** service advisor, **I want** to see the start times that have room for
> this job, **so that** the time I request is one that will probably be accepted.

`GET /api/v1/dealerships/{id}/availability?serviceTypeCode=…&from=…&to=…`

The brief asks for the check *before confirming* (R2). This story applies the
same check *before asking*, so that the "desired time" in R1 is an informed one
(ASM-2).

| | Given | Then |
|---|---|---|
| A2 | A service type and a window | Each start is listed with how many qualified technicians and capable bays are free, and its `capacity`. Booking one lowers that capacity. A full start stays listed at capacity 0, because "taken" and "closed" are different answers. |
| F2 | A bay or technician blacked out | Only the starts the blackout covers are affected. |
| C4 | The only qualified technician's shift ends partway through the job | That start is not offered. |
| F4 | A window of an hour or of a week | The same five database queries either way. |
| — | A dealership that can never do this job | An empty grid, rather than a grid of zeros. |
| — | A long window | Paged with `limit` and `offset`; `page.total` counts every start in the window. |
| — | A window longer than 14 days | `422 availability-window-too-wide`. |

The list is **advisory**. It may be stale by the time the advisor books.
Confirmation (US-4 to US-7) is the only answer that counts
([ADR 0003](adr/0003-advisory-reads-authoritative-writes.md)).

---

## R2 · Real-time availability check

### US-4 · Confirm only when a bay and a technician are both free for the whole job

> **As a** service advisor, **I want** a booking confirmed only if one bay and
> one qualified technician are both free from the start to the end of the job,
> **so that** no customer arrives to find their slot can't be worked.

This covers the brief's "both a ServiceBay and a qualified Technician for the
entire service duration".

| | Given | Then |
|---|---|---|
| B1 | A qualified technician is free but no capable bay is | `409 no-bay-available`. |
| B2 | A capable bay is free but no qualified technician is | `409 no-qualified-technician`. |
| B3 | The start is free but the job would run into the next booking | Refused. The whole duration must be free, not just the start. |
| C4 | The technician's shift ends before the job would | Refused. The shift must cover the whole job. |
| B6 | The bay needs turnaround time after the previous job | Refused until the buffer has passed. The buffer is part of the time the resources are held (ASM-11). |
| A4 | 09:00–10:00 is booked, and the request is for 10:00–11:00 on the same resources | `201`. Ranges are half-open, so back-to-back bookings don't clash. |

*Assumptions:* ASM-6 (a technician works one vehicle at a time), ASM-7 (the bay
is held for the whole job), ASM-11.

### US-5 · Confirm only with a technician who is qualified and a bay that is equipped

> **As a** service advisor, **I want** the system to match the job's
> requirements to technicians and bays, **so that** an EV job never goes to a
> technician without EV high-voltage training or a bay without a charger.

| | Given | Then |
|---|---|---|
| A3 | A job needing the `EV_HV` skill and an `EV_CHARGER` bay | Only a technician with that skill and a bay with that equipment are assigned. |
| B7 | A skill or piece of equipment nobody at the dealership has | `422 no-skilled-technician` or `422 no-capable-bay`: *never*, not "try later". |
| ASM-1 | The advisor prefers a technician who isn't qualified, or isn't free | The preference is ignored, and a qualified technician is assigned. |
| — | Several qualified technicians are free | The least-loaded one that day is tried first. |

*Assumption:* ASM-8 ("qualified" means holding every required skill).

### US-6 · Keep the check true when several advisors book at once

> **As a** service advisor, **I want** the availability check to stay true at the
> instant of confirmation, even when a colleague is booking the same slot,
> **so that** two customers are never confirmed into one bay or with one
> technician.

"Real-time" is read here as: **checked at the moment of confirmation, as part
of the same database write.** Checking first and writing second, which is the
literal reading, lets two concurrent requests both pass the check
([ADR 0002](adr/0002-exclusion-constraints.md)).

| | Given | Then |
|---|---|---|
| B4 | Many advisors book the last slot at the same moment | Exactly as many succeed as there is capacity. Every other request gets a `409` with a reason. The database holds no overlap. |
| G2 | The first technician picked is taken a moment earlier | The next technician and bay are tried within the same request. |
| G3 | The advisor books a start their list still shows, which someone just took | A clean `409` with alternatives. Never a `500`, and never a double booking. |
| G4 | Two bookings reach for each other's resources and deadlock | The losing transaction is retried, and the result is still correct. |
| E3 | The same car is booked into two overlapping jobs | `409 vehicle-already-booked`. A car can't be on two ramps at once (ASM-17). |
| Property | Any sequence of accepted bookings | No two overlap on any technician, bay or vehicle. |

This holds even for writes that don't come through this API. Three exclusion
constraints in `migrations/0004_appointments.sql` enforce it, and
`scripts/race.ts` demonstrates it over HTTP.

### US-7 · When the check fails, say why and offer the nearest times that pass

> **As a** service advisor, **I want** a refusal to tell me whether to try another
> time and which times would work, **so that** I can offer them while the
> customer is still on the phone.

| | Given | Then |
|---|---|---|
| ASM-3 | A refusal because something is busy (`no-qualified-technician`, `no-bay-available`, `slot-unavailable`) | `409` with up to three `alternatives`: the nearest starts that still have capacity. |
| ASM-3 | The advisor books one of those alternatives | `201`. The first alternative can start exactly when the winning booking ends. |
| E3 | A refusal because this car is already booked | `409` with **no** alternatives, because availability doesn't know where that car is booked, so any suggestion could fail the same way. |
| B7, C1–C8 | A refusal that no other time would fix | `422` with no alternatives. |

Every refusal is RFC 9457 problem+json with a stable `type` and a
`correlationId`. **409 means not then. 422 means never.**

---

## R3 · Confirmed appointment record

### US-8 · Create a persistent record of customer, vehicle, technician and bay

> **As a** service advisor, **I want** each confirmed booking stored with the
> customer, the vehicle, the technician and the bay, **so that** the workshop's
> diary is the system rather than paper.

| | Given | Then |
|---|---|---|
| A1 | A successful booking | `201`, and the response and the stored row carry `customer`, `vehicle`, `serviceType`, `technician`, `serviceBay`, `from`, `to` and `status: CONFIRMED`. |
| — | Reading it back | `GET /api/v1/appointments/{id}` returns the same record. `GET /api/v1/appointments` lists the dealership's records by time window, status, technician or vehicle, paged with `limit` and `offset` and a `page.total` that counts the filter. |
| — | The record is written | An `APPOINTMENT_CONFIRMED` audit event and an `appointment.confirmed` outbox message are written **in the same transaction**, so neither can exist without the booking (ASM-16). |

The record lives in PostgreSQL. The application restarting, or a second instance
running, changes nothing.

### US-9 · Create exactly one record per booking, even when the request is sent twice

> **As a** service advisor, **I want** a double-click or a network retry to give
> me back the same appointment, **so that** a customer is never booked twice.

| | Given | Then |
|---|---|---|
| E4 | The same `Idempotency-Key` and the same body, sent again | `200` with the original appointment. Nothing new is created. |
| E4 | The same key with a different body | `422 idempotency-key-reused`. |
| E4 | The same key while the first request is still running | `409 idempotent-request-in-flight`. |
| E4 | The original booking took the *last* free technician and bay, and the request is retried | `200` with the original appointment. The key is read before anything is planned, so a full slot can't answer for a retry. |
| E4 | A different client, with a fresh key, books the same full slot | Still `409`. Recognising retries doesn't swallow real conflicts. |
| G1 | The booking fails partway through | Nothing is kept: no appointment, no event, no claimed key. A retry starts clean. |

How it works: [`system-design.md` §3.3](system-design.md#33-the-write-transaction).

---

## Beyond the brief: replacing a manual diary

The brief asks only for booking. A diary that can't be changed afterwards
wouldn't replace a manual one, so these stories cover the rest of an
appointment's life.

### US-10 · Cancel, and free the slot at once

> **As a** service advisor, **I want** to cancel an appointment and have the slot
> bookable immediately, **so that** another customer can take it.

`POST /api/v1/appointments/{id}/cancellation`

| | Given | Then |
|---|---|---|
| D1 | A confirmed appointment | `200 CANCELLED`. The same start is bookable straight away. |
| D1 | The same cancellation sent again | `200`, with the same answer. |
| D5 | An appointment that is already `COMPLETED` | `409 illegal-status-transition`. |

*Assumption:* ASM-15 (cancellation is free, at any time, and immediate).

### US-11 · Move an appointment and keep its reference

> **As a** service advisor, **I want** to move an appointment to another time,
> **so that** the reference the customer already has stays valid.

`PATCH /api/v1/appointments/{id}` with `desiredStart`

| | Given | Then |
|---|---|---|
| D2 | A move from 09:00 to 10:00 | `200`: the **same id**, the new time, `movedFrom`, and a technician and bay reassigned under the same checks as US-4 to US-6. |
| D2 | The new time overlaps the old one | It succeeds, because an appointment never clashes with the slot it is leaving. |
| D2 | The new time is full | `409` with alternatives, and the original appointment is untouched. |
| D5 | An appointment that isn't `CONFIRMED` | `409 illegal-status-transition`. |

### US-12 · A no-show keeps its slot

> **As** the workshop, **I want** a customer who doesn't turn up to keep their
> slot, **so that** nobody else is booked into time already set aside, in case
> they arrive late.

| | Given | Then |
|---|---|---|
| D3 | An appointment marked `NO_SHOW` | The slot stays taken. Only `CANCELLED` frees it. A late arrival can move to `IN_PROGRESS`. |

**Partial.** The database and the status machine both behave this way, but no
API route sets `NO_SHOW`, `IN_PROGRESS` or `COMPLETED` yet.

### US-13 · Take a bay or technician out of service

> **As** the workshop, **I want** maintenance or sickness to remove a resource
> from the diary, **so that** nothing new is booked onto it.

| | Given | Then |
|---|---|---|
| F2 | A blackout on a bay or a technician | New bookings avoid it, and availability drops only the starts it covers. |
| F1 | A technician calls in sick with appointments already booked | **Not built.** Those appointments are not moved to someone else. |

### US-14 · Keep each dealership's diary private

> **As** a service advisor, **I want** to see and change only my own
> dealership's appointments, **so that** dealerships can't read or book into
> each other's diaries.

| | Given | Then |
|---|---|---|
| F3 | Reading another dealership's availability, or booking into it | `403 dealership-scope-violation`. |
| F3 | Reading, moving or cancelling another dealership's appointment | `404`, because admitting it exists would itself leak it. |

*Assumption:* ASM-14 (multi-dealership, everything scoped by dealership).

### US-15 · Look up what can be booked

> **As** a service advisor, **I want** the list of service types and vehicles
> my dealership holds, **so that** I request with real codes and vehicle ids (US-1)
> rather than typing them from memory.

`GET /api/v1/reference`. With no header it lists the dealerships, which is how a
client gets started. With the header it returns that dealership's service types
and vehicles; `search` narrows the vehicles and `limit` caps the list.

### US-16 · Push the day back when a job overruns

> **As** a service advisor, **I want** a job that runs long to push back the
> appointments after it, **so that** those customers are told in time.

**Not built (D4).** Deciding *what* an overrun moves is a product question the
brief doesn't answer. It is listed in the README's known limitations.

---

## Build for the future

The brief asks the implementation to consider scalability, performance,
reliability, maintainability and observability. These two stories cover what a
person running it, or reading the code, would ask for.

### US-17 · Operate it: see why bookings fail and trace any request

> **As** the engineer on call, **I want** refusals counted by reason, and every
> log line tied to its request, **so that** I can tell "one bay is overloaded"
> from "a client is sending bad times", and find the logs for any failing call.

- Every response, including every error, carries `x-correlation-id`, and every
  log line for that request carries the same id.
- `/metrics` exposes `booking_conflicts_total{reason}`,
  `appointments_created_total{service_type}`,
  `availability_search_duration_seconds`, `bay_utilisation_ratio{dealership}`
  and per-route request latency.
- `/healthz` answers whether the process is alive. `/readyz` refuses traffic until
  the database is reachable **and** every migration has run.

### US-18 · Stay fast and correct as the diary grows

> **As** the engineer on call, **I want** the busiest moment of the week to stay
> correct and quick, **so that** Monday at 08:00 isn't an incident.

| | Given | Then |
|---|---|---|
| F4 | A week-long availability search | The same five queries as an hour-long one. |
| B4 | A burst of bookings for one hot slot | Contention moves to the next candidate pair instead of queueing (`lock_timeout`). A twelve-way race resolves in under two seconds. |
| — | More instances of the API | Nothing changes: the API holds no state between requests, and the invariant lives in the database. |

---

## Known limits that touch these stories

| | Story | What the user would see |
|---|---|---|
| B5 | US-4, US-5 | Only the first 8 technician-and-bay pairs are tried. Under heavy load a slot can be refused as full while a valid pair existed further down the list. |
| — | US-12 | No route sets `NO_SHOW`, `IN_PROGRESS` or `COMPLETED`. |
| F1 | US-13 | A sick technician's existing appointments are not moved. |
| D4 | US-16 | Overruns don't push the day back. |
