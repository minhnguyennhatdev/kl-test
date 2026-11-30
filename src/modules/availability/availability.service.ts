import { Injectable } from '@nestjs/common';
import { DAY_MS, MINUTE_MS } from '@commons/constants/index.js';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { DomainError } from '@commons/exceptions/domain.exception.js';
import { ClockService } from '@commons/modules/clock/clock.service.js';
import { MetricsService } from '@commons/modules/metrics/metrics.service.js';
import { type PageView, pageView } from '@commons/dtos/pagination.dto.js';
import { config } from '@configs/configuration.js';
import { halfOpenRange } from '@databases/postgres/range.js';
import {
  type AvailableSlot,
  computeAvailability,
  nearestSlots,
} from '@modules/availability/domain/availability.js';
import { TimeSlot } from '@commons/time/time-slot.js';
import {
  type AvailabilitySlotView,
  type AvailabilityView,
  toSlotView,
} from '@modules/availability/dtos/availability.dto.js';
import { AvailabilityRepository } from '@modules/availability/availability.repository.js';
import type {
  AvailabilitySearch,
  DealershipCalendar,
  NearestSearch,
  ServiceContext,
} from '@modules/availability/availability.types.js';

@Injectable()
export class AvailabilityService {
  constructor(
    private readonly calendars: AvailabilityRepository,
    private readonly clock: ClockService,
    private readonly metrics: MetricsService,
  ) {}

  async search(query: AvailabilitySearch): Promise<AvailabilityView> {
    const startedAt = process.hrtime.bigint();
    try {
      return await this.searchNow(query);
    } finally {
      this.metrics.availabilitySearch(Number(process.hrtime.bigint() - startedAt) / 1e9);
    }
  }

  private async searchNow(query: AvailabilitySearch): Promise<AvailabilityView> {
    if (query.principalDealershipId && query.principalDealershipId !== query.dealershipId) {
      throw new DomainError(
        DOMAIN_ERROR.DEALERSHIP_SCOPE_VIOLATION,
        'You cannot read another dealership’s diary',
        { requested: query.dealershipId },
      );
    }

    const context = await this.calendars.loadServiceContext({
      dealershipId: query.dealershipId,
      serviceTypeCode: query.serviceTypeCode,
    });

    const granularityMinutes = query.granularityMinutes ?? config.AVAILABILITY.GRANULARITY_MINUTES;
    const window = this.boundedWindow(query.from, query.to);
    const matching = window ? await this.slotsIn(context, window, granularityMinutes) : [];
    const page: PageView = pageView(query, matching.length);
    const slots = matching.slice(page.offset, page.offset + page.limit);

    return {
      dealershipId: context.dealership.id,
      timezone: context.dealership.timezone,
      serviceType: {
        code: context.serviceType.code,
        name: context.serviceType.name,
        durationMinutes: context.serviceType.durationMinutes,
      },
      window: { from: query.from.toISOString(), to: query.to.toISOString() },
      granularityMinutes,
      slots: slots.map(toSlotView),
      page,
    };
  }

  /**
   * The calendar a booking is planned against. Exposed so the appointment module
   * reads dealerships and service types through this module rather than owning
   * a second copy of the same queries.
   */
  async serviceContext(input: {
    dealershipId: string;
    serviceTypeCode: string;
  }): Promise<ServiceContext> {
    return this.calendars.loadServiceContext(input);
  }

  async dealershipCalendar(dealershipId: string): Promise<DealershipCalendar> {
    return this.calendars.loadDealershipCalendar(dealershipId);
  }

  /** Nearest bookable starts to a desired time. Used to enrich a 409 (ASM-3). */
  async nearest(query: NearestSearch): Promise<AvailabilitySlotView[]> {
    if (query.count <= 0) return [];

    const context = await this.calendars.loadServiceContext({
      dealershipId: query.dealershipId,
      serviceTypeCode: query.serviceTypeCode,
    });

    // Earlier slots are as useful as later ones to someone who just lost a race,
    // so the search is centred on what they asked for rather than starting there.
    const around = query.around.getTime();
    const window = this.boundedWindow(
      new Date(around - DAY_MS),
      new Date(around + config.AVAILABILITY.ALTERNATIVE_HORIZON_DAYS * DAY_MS),
    );
    if (!window) return [];

    const slots = await this.slotsIn(context, window, config.AVAILABILITY.GRANULARITY_MINUTES);
    return nearestSlots(slots, query.around, query.count).map(toSlotView);
  }

  private async slotsIn(
    context: ServiceContext,
    window: TimeSlot,
    granularityMinutes: number,
  ): Promise<AvailableSlot[]> {
    const holdMinutes =
      context.serviceType.durationMinutes + context.dealership.turnaroundBufferMinutes;

    const calendars = await this.calendars.loadCalendars({
      dealershipId: context.dealership.id,
      // Padded: a job starting just inside the window is blocked by something
      // that starts just outside it, and `slot && window` would not have fetched
      // that row.
      windowRange: halfOpenRange(
        window.start,
        new Date(window.end.getTime() + holdMinutes * MINUTE_MS),
      ),
      requiredSkills: context.serviceType.requiredSkills,
      requiredCapabilities: context.serviceType.requiredCapabilities,
    });

    return computeAvailability({
      window,
      schedule: context.schedule,
      durationMinutes: context.serviceType.durationMinutes,
      turnaroundBufferMinutes: context.dealership.turnaroundBufferMinutes,
      granularityMinutes,
      earliestStart: new Date(
        this.clock.now().getTime() + config.BOOKING.MIN_LEAD_MINUTES * MINUTE_MS,
      ),
      technicians: calendars.technicians,
      bays: calendars.bays,
    });
  }

  /**
   * Bounded so one caller cannot ask for a year, and clipped to the booking
   * horizon so the read path never offers a slot the write path would refuse.
   * `undefined` means the window survives the clipping with nothing left in it.
   */
  private boundedWindow(from: Date, to: Date): TimeSlot | undefined {
    if (to.getTime() <= from.getTime()) {
      throw new DomainError(
        DOMAIN_ERROR.INVALID_TIME_SLOT,
        'The availability window must end after it starts',
        { from: from.toISOString(), to: to.toISOString() },
      );
    }

    const maxMs = config.AVAILABILITY.MAX_WINDOW_DAYS * DAY_MS;
    if (to.getTime() - from.getTime() > maxMs) {
      throw new DomainError(
        DOMAIN_ERROR.AVAILABILITY_WINDOW_TOO_WIDE,
        `An availability window may span at most ${config.AVAILABILITY.MAX_WINDOW_DAYS} days`,
        { maxWindowDays: config.AVAILABILITY.MAX_WINDOW_DAYS },
      );
    }

    const horizonEnd = this.clock.now().getTime() + config.BOOKING.HORIZON_DAYS * DAY_MS;
    const end = Math.min(to.getTime(), horizonEnd);
    return end <= from.getTime() ? undefined : TimeSlot.of(from, new Date(end));
  }
}
