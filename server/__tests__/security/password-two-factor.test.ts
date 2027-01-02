import { beforeEach, expect, mock, test } from 'bun:test';

// Exercises the real UserStore, PromiseState and auth client together: an
// unauthenticated request must not discard the challenge between both factors.
const challenge = 'c'.repeat(64);
const saved = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
  removeItem: (key: string) => void saved.delete(key),
};
const location = { pathname: '/signin', origin: 'http://blinko.test', href: '' };
Object.assign(globalThis, {
  window: { localStorage, location, matchMedia: () => ({ matches: false }) },
  localStorage,
  document: { querySelector: () => null, body: { style: {} } },
});

// Minimal effect runner that honours dependency arrays across renders.
let slots: any[][] = [];
let cursor = 0;
const useEffect = (effect: () => any, deps: any[]) => {
  const previous = slots[cursor];
  slots[cursor++] = deps;
  if (!previous || deps.some((dep, i) => !Object.is(dep, previous[i]))) effect();
};
const navigate = mock((_path: string) => {});
let submitCode: ((code: string) => Promise<void>) | undefined;
const detail = mock(async (_input: any): Promise<any> => ({ id: 1 }));
class ToastPlugin { sid = 'toast'; error = mock(() => {}); success = mock(() => {}); dismiss = mock(() => {}); }
class DialogStore { sid = 'dialog'; close = mock(() => {}); }
class BaseStore { sid = 'base'; isOnline = true; routerList = []; }
class BlinkoStore { sid = 'blinko'; updateTicker = 0; config = { value: {}, call: async () => ({}) }; }

mock.module('react', () => ({ useEffect }));
mock.module('mobx-react-lite', () => ({ useLocalObservable: (init: any) => init() }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ i18n: {}, t: (key: string) => key }) }));
mock.module('next-themes', () => ({ useTheme: () => ({ setTheme() {}, theme: 'light' }) }));
mock.module('react-router-dom', () => ({ useNavigate: () => navigate, useLocation: () => location }));
mock.module('../../../app/src/lib/i18n', () => ({ default: { t: (key: string) => key } }));
mock.module('../../../app/src/lib/tauriHelper', () => ({ isInTauri: () => false, setTauriTheme: async () => {} }));
mock.module('../../../app/src/lib/fontManager', () => ({ FontManager: {} }));
mock.module('../../../app/src/store/module/Toast/Toast', () => ({ ToastPlugin }));
mock.module('../../../app/src/store/module/Dialog', () => ({ DialogStore }));
mock.module('../../../app/src/store/baseStore', () => ({ BaseStore }));
mock.module('../../../app/src/store/blinkoStore', () => ({ BlinkoStore }));
mock.module('../../../app/src/components/Common/TwoFactorModal', () => ({
  ShowTwoFactorModal: (confirm: any) => { submitCode = confirm; },
}));
mock.module('../../../app/src/lib/trpc', () => ({
  api: { users: { detail: { query: (input: any) => detail(input) } } },
}));

const { RootStore } = await import('../../../app/src/store');
const { UserStore } = await import('../../../app/src/store/user');
const { PromiseState } = await import('../../../app/src/store/standard/PromiseState');
const { signIn } = await import('../../../app/src/components/Auth/auth-client');
const { eventBus } = await import('../../../app/src/lib/event');

const verifyBodies: any[] = [];
globalThis.fetch = mock(async (url: any, init: any) => {
  if (String(url).endsWith('/api/auth/login')) {
    return Response.json({ requiresTwoFactor: true, challenge, userId: 1 });
  }
  const body = JSON.parse(init.body);
  verifyBodies.push(body);
  return body.challenge === challenge
    ? Response.json({ user: { id: 1, name: 'user' }, token: 'TEST_SESSION' })
    : Response.json({ error: 'Invalid or expired login challenge' }, { status: 401 });
}) as any;

const store = RootStore.Get(UserStore);
const render = () => { cursor = 0; store.use(); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  eventBus.removeAllListeners();
  slots = [];
  submitCode = undefined;
  verifyBodies.length = 0;
  detail.mockClear();
  detail.mockImplementation(async () => {
    if (!store.token) throw new Error('Unauthorized');
    return { id: 1 };
  });
  store.tokenData.save(null);
  navigate.mockClear();
  render();
  await settle();
});

const passwordLogin = async () => {
  const result = await signIn('credentials', { username: 'user', password: 'correct' });
  render();
  await settle();
  return result;
};

test('password login keeps the challenge until the code is submitted', async () => {
  expect((await passwordLogin())?.requiresTwoFactor).toBe(true);
  expect(store.tokenData.value?.challenge).toBe(challenge);
  await submitCode!('123456');
  expect(verifyBodies).toEqual([{ userId: 1, code: '123456', challenge }]);
  expect(store.token).toBe('TEST_SESSION');
});

test('protected user details are requested only once a session exists', async () => {
  detail.mockClear(); // Ignore the signed-out request made on mount.
  await passwordLogin();
  expect(detail).not.toHaveBeenCalled();
  await submitCode!('123456');
  render();
  await settle();
  expect(detail).toHaveBeenCalledWith({ id: 1 });
});

test('an unrelated unauthorized response does not discard a pending challenge', async () => {
  await passwordLogin();
  await new PromiseState({ function: async () => { throw new Error('Unauthorized'); } }).call();
  await submitCode!('123456');
  expect(verifyBodies[0].challenge).toBe(challenge);
  expect(store.token).toBe('TEST_SESSION');
});

test('sign-out still clears authenticated sessions and expired challenges', async () => {
  store.tokenData.save({ token: 'OLD_SESSION', user: { id: '1' } });
  eventBus.emit('user:signout');
  expect(store.tokenData.value).toBeNull();
  await passwordLogin();
  store.tokenData.save({ ...store.tokenData.value, challengeExpiresAt: Date.now() - 1 });
  eventBus.emit('user:signout');
  expect(store.tokenData.value).toBeNull();
});

test('logging out still announces sign-out so local drafts are cleaned up', async () => {
  store.tokenData.save({ token: 'OLD_SESSION', user: { id: '1' } });
  render();
  await settle();
  const signedOut = mock(() => {});
  eventBus.on('user:signout', signedOut);
  eventBus.emit('user:token', null);
  render();
  await settle();
  expect(signedOut).toHaveBeenCalled();
});

test('a visitor without a session is still sent to the sign-in page', async () => {
  expect(navigate).toHaveBeenCalledWith('/signin');
});

test('an OAuth token without a user id does not request details for user 0', async () => {
  detail.mockClear();
  eventBus.emit('user:token', { token: 'OAUTH_SESSION', user: { id: '' } });
  render();
  await settle();
  expect(detail).not.toHaveBeenCalled();
});
