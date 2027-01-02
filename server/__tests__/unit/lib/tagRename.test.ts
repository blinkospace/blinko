import { describe, expect, test } from 'bun:test';
import { createTagPathRemover, createTagPathRenamer } from '../../../lib/tagRename';

describe('createTagPathRenamer', () => {
  test('renames a root tag and its descendants without changing similar tags', () => {
    const rename = createTagPathRenamer('work', 'office');
    expect(rename('#work #work/project\n#work/project/draft #workshop #workshop/project')).toBe(
      '#office #office/project\n#office/project/draft #workshop #workshop/project',
    );
  });

  test('matches a nested path and retains the rest of each descendant path', () => {
    const rename = createTagPathRenamer('work/project', 'work/plan');
    expect(rename('#work #work/project #work/project/draft #work/projects #personal/project')).toBe(
      '#work #work/plan #work/plan/draft #work/projects #personal/project',
    );
  });

  test('treats regex metacharacters and replacement placeholders literally', () => {
    const rename = createTagPathRenamer('a+b', 'cost$&');
    expect(rename('#a+b #a+b/child #aaab')).toBe('#cost$& #cost$&/child #aaab');
  });
});

describe('createTagPathRemover', () => {
  test('removes a root tag and its descendants without touching similar tags', () => {
    const remove = createTagPathRemover('work');
    expect(remove('#work #homework #work/project #workshop #work/project/draft')).toBe(' #homework  #workshop ');
  });

  test('keeps the parent path when a nested tag is removed', () => {
    const remove = createTagPathRemover('home/shopping');
    expect(remove('#home/shopping milk #home/garden #home/shopping/list #shopping')).toBe(
      '#home milk #home/garden #home #shopping',
    );
  });

  test('leaves fenced code and non-tags alone', () => {
    const remove = createTagPathRemover('work');
    const sample = '```\n#work #work/example\n```';
    expect(remove('#work\n' + sample + '\n#work/a#b url#work')).toBe('\n' + sample + '\n#work/a#b url#work');
  });

  test('matches escaped tags and empty path segments as on save', () => {
    const remove = createTagPathRemover('work');
    expect(remove('\\#work #/work #wo\\rk #home/work')).toBe('   #home/work');
  });
});
