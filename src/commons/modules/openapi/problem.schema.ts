import { z } from 'zod';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { availabilitySlotViewSchema } from '@modules/availability/dtos/availability.dto.js';

/**
 * RFC 9457. `type` is the stable slug a client branches on, so the document
 * lists every value the domain can produce — a client can then be written
 * against the contract rather than against observed English. It is typed as a
 * string rather than an enum because framework failures that never reach the
 * domain (a malformed body, say) are slugified from their status instead.
 *
 * Deliberately a loose object: RFC 9457 allows extension members, and this API
 * uses them to say *why* — `qualifiedTechnicians`, `requiredSkills`, and the
 * `alternatives` below. Generating `additionalProperties: false` here would
 * document a contract the service does not keep.
 */
export const problemSchema = z.looseObject({
  type: z
    .string()
    .describe(
      `Stable, machine-readable reason. Domain values: ${Object.values(DOMAIN_ERROR)
        .sort()
        .join(', ')}. Anything else is a slugified HTTP status.`,
    ),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  /** Echoed from the request, or generated. Ties a failure to its log lines. */
  correlationId: z.string().optional(),
  /**
   * On a 409 the workshop could do the job, just not then — so it offers the
   * nearest starts it can. Absent on a vehicle clash, which availability has no
   * way to advise on.
   */
  alternatives: z.array(availabilitySlotViewSchema).optional(),
});
