import { describe, expect, it } from 'bun:test';
import { createGlobalSearch } from '../src/lib/globalSearch';

function setup() {
  const state = { isSearching: false, searchResults: '' };
  const requests: { query: string; resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const published: string[] = [];
  const search = createGlobalSearch(
    state,
    () => '',
    query => new Promise<string>((resolve, reject) => requests.push({ query, resolve, reject })),
    () => published.push(state.searchResults),
  );
  const start = (query: string) => {
    search.update(query);
    return search.flush();
  };
  return { state, requests, published, search, start };
}

describe('global search', () => {
  it('starts the replacement search and ignores the late response', async () => {
    const { start, requests, published, state } = setup();
    const first = start('Apple');
    const second = start('Banana');
    expect(requests.map(r => r.query)).toEqual(['Apple', 'Banana']);

    requests[1].resolve('Banana');
    await second;
    requests[0].resolve('Apple');
    await first;
    expect(published).toEqual(['Banana']);
    expect(state).toEqual({ isSearching: false, searchResults: 'Banana' });
  });

  it('invalidates the previous request before debounce, even if the text repeats', async () => {
    const { start, requests, published, state, search } = setup();
    const first = start('Apple');
    const second = start('Banana');
    search.update('Apple');
    requests[0].resolve('old Apple');
    requests[1].reject(new Error('late failure'));
    await Promise.all([first, second]);
    expect(state).toEqual({ isSearching: true, searchResults: '' });

    const latest = search.flush();
    requests[2].resolve('new Apple');
    await latest;
    expect(published).toEqual(['new Apple']);
    expect(state.isSearching).toBe(false);
  });

  it('cancels pending work and discards in-flight results on clear', async () => {
    const { start, requests, published, state, search } = setup();
    const first = start('Apple');
    search.update('Banana');
    search.update('');
    search.flush();
    expect(requests).toHaveLength(1);
    expect(state.isSearching).toBe(false);

    requests[0].resolve('Apple');
    await first;
    expect(published).toEqual([]);
    expect(state.searchResults).toBe('');
  });
});
