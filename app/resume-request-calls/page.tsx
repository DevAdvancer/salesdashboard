'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createResumeAdminCallAction } from '@/app/actions/call-requests';
import { ProtectedRoute } from '@/components/protected-route';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

function RequestForm() {
  const router = useRouter();
  const [candidateName, setCandidateName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader><CardTitle>Request a Resume Call</CardTitle></CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={async event => {
          event.preventDefault();
          setSaving(true);
          setError('');
          try {
            await createResumeAdminCallAction({ candidateName, contactPhone });
            router.push('/call-requests');
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not request the call.');
            setSaving(false);
          }
        }}>
          <div className="space-y-1">
            <Label htmlFor="resume-call-candidate">Candidate name</Label>
            <Input id="resume-call-candidate" required maxLength={255} value={candidateName} onChange={e => setCandidateName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="resume-call-phone">Contact phone</Label>
            <Input id="resume-call-phone" type="tel" required maxLength={48} value={contactPhone} onChange={e => setContactPhone(e.target.value)} />
          </div>
          <p className="text-sm text-muted-foreground">A Team Lead or Senior TL will assign this call.</p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={saving || !candidateName.trim()}>{saving ? 'Requesting…' : 'Request call'}</Button>
        </form>
      </CardContent>
    </Card>
  );
}

export default function ResumeRequestCallsPage() {
  return <ProtectedRoute componentKey="resume-request-calls"><RequestForm /></ProtectedRoute>;
}
