export const slug = (value) => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\s\-_.'’]+/g, '');

const aliases = new Map([
  ['devil', 'devilsisland'], ['gojail', 'gotojail'], ['club', 'nightclub'],
  ['tax', 'taxbureau'], ['news', 'newsagency'], ['exchange', 'stockexchange'],
]);

export function matchesTile(tile, query) {
  const id = aliases.get(query) ?? query;
  return slug(tile.id) === id || slug(tile.kind) === id || (tile.region != null && slug(tile.region) === id);
}
