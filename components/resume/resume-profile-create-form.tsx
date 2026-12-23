'use client';

import { stageSlaLabel } from '@/lib/constants/resume-sla';
import { Input } from '@/components/ui/input';

import { CrmSelect } from '@/components/ui/crm-select';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  UserPlus,
  PhoneCall,
  User as UserIcon,
  ShieldCheck,
  Briefcase,
  Clock,
  Save,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/lib/contexts/auth-context';
import { useToast } from '@/components/ui/use-toast';
import {
  RESUME_PROFILE_STAGES,
  type CallRequest,
} from '@/lib/types';
import {
  createResumeProfileAction,
  getResumeProfileOptionsAction,
  type CreateResumeProfileInput,
} from '@/app/actions/resume-profiles';
import { EmployerExperienceFields } from '@/components/resume/employer-experience-fields';
import { EducationFields } from '@/components/resume/education-fields';
import { TimelineFields } from '@/components/resume/timeline-fields';
import {
  type EmployerEntry,
  serializeExperience,
} from '@/lib/utils/resume-experience';
import {
  type EducationEntry,
  type TimelineEntry,
  serializeEducation,
  serializeTimeline,
} from '@/lib/utils/resume-fields';

interface ResumeProfileCreateFormProps {
  initialCallRequests: (CallRequest & { $id: string })[];
  initialAssignableUsers: { $id: string; name: string; email: string }[];
}

const INPUT_CLASS =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary';
const LABEL_CLASS = 'block text-xs font-medium text-muted-foreground mb-1';
const SECTION_HEADER_CLASS =
  'flex items-center gap-2 border-b pb-2 text-sm font-semibold text-foreground';

