/**
 * Swaps `Intl.NumberFormat`'s locale grouping separator for the
 * apostrophe the application standardises on (phone feedback,
 * 2026-12-26): it-IT groups with "." (`7.392,68`) and en-GB with ","
 * (`7,392.68`), both become `7'392,68` / `7'392.68`. The decimal
 * separator ("," in it-IT, "." in en-GB) is untouched — each locale's
 * decimals and grouping never share a character, so a global replace
 * of the grouping character is safe.
 */
export function regroup(formatted: string, locale: string): string {
  return locale === 'it-IT'
    ? formatted.replace(/\./g, "'")
    : formatted.replace(/,/g, "'");
}