import { describe, expect, test } from 'bun:test';
import { createTagPathRenamer } from '../../../lib/tagRename';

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
