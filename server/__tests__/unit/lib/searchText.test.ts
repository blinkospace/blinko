import { describe, expect, test } from 'bun:test';
import { escapeSearchText } from '../../../lib/searchText';

describe('escapeSearchText', () => {
  test('escapes percent so it is not a wildcard', () => {
    expect(escapeSearchText('50%')).toBe('50\\%');
    expect(escapeSearchText('%')).toBe('\\%');
  });

  test('escapes underscore so it does not match any character', () => {
    expect(escapeSearchText('report_v2')).toBe('report\\_v2');
    expect(escapeSearchText('snake_case_name')).toBe('snake\\_case\\_name');
  });

  test('escapes backslash itself', () => {
    expect(escapeSearchText('C:\\notes')).toBe('C:\\\\notes');
    expect(escapeSearchText('\\%')).toBe('\\\\\\%');
  });

  test('leaves ordinary search text unchanged', () => {
    expect(escapeSearchText('winter coats')).toBe('winter coats');
    expect(escapeSearchText('')).toBe('');
  });
});
