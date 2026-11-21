import { z } from 'zod';
import {
  NOTEBOOK_CELL,
  NOTEBOOK_FIELDS,
  NOTEBOOK_DICTIONARY_FIELDS,
  NOTEBOOK_LABEL,
  NOTEBOOK_RESULTS,
  metricIssueCodes,
  metricResultsInput,
  notebookBulletsInput,
  notebookMarkers,
  breakthroughKinds,
  sectionStatuses,
  NOTEBOOK_BULLETS,
  metricTypes,
} from '../shared/notebook-codec.sys.mjs';

const label = z.string().min(1).max(NOTEBOOK_LABEL);
const cell = z.string().max(NOTEBOOK_CELL);
export const notebookResultsSchema = z
  .array(
    z.strictObject({
      id: label,
      fields: z.preprocess(
        (value) => (Object.hasOwn(value ?? {}, '__proto__') ? undefined : value),
        z.record(label, z.union([cell, z.number(), z.null()])),
      ),
    }),
  )
  .max(NOTEBOOK_RESULTS);
export const notebookClientResultsSchema = notebookResultsSchema.refine((value) => {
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
  .max(2 * NOTEBOOK_FIELDS * NOTEBOOK_RESULTS);
export const metricDefinitionsSchema = z
  .array(
    z.strictObject({
      name: label,
      unit: z.string().max(NOTEBOOK_LABEL),
      type: z.enum(metricTypes),
      allowed: z.array(cell),
      category: label,
      description: cell,
    }),
  )
  .max(NOTEBOOK_DICTIONARY_FIELDS);

export const notebookMarkerSchema = z.enum(notebookMarkers);
const breakthroughSchema = z.strictObject({
  kind: z.enum(breakthroughKinds),
  claim: cell,
  quote: cell,
  location: cell,
  date: z.string().optional(),
  url: cell.optional(),
});
const bullets = {
  innovations: z.array(cell).max(NOTEBOOK_BULLETS),
  breakthroughs: z.array(breakthroughSchema).max(NOTEBOOK_BULLETS),
  limitations: z.array(cell).max(NOTEBOOK_BULLETS),
};
export const notebookBulletsSchema = z
  .strictObject({
    innovations: bullets.innovations.optional(),
    breakthroughs: bullets.breakthroughs.optional(),
    limitations: bullets.limitations.optional(),
  })
  .refine((value) => {
    try {
      notebookBulletsInput(value);
      return true;
    } catch {
      return false;
    }
  });
const status = z.enum(sectionStatuses);
export const notebookSectionsSchema = z.strictObject({
  innovations: z.strictObject({ status, bullets: bullets.innovations }),
  breakthroughs: z.strictObject({ status, bullets: bullets.breakthroughs }),
  limitations: z.strictObject({ status, bullets: bullets.limitations }),
});
