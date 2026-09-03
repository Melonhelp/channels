import { BUNDLED_AT, CONTRACT_MD, INSTAGRAM_MD } from './generated/docs.js';

export interface DocSource {
  key: 'contract' | 'instagram';
  uri: string;
  title: string;
  markdown: string;
}

export const DOC_SOURCES: DocSource[] = [
  {
    key: 'contract',
    uri: 'channels://docs/contract',
    title: 'Melonhelp Channels — public contract (API, webhook envelope, event catalogue)',
    markdown: CONTRACT_MD,
  },
  {
    key: 'instagram',
    uri: 'channels://docs/instagram',
    title: 'Instagram by Melonhelp Channels (setup links, 24h window, media, comments)',
    markdown: INSTAGRAM_MD,
  },
];

export const DOCS_BUNDLED_AT = BUNDLED_AT;

export interface Section {
  doc: DocSource['key'];
  heading: string;
  level: number;
  body: string;
}

let cache: Section[] | undefined;

/** Splits every bundled document into `#`-delimited sections, once. */
export function sections(): Section[] {
  if (cache) return cache;
  const all: Section[] = [];
  for (const source of DOC_SOURCES) {
    let heading = source.title;
    let level = 1;
    let buffer: string[] = [];
    const flush = () => {
      const body = buffer.join('\n').trim();
      if (body || all.length === 0) {
        all.push({ doc: source.key, heading, level, body });
      }
      buffer = [];
    };
    for (const line of source.markdown.split(/\r?\n/)) {
      const match = /^(#{1,6})\s+(.*)$/.exec(line);
      if (match && match[1] && match[2]) {
        flush();
        level = match[1].length;
        heading = match[2].trim();
        continue;
      }
      buffer.push(line);
    }
    flush();
  }
  cache = all;
  return all;
}

function normalise(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

export interface SearchHit extends Section {
  score: number;
}

/** Keyword search over the bundled docs. Headings are worth more than body text. */
export function searchDocs(query: string, options: { limit?: number; doc?: DocSource['key'] } = {}): SearchHit[] {
  const terms = normalise(query).split(/[^a-z0-9_.*]+/).filter((term) => term.length > 1);
  if (terms.length === 0) return [];
  const hits: SearchHit[] = [];

  for (const section of sections()) {
    if (options.doc && section.doc !== options.doc) continue;
    const heading = normalise(section.heading);
    const body = normalise(section.body);
    let score = 0;
    for (const term of terms) {
      score += countOccurrences(heading, term) * 8;
      score += countOccurrences(body, term);
    }
    // Reward sections matching every term.
    if (terms.every((term) => heading.includes(term) || body.includes(term))) score += 5 * terms.length;
    if (score > 0) hits.push({ ...section, score });
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, options.limit ?? 5);
}

export function renderHits(hits: SearchHit[], maxChars = 2400): string {
  if (hits.length === 0) {
    return 'No section matched. Try broader keywords, or read the whole document with `{"action":"get","params":{"doc":"contract"}}`.';
  }
  return hits
    .map((hit) => {
      const body = hit.body.length > maxChars ? `${hit.body.slice(0, maxChars)}\n…(truncated)` : hit.body;
      return `## ${hit.heading}\n_source: ${hit.doc === 'contract' ? 'docs/CONTRACT.md' : 'docs/INSTAGRAM_API.md'}_\n\n${body}`;
    })
    .join('\n\n---\n\n');
}

export function getDoc(key: string): DocSource | undefined {
  return DOC_SOURCES.find((source) => source.key === key);
}

export function listSections(doc?: DocSource['key']): Array<{ doc: string; heading: string; level: number }> {
  return sections()
    .filter((section) => (doc ? section.doc === doc : true))
    .map(({ doc: key, heading, level }) => ({ doc: key, heading, level }));
}
