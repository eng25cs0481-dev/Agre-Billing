import { csvParser } from './csvParser';
import { emptyBundle, tallyXmlParser } from './tallyXmlParser';
import { xlsxParser } from './xlsxParser';
import type { FormatParser, ImportEntityType, ParsedImportBundle } from './types';

/** Pluggable parser registry — add additional formats later with zero core changes. */
export const IMPORT_PARSERS: FormatParser[] = [tallyXmlParser, xlsxParser, csvParser];

export function detectParser(fileName: string, content: string | Uint8Array): FormatParser | null {
  return IMPORT_PARSERS.find((p) => p.canParse(fileName, content)) ?? null;
}

export async function parseImportFiles(
  files: Array<{ name: string; content: string | Uint8Array }>,
  defaultEntity?: ImportEntityType
): Promise<ParsedImportBundle> {
  const combined = emptyBundle('unknown', '');
  combined.sourceFiles = [];
  const unsupported = new Set<string>();

  for (const file of files) {
    const parser = detectParser(file.name, file.content);
    if (!parser) {
      combined.issues.push({
        severity: 'error',
        code: 'UNSUPPORTED_FORMAT',
        entityType: 'file',
        recordKey: file.name,
        recordLabel: file.name,
        message: `Unsupported file format for "${file.name}". Supported: Tally XML (.xml), Excel (.xlsx), CSV (.csv).`,
      });
      continue;
    }

    const parsed = await parser.parse(file.name, file.content, defaultEntity);
    if (combined.format === 'unknown') combined.format = parsed.format;
    combined.sourceFiles.push(file.name);
    combined.companies.push(...parsed.companies);
    combined.ledgerGroups.push(...parsed.ledgerGroups);
    combined.ledgers.push(...parsed.ledgers);
    combined.units.push(...parsed.units);
    combined.categories.push(...parsed.categories);
    combined.products.push(...parsed.products);
    combined.vouchers.push(...parsed.vouchers);
    combined.issues.push(...parsed.issues);
    for (const f of parsed.unsupportedFeatures) unsupported.add(f);
  }

  combined.unsupportedFeatures = Array.from(unsupported);
  return combined;
}
