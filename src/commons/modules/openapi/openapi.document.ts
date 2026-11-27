import { z } from 'zod';
import { problemSchema } from '@commons/modules/openapi/problem.schema.js';
import { config } from '@configs/configuration.js';
import { ROUTER } from '@configs/route.config.js';
import {
  dealershipListSchema,
  serviceTypeListSchema,
  vehicleListSchema,
  vehicleQuerySchema,
} from '@modules/catalogue/dtos/catalogue.dto.js';
import {
  appointmentListSchema,
  appointmentViewSchema,
  rescheduleResultSchema,
} from '@modules/scheduling/dtos/appointment.dto.js';
import {
  availabilityQuerySchema,
  availabilityViewSchema,
} from '@modules/scheduling/dtos/availability.dto.js';
import { bookAppointmentSchema } from '@modules/scheduling/dtos/book-appointment.dto.js';
import { cancelAppointmentSchema } from '@modules/scheduling/dtos/cancel-appointment.dto.js';
import { listAppointmentsSchema } from '@modules/scheduling/dtos/list-appointments.dto.js';
import { rescheduleAppointmentSchema } from '@modules/scheduling/dtos/reschedule-appointment.dto.js';

type Json = Record<string, unknown>;

/**
 * OpenAPI 3.1, generated from the very schemas that validate requests and type
 * responses. `@nestjs/swagger` was the obvious candidate and was rejected: it
 * builds the document from `@ApiProperty()` decorators on DTO classes, and this
 * project has no DTO classes — validation is Zod through Nest's
 * `StandardSchemaValidationPipe`. Using it would mean maintaining a second,
 * decorator-shaped description of every payload beside the real one, which is
 * precisely the drift the document is supposed to prevent.
 *
 * A test compares this against the committed `docs/api/openapi.json`, so the two
 * cannot diverge without the suite failing.
 */
function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output'): Json {
  const generated = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io,
    unrepresentable: 'any',
  }) as Json;
  const { $schema: _ignored, ...rest } = generated;
  return rest;
}

/** Query parameters, derived from the same schema the handler validates with. */
function queryParameters(schema: z.ZodType): Json[] {
  const json = jsonSchemaOf(schema, 'input');
  const properties = (json.properties ?? {}) as Record<string, Json>;
  const required = new Set((json.required ?? []) as string[]);

  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    in: 'query',
    required: required.has(name),
    schema: propertySchema,
  }));
}

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });

const json = (description: string, schema: Json): Json => ({
  description,
  content: { 'application/json': { schema } },
});

const problem = (description: string): Json => ({
  description,
  content: { 'application/problem+json': { schema: ref('Problem') } },
});

const DEALERSHIP_HEADER: Json = {
  name: 'x-dealership-id',
  in: 'header',
  required: true,
  description: 'The principal’s dealership scope. Stubbed auth (ASM-13).',
  schema: { type: 'string', format: 'uuid' },
};

const CORRELATION_HEADER: Json = {
  name: 'x-correlation-id',
  in: 'header',
  required: false,
  description: 'Echoed back, and repeated in every problem+json body.',
  schema: { type: 'string' },
};

const APPOINTMENT_ID: Json = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
};

