import { fireEvent, render, screen, within } from '@testing-library/react';
import { DataTable } from '@/components/tables/data-table';

type Person = { name: string; age: number };
const people: Person[] = Array.from({ length: 30 }, (_, i) => ({ name: `Person ${String(i + 1).padStart(2, '0')}`, age: 60 - i }));
const columns = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'age', header: 'Age' },
];

const bodyRows = () => within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');

it('paginates client-side at the default page size of 25', () => {
  render(<DataTable columns={columns} data={people} />);
  expect(bodyRows()).toHaveLength(25);
  expect(screen.getByText('Showing 1–25 of 30')).toBeInTheDocument();
  expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button').at(-2)!); // next page
  expect(bodyRows()).toHaveLength(5);
  expect(screen.getByText('Showing 26–30 of 30')).toBeInTheDocument();
});

it('sorts by a column header with the built-in sort functions', () => {
  render(<DataTable columns={columns} data={people} pageSize={10} />);
  expect(within(bodyRows()[0]).getByText('Person 01')).toBeInTheDocument();
  // Numeric columns sort highest-first on the first click (as in v8).
  fireEvent.click(screen.getByRole('button', { name: /Age/ }));
  expect(screen.getByText('▼')).toBeInTheDocument();
  expect(within(bodyRows()[0]).getByText('Person 01')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Age/ }));
  expect(screen.getByText('▲')).toBeInTheDocument();
  // Ascending by age: Person 30 (age 31) comes first.
  expect(within(bodyRows()[0]).getByText('Person 30')).toBeInTheDocument();
});

it('hides columns from controlled visibility and shows the empty state', () => {
  const { rerender } = render(<DataTable columns={columns} data={people} columnVisibility={{ age: false }} />);
  expect(screen.queryByRole('button', { name: /Age/ })).not.toBeInTheDocument();
  rerender(<DataTable columns={columns} data={[]} />);
  expect(screen.getByText('No records found.')).toBeInTheDocument();
  expect(screen.getByText('No rows')).toBeInTheDocument();
});

it('shows only the given page in manual (server) pagination mode', () => {
  render(<DataTable columns={columns} data={people.slice(0, 10)} manualPagination pageCount={3} />);
  expect(bodyRows()).toHaveLength(10);
  expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
});
