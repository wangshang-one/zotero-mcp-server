import { BridgeError } from './gateway-error.sys.mjs';
import { exact } from './library-read-contract.sys.mjs';

export const ADD_BY_IDENTIFIER = 'item.add_by_identifier';
export const IDENTIFIER_BATCH_ITEMS = 10;
export const IDENTIFIER_PREPARES_PER_CLIENT = 2;
export const LOOKUP_MS = 30_000;
export const IDENTIFIER_SOCKET_MS = 40_000;
export const IDENTIFIER_ADMISSION_MARGIN_MS = 2_000;
export const IDENTIFIER_LENGTH = 1024;
export const identifierTypes = ['doi', 'isbn', 'pmid', 'arxiv'] as const;
export type Identifier = { type: (typeof identifierTypes)[number]; value: string };
export type IdentifierMetadata = {
  json: Record<string, unknown> & { itemType: string };
  duplicateValues: string[];
};
export type IdentifierLookup = { items: unknown[] } | { failureCode: 'TIMEOUT' | 'LOOKUP_FAILED' };

export function identifierAddCount(items: unknown) {
  return Array.isArray(items) ? items.filter((item) => item?.capability === ADD_BY_IDENTIFIER).length : 0;
}

export function doiValue(value: string) {
  let doi = value.trim().replace(/^(?:doi:\s*|info:doi\/|urn:doi:)/i, '');
  const resolver = /^(?:https?:\/\/)?(?:(?:dx|www)\.)?doi\.org\//i.exec(doi);
  if (resolver) {
    try {
      doi = decodeURIComponent(doi.slice(resolver[0].length));
    } catch {
      return undefined;
    }
  }
  doi = doi.replace(/[.,;]+$/, '').toLowerCase();
  return /^10\.\d{4,9}\/[^\s\p{C}]+$/u.test(doi) ? doi : undefined;
}

export function isbnValue(value: string) {
  const isbn = value.trim().replace(/[ -]/g, '').toUpperCase();
  const checksum13 = (digits: string) =>
    (10 - ([...digits].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
  if (/^97[89]\d{10}$/.test(isbn))
    return checksum13(isbn.slice(0, 12)) === Number(isbn[12]) ? isbn : undefined;
  if (!/^\d{9}[\dX]$/.test(isbn)) return undefined;
  if ([...isbn].reduce((sum, digit, i) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - i), 0) % 11)
    return undefined;
  const prefix = '978' + isbn.slice(0, 9);
  return prefix + checksum13(prefix);
}

export function isbnValues(value: string) {
  return [
    ...new Set(
      [...value.matchAll(/(?<![\dX])(?:97[ -]?[89](?:[ -]?\d){10}|\d(?:[ -]?\d){8}[ -]?[\dX])(?![\dX])/gi)]
        .map(([candidate]) => isbnValue(candidate))
        .filter((isbn): isbn is string => !!isbn),
    ),
  ];
}

export function identifierInput(input: unknown): Identifier {
  const { type, value } = exact(input, 'type,value');
  if (typeof value !== 'string' || value.length > IDENTIFIER_LENGTH) throw new BridgeError('INVALID_INPUT');
  const trimmed = value.trim();
  switch (type) {
    case 'doi': {
      const doi = doiValue(trimmed);
      if (doi && doi.length <= IDENTIFIER_LENGTH) return { type, value: doi };
      break;
    }
    case 'isbn': {
      const isbn = isbnValue(trimmed);
      if (isbn) return { type, value: isbn };
      break;
    }
    case 'pmid':
      if (/^\d+$/.test(trimmed)) return { type, value: trimmed };
      break;
    case 'arxiv': {
      const id = trimmed.replace(/^arxiv:\s*/i, '').toLowerCase();
      if (
        /^(?:\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z][a-z-]*(?:\.[a-z]{2})?\/\d{2}(?:0[1-9]|1[0-2])\d{3})(?:v[1-9]\d*)?$/.test(
          id,
        )
      )
        return {
          type,
          value: id.replace(
            /^([a-z-]+\.)([a-z]{2})\//,
            (_, archive, subject) => archive + subject.toUpperCase() + '/',
          ),
        };
      break;
    }
  }
  throw new BridgeError('INVALID_INPUT');
}
