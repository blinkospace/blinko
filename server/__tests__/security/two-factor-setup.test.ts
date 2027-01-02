import { beforeEach, expect, mock, test } from 'bun:test';

// 2FA must only be switched on after the code was verified and the secret saved.
const calls: string[] = [];
let failing = '';
const step = async (name: string) => {
  calls.push(name);
  await Promise.resolve();
  if (name === failing) throw new Error(`${name} failed`);
  return true;
};
const success = mock(() => {});
const close = mock(() => {});
const refresh = mock(() => {});
class ToastPlugin {}
class DialogStore {}
class BlinkoStore {}
const InputOtp = () => null;
const jsx = (type: any, props: any) => ({ type, props });

let state: any[] = [];
mock.module('react', () => ({
  useState: (initial: any) => { const i = state.push(initial) - 1; return [initial, (value: any) => { state[i] = value; }]; },
}));
mock.module('react/jsx-runtime', () => ({ jsx, jsxs: jsx }));
mock.module('react/jsx-dev-runtime', () => ({ jsxDEV: jsx, Fragment: 'fragment' }));
mock.module('@heroui/react', () => ({ Button: () => null, InputOtp }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
mock.module('qrcode.react', () => ({ QRCodeSVG: () => null }));
mock.module('../../../app/src/components/Common/Iconify/icons', () => ({ Icon: () => null }));
mock.module('../../../app/src/store/module/Toast/Toast', () => ({ ToastPlugin }));
mock.module('../../../app/src/store/module/Dialog', () => ({ DialogStore }));
mock.module('../../../app/src/store/blinkoStore', () => ({ BlinkoStore }));
mock.module('../../../app/src/store', () => ({
  RootStore: {
    Local: (init: any) => init(),
    Get: (type: any) => type === ToastPlugin ? { success } : type === DialogStore ? { close } : { config: { call: refresh } },
  },
}));
// Mirrors PromiseCall: failures are reported to the user and resolve to undefined.
mock.module('../../../app/src/store/standard/PromiseState', () => ({
  PromiseCall: async (promise: Promise<any>) => { try { return await promise; } catch { return undefined; } },
}));
mock.module('../../../app/src/lib/trpc', () => ({
  api: {
    users: { verify2FAToken: { mutate: () => step('verify') } },
    config: { update: { mutate: ({ key }: any) => step(key) } },
  },
}));
const { Gen2FATokenModal } = await import('../../../app/src/components/Common/TwoFactorModal/gen2FATokenModal');

const submit = async () => {
  const tree: any = Gen2FATokenModal({ qrCodeUrl: 'otpauth://test', totpSecret: 'TEST_SECRET' });
  tree.props.children.find((child: any) => child.type === InputOtp).props.onComplete('123456');
  await new Promise((resolve) => setTimeout(resolve, 5));
};
beforeEach(() => {
  calls.length = 0;
  state = [];
  failing = '';
  success.mockClear();
  close.mockClear();
  refresh.mockClear();
});

test('a verified code saves the secret before enabling 2FA', async () => {
  await submit();
  expect(calls).toEqual(['verify', 'twoFactorSecret', 'twoFactorEnabled']);
  expect(state).toEqual(['', false]);
  expect(success).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
test.each([
  ['verify', ['verify']],
  ['twoFactorSecret', ['verify', 'twoFactorSecret']],
  ['twoFactorEnabled', ['verify', 'twoFactorSecret', 'twoFactorEnabled']],
])('a failed %s step stops setup without reporting success', async (step, expected) => {
  failing = step as string;
  await submit();
  expect(calls).toEqual(expected as string[]);
  expect(state).toEqual(['', true]); // Input cleared and error shown in the dialog.
  expect(success).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test('a lost enable response still refreshes the displayed 2FA state', async () => {
  failing = 'twoFactorEnabled';
  await submit();
  expect(refresh).toHaveBeenCalledTimes(1);
});
