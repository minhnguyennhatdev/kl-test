# User stories

The scheduler described from the point of view of the people who use it. Each
story lists its acceptance criteria. Each criterion carries the scenario id from
the [test matrix](build-plan.md#5-test-matrix) and the answer the API gives, so a
reader can go from "what the user needs" to "what proves it".

Related documents:

- How a request moves through the code: [`system-design.md`](system-design.md).
- The assumptions behind the stories (who picks the technician, cancellation
  rules, and so on): [`build-plan.md` §1](build-plan.md#1-assumption-register).

**Status key.** **Done** means a test proves every criterion. **Partial** means
part of the story works and the gap is named. **Not built** means the gap is
out of scope and said so.

---

## Who uses it

| Persona | Who they are | What they care about |
|---|---|---|
| **Service advisor** | Books, moves and cancels appointments at one dealership, usually with a customer on the phone. Identified by the `x-dealership-id` header (ASM-13). | A fast yes, or a useful no: when the answer is no, the next time that works. |
| **Workshop** | The technicians and bays being booked. Never calls the API, but every rule exists to protect them. | Never two jobs in one bay or on one technician at once, and never a job they aren't qualified or equipped for. |
| **Operator** | Runs the service and gets paged when it misbehaves. | Knowing *why* bookings fail, and following a single request through the logs. |

The customer never calls the API. They are served through the advisor.

---

## Overview

| # | Story | Persona | Status |
|---|---|---|---|
| US-1 | Look up what can be booked | Service advisor | Done |
| US-2 | See which times are free | Service advisor | Done |
| US-3 | Book a service without picking a technician or bay | Service advisor | Done |
| US-4 | Be offered other times when a slot is taken | Service advisor | Done |
| US-5 | Be told plainly when a booking can never work | Service advisor | Done |
| US-6 | Not create a second booking when a request is sent twice | Service advisor | Partial |
| US-7 | Cancel a booking and free the slot at once | Service advisor | Done |
| US-8 | Move a booking and keep its reference | Service advisor | Done |
| US-9 | Record a no-show without freeing the slot | Service advisor | Partial |
| US-10 | Never double-book a technician, bay or car | Workshop | Done |
| US-11 | Only get jobs I'm qualified and equipped for | Workshop | Done |
| US-12 | Block out a bay or technician | Workshop | Partial |
| US-13 | Keep each dealership's diary private | Service advisor | Done |
| US-14 | See why bookings fail, and trace any request | Operator | Done |
| US-15 | Push the day back when a job overruns | Service advisor | Not built |

---

## US-1 · Look up what can be booked

> **As a** service advisor, **I want** the list of service types and vehicles my
> dealership holds, **so that** I book with real codes and VINs rather than ones
> typed from memory.

`GET /api/v1/reference`

- With no `x-dealership-id` header, the response lists the dealerships the
  caller could claim. This is how a client gets started.
- With the header, the response holds that dealership, its service types, and
  its vehicles. `search` narrows the vehicles by VIN, and `limit` caps the list.
- The scope comes from the header only, so this route cannot read another
  dealership.

*Proved by* `tests/modules/reference/reference.int-spec.ts`.

## US-2 · See which times are free

> **As a** service advisor, **I want** to see the start times that have room for
> a given job, **so that** I can offer the customer a time that will work.

`GET /api/v1/dealerships/{id}/availability?serviceTypeCode=…&from=…&to=…`

| | Given | Then |
|---|---|---|
| A2 | A service type and a window | Each start is listed with how many technicians and bays are free, and its `capacity`. After one is booked, that start shows less capacity, or drops out of the list once it is full. |
| C3 | A day the dealership is closed, weekly or by a dated closure | No starts that day. |
| F2 | A bay blacked out for maintenance | Only the starts it covers lose that bay. |
| C4 | The only qualified technician's shift ends partway through the job | That start is not offered. |
| — | A window longer than 14 days | `422 availability-window-too-wide`. |

Starts are anchored to opening time (08:00, 08:30, …). Starts inside the
two-hour lead time and beyond the booking horizon are never offered.

The list is **advisory**. Someone else may book a start between this read and
the advisor's booking. US-4 covers what happens then.

## US-3 · Book a service without picking a technician or bay

> **As a** service advisor, **I want** to book with just the car, the job and the
> time, **so that** I don't need to know who is free or which bay has the right
> equipment.

`POST /api/v1/appointments` with `Idempotency-Key`

| | Given | Then |
|---|---|---|
| A1 | Plenty of capacity | `201 CONFIRMED`, with a qualified technician and a capable bay assigned. |
| A3 | An EV job | It gets an EV-HV technician **and** an EV-charger bay. |
| A4 | 09:00–10:00 is booked, and the advisor asks for 10:00–11:00 on the same resources | `201`. Back-to-back bookings are not a clash. |
| ASM-1 | A preferred technician is named | That technician is used if free and qualified; otherwise someone else is. An unqualified technician is never used. |
| G2 | The first technician picked is taken a moment earlier | The next pair is tried within the same request. The advisor just sees `201`. |

A request with no `Idempotency-Key` gets `400 idempotency-key-required`.

## US-4 · Be offered other times when a slot is taken

> **As a** service advisor, **I want** a refusal to tell me the nearest times
> that do work, **so that** I can offer one while the customer is still on the
> phone.

Every answer here is a `409`, meaning *not then*, and carries up to three
`alternatives`.

| | Given | Then |
|---|---|---|
| G3 | The advisor books a start their screen still shows, which someone just took | `409` with `alternatives`. |
| ASM-3 | The advisor books one of those alternatives | `201`. The first alternative can start exactly when the winning booking ends. |
| B1 | Technicians are free but every capable bay is busy | `409 no-bay-available`. |
| B2 | Bays are free but every qualified technician is busy | `409 no-qualified-technician`. |
| B3 | The start is free but the job would run into the next booking | `409`. The whole duration has to fit. |
| B6 | The bay needs turnaround time after the previous job | `409` until the buffer has passed. |
| B4 | Many advisors book the last slot at the same moment | Exactly as many succeed as there is capacity. Each of the rest gets a `409` with a reason. |
| E3 | The same car already has an overlapping booking | `409 vehicle-already-booked`, with **no** alternatives, because availability doesn't know where that car is booked. |

## US-5 · Be told plainly when a booking can never work

> **As a** service advisor, **I want** to know when no other time would help,
> **so that** I stop trying and tell the customer straight away.

None of these answers carries alternatives. Clients branch on `type`.

| | Given | Then |
|---|---|---|
| E1 | A VIN nobody at this dealership owns | `404 vehicle-not-found`. It doesn't reveal whether another dealership has the car. |
| E2 | A service this dealership doesn't offer | `422 service-not-offered`. |
| B7 | A skill or piece of equipment nobody here has | `422 no-skilled-technician` or `422 no-capable-bay`. |
| C1, C2 | Starting before opening, or finishing after closing | `422 outside-opening-hours`. |
| C5 | A two-hour job from 01:30 on the morning the clocks change | Resolved through the dealership's time zone. The job is held for two real hours. |
| C6 | A start in the past | `422 start-in-the-past`. |
| C7 | Less than 2 hours ahead, or more than 90 days ahead | `422 lead-time-violation` or `422 beyond-booking-horizon`. |
| C8 | A job that would run past midnight | `422 service-spans-multiple-days`. |
| E5 | A form with several mistakes | `400`, listing every problem at once. |

## US-6 · Not create a second booking when a request is sent twice

> **As a** service advisor, **I want** a double-click or a network retry to give
> me the same booking, **so that** the customer is never booked twice.

| | Given | Then |
|---|---|---|
| E4 | The same `Idempotency-Key` and the same body, sent again | `200` with the original booking. Nothing new is created. |
| E4 | The same key with a different body | `422 idempotency-key-reused`. |
| E4 | The same key while the first request is still running | `409 idempotent-request-in-flight`. |
| G1 | The booking fails partway through | Nothing is kept: no appointment, no event, no claimed key. A retry starts clean. |

**Partial on this branch.** If the original booking took the *last* free
technician and bay, the retry is refused as full before the key is checked, so
it gets a `409` instead of the original booking. Remote `main` already checks
the key first, and that fix still has to be ported (see
[`system-design.md` §3.3](system-design.md#33-the-write-transaction)).

## US-7 · Cancel a booking and free the slot at once

> **As a** service advisor, **I want** a cancellation to make the slot bookable
> immediately, **so that** another customer can take it.

`POST /api/v1/appointments/{id}/cancellation`

| | Given | Then |
|---|---|---|
| D1 | A confirmed booking | `200 CANCELLED`. The same start is bookable straight away. |
| D1 | The same cancellation sent again | `200`, with the same answer. |
| D5 | A booking that is already `COMPLETED` | `409 illegal-status-transition`. |

## US-8 · Move a booking and keep its reference

> **As a** service advisor, **I want** to move an appointment to a new time,
> **so that** the reference the customer already has stays valid.

`PATCH /api/v1/appointments/{id}` with `desiredStart`

| | Given | Then |
|---|---|---|
| D2 | A move from 09:00 to 10:00 | `200` with the **same id**, the new time and `movedFrom`. Technicians and bays are reassigned from scratch. |
| D2 | The new time overlaps the old one | It still succeeds, because a booking never clashes with the slot it is leaving. |
| D2 | The new time is full | `409` with alternatives, and the original booking is untouched. |
| D5 | A booking that is not `CONFIRMED` | `409 illegal-status-transition`. |

## US-9 · Record a no-show without freeing the slot

> **As a** service advisor, **I want** a no-show to keep its slot, **so that**
> nobody is booked into time the workshop has already set aside, in case the
> customer turns up late.

| | Given | Then |
|---|---|---|
| D3 | A booking marked `NO_SHOW` | The slot stays taken. Only `CANCELLED` frees it. |

**Partial.** The database holds the slot for a `NO_SHOW` (the constraints only
skip `CANCELLED` rows), and the status machine allows the change. But no API
route marks an appointment as no-show, in progress or completed yet. Today those
statuses can only be set outside the API.

## US-10 · Never double-book a technician, bay or car

> **As** the workshop, **I want** it to be impossible to hold two overlapping
> jobs on one technician, bay or car, **so that** nobody turns up to find their
> slot already taken.

| | Given | Then |
|---|---|---|
| B4 | Concurrent bookings for the same resources | The database keeps one row per resource for any instant (`23P01` for the rest). |
| G4 | Two bookings reach for each other's resources and deadlock | One retries and the result is still correct. |
| Property | Any sequence of accepted bookings | No two overlap on a technician, bay or vehicle. |

This is enforced by three exclusion constraints in
`migrations/0004_appointments.sql`, not by application code. It therefore also
holds for writes that don't come through this API.

*Proved by* `tests/databases/postgres/appointment-constraints.int-spec.ts`,
`tests/commons/time/time-slot.property.spec.ts` and `scripts/race.ts`.

## US-11 · Only get jobs I'm qualified and equipped for

> **As** a technician, **I want** to be assigned only jobs I hold every required
> skill for, in a bay with every required piece of equipment, **so that** the
> work is done safely.

| | Given | Then |
|---|---|---|
| A3 | A job requiring `EV_HV` and an `EV_CHARGER` bay | Only a matching technician and bay are assigned. |
| ASM-1 | The advisor prefers an unqualified technician | The preference is ignored. |
| — | Several qualified technicians are free | The least-loaded one that day is picked first. |

## US-12 · Block out a bay or technician

> **As** the workshop, **I want** maintenance or sickness to remove a resource
> from the diary, **so that** nothing new is booked onto it.

| | Given | Then |
|---|---|---|
| F2 | A blackout on a bay or a technician | New bookings avoid it, and availability drops only the starts it covers. |
| F1 | A technician calls in sick with jobs already booked | **Not built.** Those jobs are not moved to someone else. |

## US-13 · Keep each dealership's diary private

> **As** a service advisor, **I want** to see and change only my own
> dealership's bookings, **so that** one dealership can't read or book into
> another's diary.

| | Given | Then |
|---|---|---|
| F3 | Reading another dealership's availability | `403 dealership-scope-violation`. |
| F3 | Booking, reading, moving or cancelling in another dealership | `403`, or `404` where admitting the booking exists would itself leak it. |

## US-14 · See why bookings fail, and trace any request

> **As** an operator, **I want** refusals counted by reason, and every log line
> tied to its request, **so that** I can tell "a slot is hot" from "the clocks
> are wrong" and find the logs for a failing call.

- Every response, including every error, carries `x-correlation-id`. Every log
  line written for that request carries the same id.
- `/metrics` exposes `booking_conflicts_total{reason}`,
  `appointments_created_total{service_type}`,
  `availability_search_duration_seconds` and `bay_utilisation_ratio`.
- `/readyz` refuses traffic until the database is reachable **and** every
  migration has run.

## US-15 · Push the day back when a job overruns

> **As** a service advisor, **I want** a job that runs long to push back the
> bookings after it, **so that** the rest of the day's customers are told in
> time.

**Not built (D4).** Deciding *what* an overrun moves is a product question the
brief doesn't answer. It is listed in the README's known limitations.

---

## Known limits that touch these stories

| | Story | What the user would see |
|---|---|---|
| B5 | US-3, US-4 | Only the first 8 technician-and-bay pairs are tried (`BOOKING_MAX_CANDIDATE_PAIRS`). Under heavy load a slot can be refused as full while a valid pair still existed further down the list. |
| E4 | US-6 | A double-click on a fully booked specialist job gets a `409` on this branch (see US-6). |
| F1 | US-12 | A sick technician's existing jobs are not moved. |
| D4 | US-15 | Overruns don't push the day back. |
| — | US-9 | No route sets `NO_SHOW`, `IN_PROGRESS` or `COMPLETED`. |
