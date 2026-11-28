import { z } from 'zod';

export const PAGE_DEFAULTS = { limit: 50, offset: 0 } as const;

/**
 * Offset paging rather than a cursor. These lists are one workshop day, bounded
 * and re-read constantly, and an advisor jumps to a page far more often than
 * they walk a cursor to the end. The usual cost applies — rows written while you
 * page can shift the window — which for a diary that is re-read anyway is fair.
 */
export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(PAGE_DEFAULTS.limit),
  offset: z.coerce.number().int().min(0).max(100_000).default(PAGE_DEFAULTS.offset),
});

export const pageViewSchema = z.object({
  limit: z.number().int(),
  offset: z.number().int(),
  /** Rows matching the filter, before the window is applied. */
  total: z.number().int(),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;
export type PageView = z.infer<typeof pageViewSchema>;

export function pageView(query: Partial<PageQuery>, total: number): PageView {
  return {
    limit: query.limit ?? PAGE_DEFAULTS.limit,
    offset: query.offset ?? PAGE_DEFAULTS.offset,
    total,
  };
}