export function ResumeProfileCreateForm({
  initialCallRequests,
  initialAssignableUsers,
}: ResumeProfileCreateFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, serverSessionReady } = useAuth();
  const { toast } = useToast();

  const [callRequests, setCallRequests] = useState(initialCallRequests);
  const [assignableUsers, setAssignableUsers] = useState(initialAssignableUsers);

  const [mode, setMode] = useState<'from_call' | 'manual'>(searchParams.get('callRequestId') || user?.role !== 'agent' ? 'from_call' : 'manual');
  const [selectedCallId, setSelectedCallId] = useState(searchParams.get('callRequestId') || '');
  const [candidateName, setCandidateName] = useState(() => {
    const initialCallId = searchParams.get('callRequestId');
    if (initialCallId) {
      const found = initialCallRequests.find((c) => c.$id === initialCallId);
      return found ? found.clientName : '';
    }
    return '';
  });
  const [technology, setTechnology] = useState('');
  const [usaArrival, setUsaArrival] = useState('');
  const [educationHistory, setEducationHistory] = useState<EducationEntry[]>([]);

  const [cpt, setCpt] = useState('NO');
  const [cptEmployers, setCptEmployers] = useState<EmployerEntry[]>([]);
  const [opt, setOpt] = useState('NO');
  const [optEmployers, setOptEmployers] = useState<EmployerEntry[]>([]);
  const [stemOpt, setStemOpt] = useState('NO');
  const [stemOptEmployers, setStemOptEmployers] = useState<EmployerEntry[]>([]);

  const [experience, setExperience] = useState<EmployerEntry[]>([]);
  const [missingDocs, setMissingDocs] = useState('');
  const [timelineEntries, setTimelineEntries] = useState<TimelineEntry[]>([]);
  const [remarks, setRemarks] = useState('');
  const stage = RESUME_PROFILE_STAGES[0];
  
  const [assignedToId, setAssignedToId] = useState(() => {
    const initialCallId = searchParams.get('callRequestId');
    let fallback = user?.$id || '';
    if (initialCallId) {
      const found = initialCallRequests.find((c) => c.$id === initialCallId);
      if (found && found.assignedToId) {
        fallback = found.assignedToId;
      }
    }
    return fallback;
  });

  const [visaStatus, setVisaStatus] = useState('F1');
  const [gcEadYear, setGcEadYear] = useState('');
  const [gcEadStartDate, setGcEadStartDate] = useState('');
  const [gcEadEndDate, setGcEadEndDate] = useState('');
  const [greenCardYear, setGreenCardYear] = useState('');
  const [greenCardStartDate, setGreenCardStartDate] = useState('');
  const [greenCardEndDate, setGreenCardEndDate] = useState('');
  const [usCitizenYear, setUsCitizenYear] = useState('');
  const [h1bEmployers, setH1bEmployers] = useState<EmployerEntry[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user && !assignedToId) {
      setAssignedToId(user.$id);
    }
  }, [user, assignedToId]);

  // The page's server-side options fetch can come back empty if it runs before
  // the crm_appwrite_jwt cookie is written (right after login). Re-fetch once
  // the session is ready. See the serverSessionReady JWT-race pattern.
  useEffect(() => {
    if (!user || !serverSessionReady || initialAssignableUsers.length || initialCallRequests.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await getResumeProfileOptionsAction();
        if (cancelled) return;
        setCallRequests(next.callRequests);
        setAssignableUsers(next.assignableUsers);
      } catch {
        // Keep whatever the server component provided.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, serverSessionReady, initialAssignableUsers.length, initialCallRequests.length]);

  const handleSelectCall = (id: string) => {
    setSelectedCallId(id);
    const found = callRequests.find((c) => c.$id === id);
    if (found) {
      setCandidateName(found.clientName);
      if (found.assignedToId && !assignedToId) {
        setAssignedToId(found.assignedToId);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!candidateName.trim()) {
      setError('Candidate Name is required.');
      return;
    }

    if (mode === 'from_call' && !selectedCallId) {
      setError('Select a completed call request.');
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const selectedCall = callRequests.find((c) => c.$id === selectedCallId);
      const selectedUser = assignableUsers.find((u) => u.$id === assignedToId);

      const input: CreateResumeProfileInput = {
        candidateName: candidateName.trim(),
        stage,
        callRequestId: mode === 'from_call' && selectedCallId ? selectedCallId : null,
        leadId: mode === 'from_call' && selectedCall ? selectedCall.leadId : null,
        assignedToId: assignedToId || null,
        assignedToName: selectedUser?.name || null,
        data: {
          technology: technology.trim() || null,
          usaArrival: usaArrival.trim() || null,
          cpt,
          opt,
          stemOpt,
          experience: serializeExperience(experience),
          educationHistory: serializeEducation(educationHistory),
          cptEmployers: cpt === 'YES' ? serializeExperience(cptEmployers) : null,
          optEmployers: opt === 'YES' ? serializeExperience(optEmployers) : null,
          stemOptEmployers: stemOpt === 'YES' ? serializeExperience(stemOptEmployers) : null,
          timelineEntries: serializeTimeline(timelineEntries),
          visaStatus,
          gcEadYear: visaStatus === 'GC EAD' ? gcEadYear.trim() : null,
          gcEadStartDate: visaStatus === 'GC EAD' ? gcEadStartDate.trim() : null,
          gcEadEndDate: visaStatus === 'GC EAD' ? gcEadEndDate.trim() : null,
          greenCardYear: visaStatus === 'Green Card' ? greenCardYear.trim() : null,
          greenCardStartDate: visaStatus === 'Green Card' ? greenCardStartDate.trim() : null,
          greenCardEndDate: visaStatus === 'Green Card' ? greenCardEndDate.trim() : null,
          usCitizenYear: visaStatus === 'US Citizen' ? usCitizenYear.trim() : null,
          h1bEmployers: visaStatus === 'H1B' ? serializeExperience(h1bEmployers) : null,
          missingDocs: missingDocs.trim() || null,
          remarks: remarks.trim() || null,
        }
      };

      const created = await createResumeProfileAction(input);
      toast({
        title: "Success",
        description: "Resume profile created successfully.",
      });
      router.push(`/resume/${created.$id}`);
    } catch (err: any) {
      setError(err?.message || 'Failed to create resume profile');
      toast({
        variant: "destructive",
        title: "Error",
        description: err?.message || 'Failed to create resume profile',
      });
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b pb-4">
        <div className="flex items-center gap-3">
          <Link href="/resume">
            <Button variant="ghost" size="sm" className="gap-1 px-2 text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
          </Link>
          <div>
            <h1 className="text-xl font-bold tracking-tight flex items-center gap-2 text-foreground">
              <UserPlus className="h-5 w-5 text-primary" />
              New Resume Profile
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Capture candidate details, work authorization, and prior experience.
            </p>
          </div>
        </div>
      </div>

      {/* Source mode toggle */}
      <div className="flex gap-2 max-w-md">
        <Button
          type="button"
          variant={mode === 'from_call' ? 'default' : 'outline'}
          onClick={() => setMode('from_call')}
          className="flex-1 gap-2 text-xs"
        >
          <PhoneCall className="h-4 w-4" />
          From Call Request
        </Button>
        <Button
          type="button"
          variant={mode === 'manual' ? 'default' : 'outline'}
          onClick={() => {
            setMode('manual');
            setSelectedCallId('');
          }}
          className="flex-1 gap-2 text-xs"
        >
          <UserPlus className="h-4 w-4" />
          Manual Entry
        </Button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-md bg-destructive/15 p-3 text-sm text-destructive border border-destructive/20">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: main details */}
        <div className="lg:col-span-2 space-y-6">
          {/* Basic info */}
          <Card className="p-5 border border-border shadow-sm space-y-4">
            <div className={SECTION_HEADER_CLASS}>
              <UserIcon className="h-4 w-4 text-primary" />
              Basic Information & Education
            </div>

            {mode === 'from_call' && (
              <div>
                <label className={LABEL_CLASS}>Select Completed Call Request</label>
                <CrmSelect
                  value={selectedCallId}
                  onChange={(e) => handleSelectCall(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="">-- Choose Call Request --</option>
                  {callRequests.map((req) => (
                    <option key={req.$id} value={req.$id}>
                      {req.clientName} (Requested by: {req.requestedByName})
                    </option>
                  ))}
                </CrmSelect>
                {callRequests.length === 0 && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    No Call Requests with status &quot;Call done&quot; found. Switch to Manual Entry.
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={LABEL_CLASS}>Candidate Name *</label>
                <input
                  type="text"
                  required
                  value={candidateName}
                  onChange={(e) => setCandidateName(e.target.value)}
                  placeholder="e.g. John Doe"
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label className={LABEL_CLASS}>Technology</label>
                <input
                  type="text"
                  value={technology}
                  onChange={(e) => setTechnology(e.target.value)}
                  placeholder="e.g. Java Full Stack"
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label className={LABEL_CLASS}>USA Arrival</label>
                <input
                  type="text"
                  value={usaArrival}
                  onChange={(e) => setUsaArrival(e.target.value)}
                  placeholder="e.g. Aug 2021"
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label className={LABEL_CLASS}>Visa Status</label>
                <CrmSelect
                  value={visaStatus}
                  onChange={(e) => setVisaStatus(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="F1">F1</option>
                  <option value="Day 1 CPT">Day 1 CPT</option>
                  <option value="H1B">H1B</option>
                  <option value="H4 EAD">H4 EAD</option>
                  <option value="L2S">L2S</option>
                  <option value="GC EAD">GC EAD</option>
                  <option value="Green Card">Green Card</option>
                  <option value="US Citizen">US Citizen</option>
                  <option value="Asylum">Asylum</option>
                </CrmSelect>
              </div>
            </div>

            {visaStatus === 'GC EAD' && (
              <div className="pt-2 border-t mt-2">
                <div className="text-sm font-semibold text-foreground mb-3">GC EAD Information</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className={LABEL_CLASS}>Year GC EAD Was Obtained</label>
                    <input
                      type="text"
                      value={gcEadYear}
                      onChange={(e) => setGcEadYear(e.target.value)}
                      className={INPUT_CLASS}
                      placeholder="e.g. 2023"
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>GC EAD Start Date</label>
                    <Input
                      type="date"
                      value={gcEadStartDate}
                      onChange={(e) => setGcEadStartDate(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>GC EAD End Date</label>
                    <Input
                      type="date"
                      value={gcEadEndDate}
                      onChange={(e) => setGcEadEndDate(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
              </div>
            )}

            {visaStatus === 'Green Card' && (
              <div className="pt-2 border-t mt-2">
                <div className="text-sm font-semibold text-foreground mb-3">Green Card Information</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className={LABEL_CLASS}>Year Green Card Was Obtained</label>
                    <input
                      type="text"
                      value={greenCardYear}
                      onChange={(e) => setGreenCardYear(e.target.value)}
                      className={INPUT_CLASS}
                      placeholder="e.g. 2023"
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>Green Card Start Date</label>
                    <Input
                      type="date"
                      value={greenCardStartDate}
                      onChange={(e) => setGreenCardStartDate(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>Green Card End Date</label>
                    <Input
                      type="date"
                      value={greenCardEndDate}
                      onChange={(e) => setGreenCardEndDate(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
              </div>
            )}

            {visaStatus === 'US Citizen' && (
              <div className="pt-2 border-t mt-2">
                <div className="text-sm font-semibold text-foreground mb-3">US Citizenship Information</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className={LABEL_CLASS}>Year Became a US Citizen (USC)</label>
                    <input
                      type="text"
                      value={usCitizenYear}
                      onChange={(e) => setUsCitizenYear(e.target.value)}
                      className={INPUT_CLASS}
                      placeholder="e.g. 2020"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="pt-2 border-t mt-2">
              <EducationFields
                entries={educationHistory}
                onChange={setEducationHistory}
              />
            </div>
          </Card>

          {/* Work authorization */}
          {['F1', 'Day 1 CPT', 'H1B', 'H4 EAD', 'L2S'].includes(visaStatus) && (
            <Card className="p-5 border border-border shadow-sm space-y-4">
              <div className={SECTION_HEADER_CLASS}>
                <ShieldCheck className="h-4 w-4 text-primary" />
                Work Authorization Verification
              </div>

              {/* CPT */}
              <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">CPT (Curricular Practical Training)</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Status:</span>
                    <CrmSelect
                      value={cpt}
                      onChange={(e) => setCpt(e.target.value)}
                      className="rounded-md border border-input bg-background pl-2.5 pr-8 py-1 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      <option value="NO">NO</option>
                      <option value="YES">YES</option>
                    </CrmSelect>
                  </div>
                </div>
                {cpt === 'YES' && (
                  <div className="pt-2">
                    <EmployerExperienceFields
                      entries={cptEmployers}
                      onChange={setCptEmployers}
                    />
                  </div>
                )}
              </div>

              {/* OPT */}
              <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">OPT (Optional Practical Training)</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Status:</span>
                    <CrmSelect
                      value={opt}
                      onChange={(e) => setOpt(e.target.value)}
                      className="rounded-md border border-input bg-background pl-2.5 pr-8 py-1 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      <option value="NO">NO</option>
                      <option value="YES">YES</option>
                    </CrmSelect>
                  </div>
                </div>
                {opt === 'YES' && (
                  <div className="pt-2">
                    <EmployerExperienceFields
                      entries={optEmployers}
                      onChange={setOptEmployers}
                    />
                  </div>
                )}
              </div>

              {/* STEM OPT */}
              <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">STEM OPT Extension</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Status:</span>
                    <CrmSelect
                      value={stemOpt}
                      onChange={(e) => setStemOpt(e.target.value)}
                      className="rounded-md border border-input bg-background pl-2.5 pr-8 py-1 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      <option value="NO">NO</option>
                      <option value="YES">YES</option>
                    </CrmSelect>
                  </div>
                </div>
                {stemOpt === 'YES' && (
                  <div className="pt-2">
                    <EmployerExperienceFields
                      entries={stemOptEmployers}
                      onChange={setStemOptEmployers}
                    />
                  </div>
                )}
              </div>

              {/* H1B block */}
              {visaStatus === 'H1B' && (
                <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-foreground">I-797 / Employer Verification</span>
                  </div>
                  <div className="pt-2">
                    <EmployerExperienceFields
                      entries={h1bEmployers}
                      onChange={setH1bEmployers}
                    />
                  </div>
                </div>
              )}
            </Card>
          )}

          {/* Experience & docs */}
          <Card className="p-5 border border-border shadow-sm space-y-4">
            <div className={SECTION_HEADER_CLASS}>
              <Briefcase className="h-4 w-4 text-primary" />
              Prior Experience & Documentation
            </div>

            <EmployerExperienceFields
              entries={experience}
              onChange={setExperience}
            />

            <div className="pt-2">
              <label className="block text-xs font-semibold text-foreground mb-1">
                Missing Documents / Pending Verification Notes
              </label>
              <textarea
                rows={3}
                value={missingDocs}
                onChange={(e) => setMissingDocs(e.target.value)}
                placeholder="List any missing transcripts, I-20 pages, relieving letters, or passport copies..."
                className="w-full rounded-md border border-input bg-background p-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </Card>
        </div>

        {/* Right: assignment, stage, timeline, remarks */}
        <div className="space-y-6">
          <Card className="p-5 border border-border shadow-sm space-y-4">
            <div className={SECTION_HEADER_CLASS}>
              <UserPlus className="h-4 w-4 text-primary" />
              Assignment & Stage
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className={LABEL_CLASS}>Initial Stage</label>
                <span className="text-xs text-muted-foreground">SLA · {stageSlaLabel(stage)}</span>
              </div>
              <CrmSelect
                value={stage}
                disabled
                className={`${INPUT_CLASS} opacity-70 cursor-not-allowed`}
              >
                {RESUME_PROFILE_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </CrmSelect>
            </div>

            <div>
              <label className={LABEL_CLASS}>Assign To</label>
              <CrmSelect
                value={user?.role === 'agent' ? user.$id : assignedToId}
                disabled={user?.role === 'agent'}
                onChange={(e) => setAssignedToId(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">-- Unassigned --</option>
                {assignableUsers.map((u) => (
                  <option key={u.$id} value={u.$id}>
                    {u.name}
                  </option>
                ))}
              </CrmSelect>
            </div>
          </Card>

          <Card className="p-5 border border-border shadow-sm space-y-4">
            <div className={SECTION_HEADER_CLASS}>
              <Clock className="h-4 w-4 text-primary" />
              Timeline & Remarks
            </div>

            <div>
              <label className="block text-xs font-semibold text-foreground mb-1">
                Resume Timeline with Clients and Job Role
              </label>
              <TimelineFields
                entries={timelineEntries}
                onChange={setTimelineEntries}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-foreground mb-1">
                General Remarks / Internal Notes
              </label>
              <textarea
                rows={4}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Any additional remarks regarding resume marketing readiness..."
                className="w-full rounded-md border border-input bg-background p-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </Card>

          <div className="flex items-center gap-2">
            <Button
              type="submit"
              disabled={saving}
              className="flex-1 gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Creating...' : 'Create Profile'}
            </Button>
            <Link href="/resume">
              <Button type="button" variant="outline" disabled={saving}>
                Cancel
              </Button>
            </Link>
          </div>
        </div>
      </form>
    </div>
  );
}
