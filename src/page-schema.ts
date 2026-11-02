import { z } from 'zod';

/** Reviewed v2 synthetic result. Never accept arbitrary plugin output schemas. */
export function syntheticPageSchema(source: string, limit: number) {
  return z.object({ requestId: z.string().uuid(), capabilityId: z.literal('synthetic.read'),
    synthetic: z.literal(true), providerId: z.literal(source), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    coverage: z.object({ basis: z.literal('synthetic-fixture'), returned: z.number().int().nonnegative().max(limit), hasMore: z.boolean() }).strict(),
    warnings: z.array(z.literal('PROVIDER_DEGRADED')).max(1), nextCursor: z.string().min(1).max(100).optional(),
    data: z.array(z.object({ id: z.string().min(1).max(128), title: z.string().max(4096) }).strict()).max(limit)
  }).strict().refine(page => page.coverage.returned === page.data.length && page.coverage.hasMore === (page.nextCursor !== undefined)
    && new Set(page.data.map(row => row.id)).size === page.data.length);
}
