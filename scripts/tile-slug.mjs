export const slug = (value) => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\s\-_.'’]+/g, '');

export function matchesTile(tile, query) {
  return slug(tile.id) === query || slug(tile.kind) === query || (tile.region != null && slug(tile.region) === query);
}
