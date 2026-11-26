import { DomainError } from '@commons/exceptions/domain.exception.js';

const MINUTE_MS = 60_000;

/**
 * A half-open interval `[start, end)` on the absolute timeline.
 *
 * Half-open is load-bearing. A 09:00-10:00 and a 10:00-11:00 booking for one
 * technician are adjacent, not overlapping, so consecutive jobs are legal. Make
 * the upper bound inclusive and every back-to-back booking in the workshop is
 * rejected. The same convention is enforced in the database by the CHECK on
 * `appointment.slot` in migration 0004.
 *
 * Instants are absolute. Durations are added in milliseconds, never in wall-clock
 * hours, so a two-hour job across a daylight-saving boundary occupies two real
 * hours of workshop time.
 */
export class TimeSlot {
  private constructor(
    private readonly startMs: number,
    private readonly endMs: number,
  ) {}

  static of(start: Date, end: Date): TimeSlot {
    const startMs = start.getTime();
    const endMs = end.getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new DomainError('invalid-time-slot', 'A time slot needs two valid instants');
    }
    if (endMs <= startMs) {
      throw new DomainError(
        'invalid-time-slot',
        `A time slot must end after it starts (got ${start.toISOString()} to ${end.toISOString()})`,
        { start: start.toISOString(), end: end.toISOString() },
      );
    }
    return new TimeSlot(startMs, endMs);
  }

  static fromDuration(start: Date, durationMinutes: number): TimeSlot {
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      throw new DomainError(
        'invalid-time-slot',
        `A service duration must be a positive number of minutes (got ${durationMinutes})`,
        { durationMinutes },
      );
    }
    return TimeSlot.of(start, new Date(start.getTime() + durationMinutes * MINUTE_MS));
  }

  get start(): Date {
    return new Date(this.startMs);
  }

  get end(): Date {
    return new Date(this.endMs);
  }

  /** The last instant the slot actually occupies, `end` being exclusive. */
  get lastInstant(): Date {
    return new Date(this.endMs - 1);
  }

  get durationMinutes(): number {
    return (this.endMs - this.startMs) / MINUTE_MS;
  }

  overlaps(other: TimeSlot): boolean {
    return this.startMs < other.endMs && other.startMs < this.endMs;
  }

  /** Touching end-to-start. Adjacent slots never overlap. */
  abuts(other: TimeSlot): boolean {
    return this.endMs === other.startMs || other.endMs === this.startMs;
  }

  contains(other: TimeSlot): boolean {
    return this.startMs <= other.startMs && other.endMs <= this.endMs;
  }

  containsInstant(instant: Date): boolean {
    const ms = instant.getTime();
    return this.startMs <= ms && ms < this.endMs;
  }

  /** Used to turn a service window into the range its resources are blocked for. */
  extendEndBy(minutes: number): TimeSlot {
    if (!Number.isFinite(minutes) || minutes < 0) {
      throw new DomainError('invalid-time-slot', `Cannot extend a slot by ${minutes} minutes`, {
        minutes,
      });
    }
    return minutes === 0 ? this : new TimeSlot(this.startMs, this.endMs + minutes * MINUTE_MS);
  }

  equals(other: TimeSlot): boolean {
    return this.startMs === other.startMs && this.endMs === other.endMs;
  }

  toString(): string {
    return `[${this.start.toISOString()}, ${this.end.toISOString()})`;
  }
}

/** True when any one of the windows fully contains the slot. */
export function containedInAny(slot: TimeSlot, windows: readonly TimeSlot[]): boolean {
  return windows.some((window) => window.contains(slot));
}

export function overlapsAny(slot: TimeSlot, others: readonly TimeSlot[]): boolean {
  return others.some((other) => other.overlaps(slot));
}
