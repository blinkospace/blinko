/**
 * Escape user search text for use inside a SQL LIKE/ILIKE pattern.
 *
 * PostgreSQL treats `%` and `_` as wildcards and `\` as the default escape
 * character. Prisma `contains` builds an ILIKE pattern from the value it is
 * given, so unescaped search text such as `50%` or `report_v2` matches notes
 * that do not contain that text. Escaping makes the search match literally.
 */
export const escapeSearchText = (searchText: string): string =>
  searchText.replace(/[\\%_]/g, (character) => `\\${character}`);
