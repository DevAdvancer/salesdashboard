import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import ResumeDataBooksPage from '@/app/resume-data-books/page';
import { getResumeDataBooksAction } from '@/app/actions/resume-data-books';
import { makeQueryClient } from '@/lib/queries/client';

jest.mock('@/components/protected-route', () => ({ ProtectedRoute: ({ children }: any) => children }));
jest.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { $id: 'admin' } }) }));
jest.mock('@/app/actions/resume-data-books', () => ({ getResumeDataBooksAction: jest.fn() }));

const row = (id: string, candidate: string, extra = {}) => ({ id, candidate, status: 'Sent', visa: '', resumeCall: '', writer: '',
  assignedAt: '', deliveredAt: null, confirmedAt: null, technology: '', clients: [], ...extra });

it('filters each column only on Search and loads again only on Refresh', async () => {
  (getResumeDataBooksAction as jest.Mock).mockResolvedValue([
    // 03:00 UTC is still 21 December in New York, which is the date the table shows.
    row('1', 'Jordan Vale', { writer: 'Robin Hart', assignedAt: '2026-12-22T03:00:00Z', technology: 'Java' }),
    row('2', 'Robin Hart', { status: 'Marketing', assignedAt: '2026-12-22T15:00:00Z', technology: 'Java', clients: ['Northwind', 'Contoso'] }),
  ]);
  const client = makeQueryClient();
  const { container, unmount } = render(<QueryClientProvider client={client}><ResumeDataBooksPage /></QueryClientProvider>);
  await screen.findByRole('link', { name: 'Jordan Vale' });
  const names = () => screen.queryAllByRole('link').map(link => link.textContent);
  const search = () => fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  const clear = () => fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

  expect(container.querySelector('table')!.querySelector('input, select, button')).toBeNull();
  // A name typed under Candidate must not match the same name in another column.
  fireEvent.change(screen.getByLabelText('Candidate Name'), { target: { value: 'robin' } });
  expect(names()).toEqual(['Jordan Vale', 'Robin Hart']);
  search();
  expect(names()).toEqual(['Robin Hart']);
  clear();
  expect(names()).toEqual(['Jordan Vale', 'Robin Hart']);

  fireEvent.change(container.querySelectorAll('select')[0], { target: { value: 'Marketing' } });
  fireEvent.change(screen.getByLabelText('Clients Added'), { target: { value: 'contoso' } });
  search();
  expect(names()).toEqual(['Robin Hart']);
  fireEvent.change(screen.getByLabelText('Technology'), { target: { value: 'python' } });
  search();
  expect(names()).toEqual([]);
  clear();

  fireEvent.change(container.querySelectorAll('input[type="date"]')[0], { target: { value: '2026-12-21' } });
  search();
  expect(names()).toEqual(['Jordan Vale']);

  expect(getResumeDataBooksAction).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(getResumeDataBooksAction).toHaveBeenCalledTimes(2));
  await screen.findByRole('button', { name: 'Refresh' });
  unmount();
  client.clear();
});
