// ─── Call-request document checklist ────────────────────────────────────────
// Static list of documents a Sales user must confirm are collected before
// raising a call request to the Resume team. Editable here — the Request Calls
// page renders one checkbox per entry, and submission is blocked until every
// item is confirmed. The confirmed snapshot is stored on the call_request
// document (documentsChecklist JSON) so the Resume team can see what was
// attested at submit time.
//
// To add / remove a required document, edit this array. `key` is a stable
// identifier persisted in the snapshot; `label` is the human-facing text.

export interface RequiredDocument {
  key: string;
  label: string;
  allowNotApplicable?: boolean;
}

export const REQUIRED_DOCUMENTS: readonly RequiredDocument[] = [
  { key: 'cpt_offer_letter', label: 'CPT offer letter' },
  { key: 'opt_i20_sevis', label: 'Updated OPT I-20 / SEVIS screenshot' },
  { key: 'opt_offer_letter', label: 'OPT offer letter' },
  { key: 'stem_opt_i20_sevis', label: 'Updated STEM OPT I-20 / SEVIS screenshot' },
  { key: 'stem_opt_offer_letter', label: 'STEM OPT offer letter' },
  { key: 'ead', label: 'EAD (OPT, STEM OPT, asylum, or green card)' },
  { key: 'passport', label: 'Passport' },
  { key: 'i983', label: 'I-983' },
  { key: 'i129', label: 'I-129' },
  { key: 'i797', label: 'I-797' },
  { key: 'bachelor_transcript_degree', label: 'Bachelor’s transcript / degree' },
  { key: 'master_transcript_degree', label: 'Master’s transcript / degree' },
  { key: 'certifications', label: 'Certifications (copies)' },
  { key: 'previous_experience_letters', label: 'Previous employment offer and relieving letters for India and the USA (if applicable)', allowNotApplicable: true },
];
