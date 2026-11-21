import { z } from 'zod';
import {
  METRICS_CELL,
  METRICS_FIELDS,
  METRICS_LABEL,
  METRICS_RESULTS,
  metricIssueCodes,
  metricResultsInput,
  metricTopic,
  metricTypes,
} from '../shared/metrics-codec.sys.mjs';

export const metricsTopicSchema = z.string().min(1).max(249).refine(metricTopic);
const label = z.string().min(1).max(METRICS_LABEL);
const cell = z.string().max(METRICS_CELL);
export const metricsResultsSchema = z
  .array(
    z.strictObject({
      id: label,
      fields: z.preprocess(
        (value) => (Object.hasOwn(value ?? {}, '__proto__') ? undefined : value),
        z.record(label, z.union([cell, z.number(), z.null()])),
      ),
    }),
  )
  .max(METRICS_RESULTS);
export const metricsClientResultsSchema = metricsResultsSchema.refine((value) => {
  try {
    metricResultsInput(value);
    return true;
  } catch {
    return false;
  }
});
export const metricIssuesSchema = z
  .array(
    z.strictObject({
      code: z.enum(metricIssueCodes),
      field: label.optional(),
      result: label.optional(),
    }),
  )
  .max(2 * METRICS_FIELDS * METRICS_RESULTS);
export const metricDefinitionsSchema = z
  .array(
    z.strictObject({
      name: label,
      unit: z.string().max(METRICS_LABEL),
      type: z.enum(metricTypes),
      allowed: z.array(cell),
      required: z.boolean(),
      description: cell,
    }),
  )
  .max(METRICS_FIELDS);
