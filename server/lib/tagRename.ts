export function createTagPathRenamer(oldPath: string, newPath: string) {
  const escapedPath = oldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A slash continues the same tag path. Other non-whitespace characters belong to a different tag.
  const pattern = new RegExp(`(?<=^|\\s)#${escapedPath}(?=/|\\s|$)`, 'g');

  return (content: string) => content.replace(pattern, () => `#${newPath}`);
}
