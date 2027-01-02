import { _ } from './lodash';

// Invalidate on edit, before the debounce delay. The same text can be searched twice.
export function createGlobalSearch<T>(
  state: { isSearching: boolean; searchResults: T },
  emptyResults: () => T,
  load: (query: string) => Promise<T>,
  onResults: () => void,
) {
  let revision = 0;
  const run = _.debounce(async (query: string, request: number) => {
    try {
      const results = await load(query);
      if (request !== revision) return;
      state.searchResults = results;
      onResults();
    } catch (error) {
      if (request === revision) console.error('Search error:', error);
    } finally {
      if (request === revision) state.isSearching = false;
    }
  }, 300);

  return {
    update(query: string) {
      revision++;
      state.searchResults = emptyResults();
      state.isSearching = !!query;
      if (query) run(query, revision);
      else run.cancel();
    },
    flush: run.flush,
  };
}
