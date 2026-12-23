'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getResumeDataBooksAction } from '@/app/actions/resume-data-books';
import { ProtectedRoute } from '@/components/protected-route';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { CrmSelect } from '@/components/ui/crm-select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/lib/contexts/auth-context';

type Row = Awaited<ReturnType<typeof getResumeDataBooksAction>>[number];
type Column = { label: string; filter: 'text' | 'select' | 'date'; value: (row: Row) => string | string[] | null | undefined };

const columns: Column[] = [
  { label: 'Candidate Name', filter: 'text', value: row => row.candidate },
  { label: 'Status', filter: 'select', value: row => row.status },
  { label: 'VISA', filter: 'select', value: row => row.visa },
  { label: 'Resume Call', filter: 'select', value: row => row.resumeCall },
  { label: 'Resume Writer', filter: 'select', value: row => row.writer },
  { label: 'Assigned Date', filter: 'date', value: row => row.assignedAt },
  { label: 'Resume Delivered Date', filter: 'date', value: row => row.deliveredAt },
  { label: 'Confirmation Date', filter: 'date', value: row => row.confirmedAt },
  { label: 'Technology', filter: 'text', value: row => row.technology },
  { label: 'Clients Added', filter: 'text', value: row => row.clients },
];
const pageSize = 50;
const dateFormatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/New_York' });

function dateLabel(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? dateFormatter.format(new Date(value)) : '—';
}

// YYYY-MM-DD in the same time zone the table displays, to match the date picker.
const dayFormatter = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York' });

function matchesFilter(column: Column, row: Row, filter: string) {
  const value = column.value(row);
  if (column.filter === 'select') return value === filter;
  if (column.filter === 'date') {
    return typeof value === 'string' && Number.isFinite(Date.parse(value)) && dayFormatter.format(new Date(value)) === filter;
  }
  const text = [value ?? ''].flat().join(' ').toLowerCase();
  return filter.toLowerCase().split(/\s+/).every(word => text.includes(word));
}

function DataBooks() {
  const { user } = useAuth();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [appliedFilters, setAppliedFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ['resume-data-books', user?.$id], queryFn: () => getResumeDataBooksAction(), enabled: Boolean(user?.$id),
    // Each load reads every profile in scope, so only Refresh repeats it.
    refetchInterval: false,
  });
  const rows = data ?? [];
  const active = columns.filter(column => appliedFilters[column.label]?.trim());
  const matches = rows.filter(row => active.every(column => matchesFilter(column, row, appliedFilters[column.label].trim())));
  const hasFilters = active.length > 0 || Object.values(filters).some(Boolean);
  const setFilter = (label: string, value: string) => setFilters(current => ({ ...current, [label]: value }));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  return (
    <form className="space-y-5" onSubmit={event => { event.preventDefault(); setAppliedFilters(filters); setPage(0); }}>
      <h1 className="text-2xl font-bold">Data Books</h1>
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {columns.map((column, index) => {
              const props = { id: `data-books-filter-${index}`, value: filters[column.label] ?? '' };
              return <div key={column.label} className="min-w-0 space-y-1">
                <Label htmlFor={props.id}>{column.label}</Label>
                {column.filter === 'select' ? (
                  <CrmSelect {...props} onChange={e => setFilter(column.label, e.target.value)}>
                    <option value="">All</option>
                    {[...new Set(rows.map(row => String(column.value(row) ?? '')))].filter(Boolean)
                      .sort((a, b) => a.localeCompare(b)).map(option => <option key={option} value={option}>{option}</option>)}
                  </CrmSelect>
                ) : (
                  <Input {...props} type={column.filter} placeholder="Search…" onChange={e => setFilter(column.label, e.target.value)} />
                )}
              </div>;
            })}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasFilters && <Button type="button" variant="ghost" onClick={() => { setFilters({}); setAppliedFilters({}); setPage(0); }}>Clear filters</Button>}
            <Button type="button" variant="outline" disabled={isFetching} onClick={() => void refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
            <Button type="submit">Search</Button>
          </div>
        </CardContent>
      </Card>
      {isError ? (
        <div role="alert" className="flex items-center gap-3">Could not load Data Books. <Button type="button" onClick={() => void refetch()}>Retry</Button></div>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table aria-label="Resume Data Books" className="min-w-[1050px]">
              <TableHeader><TableRow className="cursor-default">
                {columns.map(column => <TableHead key={column.label} scope="col" className="py-2">{column.label}</TableHead>)}
              </TableRow></TableHeader>
              <TableBody>
                {matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(row => (
                  <TableRow key={row.id} className="cursor-default">
                    <TableCell><Link className="font-medium hover:underline" href={`/resume/${row.id}`}>{row.candidate}</Link></TableCell>
                    {[row.status, row.visa, row.resumeCall, row.writer, dateLabel(row.assignedAt), dateLabel(row.deliveredAt),
                      dateLabel(row.confirmedAt), row.technology].map((cell, index) => <TableCell key={columns[index + 1].label}>{cell || '—'}</TableCell>)}
                    <TableCell>{row.clients.length ? <ul>{row.clients.map(client => <li key={client}>{client}</li>)}</ul> : '—'}</TableCell>
                  </TableRow>
                ))}
                {!matches.length && <TableRow className="cursor-default">
                  <TableCell colSpan={columns.length} className="text-center">{isPending ? 'Loading…' : 'No candidates found.'}</TableCell>
                </TableRow>}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {matches.length > pageSize && <div className="flex items-center justify-end gap-3">
        <Button type="button" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
        <span>Page {currentPage + 1} of {Math.ceil(matches.length / pageSize)}</span>
        <Button type="button" variant="outline" disabled={(currentPage + 1) * pageSize >= matches.length} onClick={() => setPage(currentPage + 1)}>Next</Button>
      </div>}
    </form>
  );
}

export default function ResumeDataBooksPage() {
  return <ProtectedRoute componentKey="resume-data-books"><DataBooks /></ProtectedRoute>;
}
