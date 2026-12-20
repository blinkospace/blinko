export function createTagPathRenamer(oldPath: string, newPath: string) {
  const escapedPath = oldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A slash continues the same tag path. Other non-whitespace characters belong to a different tag.
  const pattern = new RegExp(`(?<=^|\\s)#${escapedPath}(?=/|\\s|$)`, 'g');

  return (content: string) => content.replace(pattern, () => `#${newPath}`);
}

export function createTagPathRemover(path: string) {
  const parent = path.split('/').slice(0, -1).join('/');
  // Match the tags indexed by note.upsert, leaving fenced code and unrelated text intact.
  const pattern = /```[\s\S]*?```|(?<=^|\s)\\*#[^\s#]+(?=\s|$)/g;

  return (content: string) => content.replace(pattern, (token) => {
    if (token.startsWith('```')) return token;
    const tag = token.replace(/\\/g, '').slice(1).split('/').filter(Boolean).join('/');
    if (tag !== path && !tag.startsWith(path + '/')) return token;
    return parent ? '#' + parent : '';
  });
}
