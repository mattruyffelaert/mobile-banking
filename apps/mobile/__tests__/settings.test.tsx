import { fireEvent, render, screen } from '@testing-library/react-native';
import Settings from '@/app/(app)/settings';

jest.mock('@/lib/session', () => ({
  useSession: () => ({
    token: 'tok-123',
    user: { id: 'u1', email: 'ann@mobilebank.dev', displayName: 'Ann', createdAt: '2026-01-01' },
    updateSession: jest.fn(),
    signOut: jest.fn(),
  }),
}));

const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

it('SET-3: refuses to change the password when the confirmation does not match, without calling the API', async () => {
  await render(<Settings />);
  const [, , currentPw, newPw, confirmPw] = screen.getAllByDisplayValue('');
  await fireEvent.changeText(currentPw, 'Old1pass');
  await fireEvent.changeText(newPw, 'New1pass');
  await fireEvent.changeText(confirmPw, 'New1pasS');
  await fireEvent.press(screen.getByText('Change password'));

  expect(await screen.findByText('New passwords do not match')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});
