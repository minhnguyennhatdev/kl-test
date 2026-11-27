import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOMAIN_ERROR } from '@commons/constants/exception.js';
import { buildOpenApiDocument } from '@commons/modules/openapi/openapi.document.js';

const COMMITTED = resolve(process.cwd(), 'docs/api/openapi.json');

type Json = Record<string, any>;

const document = buildOpenApiDocument() as Json;

describe('the OpenAPI document', () => {
  it('matches the committed contract', () => {
    const committed = JSON.parse(readFileSync(COMMITTED, 'utf8')) as Json;

    // The point of generating it: change a Zod schema without running
    // `npm run openapi` and this fails rather than the contract going quietly
    // stale.
    expect(committed).toEqual(document);
  });

  it('describes every route the service actually serves', () => {
    expect(Object.keys(document.paths).sort((a, b) => a.localeCompare(b))).toEqual([
      '/api/v1/appointments',
      '/api/v1/appointments/{id}',
      '/api/v1/appointments/{id}/cancellation',
      '/api/v1/dealerships',
      '/api/v1/dealerships/{dealershipId}/availability',
      '/api/v1/dealerships/{dealershipId}/service-types',
      '/api/v1/dealerships/{dealershipId}/vehicles',
      '/healthz',
      '/metrics',
      '/readyz',
    ]);
  });

  it('documents every failure a caller can be given a slug for', () => {
    const described = document.components.schemas.Problem.properties.type.description as string;

    for (const code of Object.values(DOMAIN_ERROR)) {
      expect(described).toContain(code);
    }
  });

  it('derives the booking request from the schema that validates it', () => {
    const body = document.components.schemas.BookAppointmentRequest;

    expect([...body.required].sort((a: string, b: string) => a.localeCompare(b))).toEqual([
      'dealershipId',
      'desiredStart',
      'serviceTypeCode',
      'vin',
    ]);
    // Never a technician or a bay: the system assigns those (ASM-1).
    expect(Object.keys(body.properties)).not.toContain('technicianId');
    expect(Object.keys(body.properties)).not.toContain('serviceBayId');
  });

  it('derives availability query parameters from the same schema too', () => {
    const parameters = document.paths['/api/v1/dealerships/{dealershipId}/availability'].get
      .parameters as Json[];
    const query = parameters.filter((parameter) => parameter.in === 'query');

    expect(
      query.map((parameter) => String(parameter.name)).sort((a, b) => a.localeCompare(b)),
    ).toEqual(['from', 'granularityMinutes', 'serviceTypeCode', 'to']);
    expect(query.find((parameter) => parameter.name === 'granularityMinutes')).toMatchObject({
      required: false,
      schema: { type: 'integer', minimum: 5, maximum: 480 },
    });
  });

  it('answers failures as problem+json, not as plain JSON', () => {
    const responses = document.paths['/api/v1/appointments'].post.responses as Json;

    expect(Object.keys(responses.success ?? {})).toEqual([]);
    for (const [status, response] of Object.entries(responses)) {
      const media = Object.keys((response as Json).content ?? {});
      expect(media).toEqual([
        Number(status) >= 400 ? 'application/problem+json' : 'application/json',
      ]);
    }
  });

  it('requires an Idempotency-Key to book', () => {
    const parameters = document.paths['/api/v1/appointments'].post.parameters as Json[];

    expect(parameters).toContainEqual(
      expect.objectContaining({ name: 'idempotency-key', in: 'header', required: true }),
    );
  });
});