export function buildOpenApiDocument(): Json {
  const api = `/${config.PREFIX}`;

  return {
    openapi: '3.1.0',
    info: {
      title: 'Unified Service Scheduler',
      version: '0.1.0',
      description:
        'Resource-constrained appointment booking for dealership aftersales. ' +
        'Reads are advisory and may be stale; `POST /appointments` is the only ' +
        'authority on whether a booking is legal, and it is settled by PostgreSQL ' +
        'exclusion constraints rather than by application code.',
    },
    servers: [{ url: 'http://localhost:3000', description: 'docker compose' }],
    tags: [
      { name: 'availability', description: 'Advisory reads.' },
      { name: 'appointments', description: 'Authoritative writes and the lifecycle.' },
      { name: 'catalogue', description: 'Reference data a booking is assembled from.' },
      { name: 'operations', description: 'Probes and metrics, outside the versioned prefix.' },
    ],
    paths: {
      [`${api}/${ROUTER.DEALERSHIPS.default}`]: {
        get: {
          tags: ['catalogue'],
          summary: 'Dealerships',
          description:
            'Unscoped: a client must discover a dealership before it can send a ' +
            'scope header for one. A real deployment reads the principal’s own ' +
            'dealership from the token and drops this (ASM-13).',
          parameters: [CORRELATION_HEADER],
          responses: {
            '200': json('Dealerships, by name.', ref('DealershipList')),
          },
        },
      },

      [`${api}/${ROUTER.DEALERSHIPS.default}/{dealershipId}/service-types`]: {
        get: {
          tags: ['catalogue'],
          summary: 'What this dealership can service',
          description:
            'Each entry carries the duration and the skills and capabilities the ' +
            'job needs, which is what makes a 422 explicable to a client.',
          parameters: [
            {
              name: 'dealershipId',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            DEALERSHIP_HEADER,
            CORRELATION_HEADER,
          ],
          responses: {
            '200': json('Service types, by name.', ref('ServiceTypeList')),
            '403': problem('Another dealership’s catalogue.'),
            '404': problem('No such dealership.'),
          },
        },
      },

      [`${api}/${ROUTER.DEALERSHIPS.default}/{dealershipId}/vehicles`]: {
        get: {
          tags: ['catalogue'],
          summary: 'Vehicles this dealership looks after',
          description:
            'Bounded and searchable: callers search, they do not enumerate. A ' +
            'vehicle reaches a dealership through its customer — the vehicle row ' +
            'itself is tenant-free, so one VIN is one car everywhere (ASM-17).',
          parameters: [
            {
              name: 'dealershipId',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            ...queryParameters(vehicleQuerySchema),
            DEALERSHIP_HEADER,
            CORRELATION_HEADER,
          ],
          responses: {
            '200': json('Vehicles, by VIN.', ref('VehicleList')),
            '403': problem('Another dealership’s customers.'),
            '404': problem('No such dealership.'),
          },
        },
      },

      [`${api}/${ROUTER.AVAILABILITY.default.replace(':dealershipId', '{dealershipId}')}`]: {
        get: {
          tags: ['availability'],
          summary: 'Bookable starts for a service type',
          description:
            'Candidate starts are anchored to the dealership’s opening time rather ' +
            'than to the caller’s clock. Advisory: a slot listed here can still lose ' +
            'a race at POST /appointments.',
          parameters: [
            {
              name: 'dealershipId',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            ...queryParameters(availabilityQuerySchema),
            DEALERSHIP_HEADER,
            CORRELATION_HEADER,
          ],
          responses: {
            '200': json('Slots, ascending.', ref('AvailabilityView')),
            '403': problem('Another dealership’s diary.'),
            '422': problem('Window inverted, or wider than policy allows.'),
          },
        },
      },

      [`${api}/${ROUTER.APPOINTMENTS.default}`]: {
        post: {
          tags: ['appointments'],
          summary: 'Book an appointment',
          description:
            'Names a vehicle, a service type, a dealership and a time — not a ' +
            'technician or a bay, which the system assigns. Requires an ' +
            'Idempotency-Key: a replay answers 200 with the original booking.',
          parameters: [
            {
              name: 'idempotency-key',
              in: 'header',
              required: true,
              description: 'Makes a retry safe. Reusing one for a different payload is an error.',
              schema: { type: 'string' },
            },
            DEALERSHIP_HEADER,
            CORRELATION_HEADER,
          ],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref('BookAppointmentRequest') } },
          },
          responses: {
            '201': json('Booked.', ref('AppointmentView')),
            '200': json(
              'Replayed: the key had been used for this exact request.',
              ref('AppointmentView'),
            ),
            '400': problem('No Idempotency-Key.'),
            '403': problem('Booking into another dealership.'),
            '404': problem('No such dealership or vehicle here.'),
            '409': problem(
              'Not then. Carries the nearest bookable starts in `alternatives`, ' +
                'except for a vehicle clash, which availability cannot advise on.',
            ),
            '422': problem('Never: the calendar, or a skill or capability nobody has.'),
          },
        },
        get: {
          tags: ['appointments'],
          summary: 'The workshop’s day',
          parameters: [
            ...queryParameters(listAppointmentsSchema),
            DEALERSHIP_HEADER,
            CORRELATION_HEADER,
          ],
          responses: {
            '200': json('Appointments, by start time.', ref('AppointmentList')),
            '403': problem('No dealership scope.'),
          },
        },
      },

      [`${api}/${ROUTER.APPOINTMENTS.default}/{id}`]: {
        get: {
          tags: ['appointments'],
          summary: 'Read one appointment',
          parameters: [APPOINTMENT_ID, DEALERSHIP_HEADER, CORRELATION_HEADER],
          responses: {
            '200': json('The appointment.', ref('AppointmentView')),
            '403': problem('No dealership scope.'),
            '404': problem('No such appointment here.'),
          },
        },
        patch: {
          tags: ['appointments'],
          summary: 'Reschedule',
          description:
            'The appointment keeps its id. The technician and bay are reassigned ' +
            'from scratch, and the move never collides with the slot it is vacating.',
          parameters: [APPOINTMENT_ID, DEALERSHIP_HEADER, CORRELATION_HEADER],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref('RescheduleAppointmentRequest') } },
          },
          responses: {
            '200': json('Moved, with where it came from.', ref('RescheduleResult')),
            '403': problem('No dealership scope.'),
            '404': problem('No such appointment here.'),
            '409': problem('Not then, or the appointment is not in a movable state.'),
            '422': problem('The calendar says no.'),
          },
        },
      },

      [`${api}/${ROUTER.APPOINTMENTS.default}/{id}/cancellation`]: {
        post: {
          tags: ['appointments'],
          summary: 'Cancel',
          description:
            'Asks for a state, not a transition, so a retried cancellation answers ' +
            '200 with the same body. The slot is rebookable the moment this commits.',
          parameters: [APPOINTMENT_ID, DEALERSHIP_HEADER, CORRELATION_HEADER],
          requestBody: {
            required: false,
            content: { 'application/json': { schema: ref('CancelAppointmentRequest') } },
          },
          responses: {
            '200': json('Cancelled.', ref('AppointmentView')),
            '403': problem('No dealership scope.'),
            '404': problem('No such appointment here.'),
            '409': problem('Already finished; it cannot be cancelled.'),
          },
        },
      },

      [`/${ROUTER.HEALTH.LIVENESS}`]: {
        get: {
          tags: ['operations'],
          summary: 'Liveness',
          description: 'No dependencies: restarting the container cannot fix PostgreSQL.',
          responses: { '200': { description: 'Alive.' } },
        },
      },
      [`/${ROUTER.HEALTH.READINESS}`]: {
        get: {
          tags: ['operations'],
          summary: 'Readiness',
          description: 'Database reachable and no pending migrations.',
          responses: {
            '200': { description: 'Ready to serve bookings.' },
            '503': { description: 'Not ready.' },
          },
        },
      },
      [`/${ROUTER.METRICS}`]: {
        get: {
          tags: ['operations'],
          summary: 'Prometheus exposition',
          responses: {
            '200': { description: 'Metrics.', content: { 'text/plain': {} } },
          },
        },
      },
    },

    components: {
      schemas: {
        BookAppointmentRequest: jsonSchemaOf(bookAppointmentSchema, 'input'),
        RescheduleAppointmentRequest: jsonSchemaOf(rescheduleAppointmentSchema, 'input'),
        CancelAppointmentRequest: jsonSchemaOf(cancelAppointmentSchema, 'input'),
        AppointmentView: jsonSchemaOf(appointmentViewSchema, 'output'),
        AppointmentList: jsonSchemaOf(appointmentListSchema, 'output'),
        RescheduleResult: jsonSchemaOf(rescheduleResultSchema, 'output'),
        AvailabilityView: jsonSchemaOf(availabilityViewSchema, 'output'),
        DealershipList: jsonSchemaOf(dealershipListSchema, 'output'),
        ServiceTypeList: jsonSchemaOf(serviceTypeListSchema, 'output'),
        VehicleList: jsonSchemaOf(vehicleListSchema, 'output'),
        Problem: {
          ...jsonSchemaOf(problemSchema, 'output'),
          description: 'RFC 9457. Branch on `type`, never on the English in `title`.',
        },
      },
    },
  };
}
