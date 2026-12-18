import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CallRequestChat } from '@/components/call-request-chat';
import { postCallRequestMessageAction } from '@/app/actions/call-requests';

jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { $id: 'me' } }) }));
jest.mock('@/app/actions/call-requests', () => ({ postCallRequestMessageAction: jest.fn() }));
jest.mock('@/lib/utils/notification-sound', () => ({ primeNotificationPermission: jest.fn() }));

const message = { id: 'a', team: 'sales' as const, senderId: 'me', senderName: 'Alex', body: 'All done.', createdAt: '2026-12-18T17:18:00Z' };
it('renders both senders and status changes, without a composer for read-only chat', () => {
  render(<CallRequestChat requestId="call" canPost={false} messages={[
    message, { ...message, id: 'b', senderId: 'other', team: 'resume', body: 'Thank you' },
    { ...message, id: 'c', team: 'system', body: 'Call done' },
  ]} />);
  expect(screen.getByRole('log')).toHaveTextContent('Call done');
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByText('All done.').closest('article')).toHaveClass('call-chat-mine');
  expect(screen.getByText('Thank you').closest('article')).not.toHaveClass('call-chat-mine');
  expect(screen.queryByRole('textbox')).toBeNull();
});
it('keeps the draft on failure, allows a retry and preserves multiline messages', async () => {
  const posted = jest.fn();
  (postCallRequestMessageAction as jest.Mock).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(message);
  render(<CallRequestChat requestId="call" messages={[]} onPosted={posted} />);
  const field = screen.getByRole('textbox');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.change(field, { target: { value: 'First\nSecond' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(postCallRequestMessageAction).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
  expect(field).toHaveValue('First\nSecond');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(posted).toHaveBeenCalledWith(message));
  expect(postCallRequestMessageAction).toHaveBeenLastCalledWith({ requestId: 'call', body: 'First\nSecond' });
  expect(field).toHaveValue('');
});
