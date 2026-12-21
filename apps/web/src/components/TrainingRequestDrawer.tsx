import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  StoredRequestKind,
  TrainingRequestFormAnswer,
  TrainingRequestFormQuestion,
  TrainingRequestWrite,
} from '@pe/shared';
import { api, HttpError } from '../api';
import { useScrollLock } from '../hooks/useScrollLock';
import { useResizableDrawer } from '../hooks/useResizableDrawer';
import { AgencyPicker } from './AgencyPicker';
import { DrawerResizeHandle } from './DrawerResizeHandle';
import { IconAlert } from './icons';
import { LinkWorkshopPicker } from './LinkWorkshopPicker';

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function fmtMoney(n: number | null): string {
  if (n === null) return '—';
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** `YYYY-MM-DD` for a date input, or '' when unset. */
function dateInput(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}

type Errors = Record<string, string>;

/**
 * The built-in question set for a training request, used when no
 * training-request form template exists to read the questions from. Mirrors
 * `trainingRequestQuestions()` on the API.
 */
const FALLBACK_QUESTIONS: TrainingRequestFormQuestion[] = [
  {
    questionKey: 'agency',
    label: 'School or agency',
    helpText: null,
    placeholder: null,
    fieldType: 'agency',
    isRequired: true,
    options: [],
    maxLength: null,
    pageTitle: null,
    branchOnQuestionKey: null,
    branchOptionValue: null,
  },
  {
    questionKey: 'requestDescription',
    label: 'Request description',
    helpText: 'What training would you like us to deliver?',
    placeholder: null,
    fieldType: 'longtext',
    isRequired: true,
    options: [],
    maxLength: null,
    pageTitle: null,
    branchOnQuestionKey: null,
    branchOptionValue: null,
  },
  {
    questionKey: 'requestedBy',
    label: 'Requested by',
    helpText: null,
    placeholder: null,
    fieldType: 'text',
    isRequired: true,
    options: [],
    maxLength: 100,
    pageTitle: null,
    branchOnQuestionKey: null,
    branchOptionValue: null,
  },
  {
    questionKey: 'requestedByEmail',
    label: 'Requested by email',
    helpText: null,
    placeholder: null,
    fieldType: 'text',
    isRequired: true,
    options: [],
    maxLength: 100,
    pageTitle: null,
    branchOnQuestionKey: null,
    branchOptionValue: null,
  },
  {
    questionKey: 'requestPhone',
    label: 'Phone',
    helpText: null,
    placeholder: null,
    fieldType: 'text',
    isRequired: false,
    options: [],
    maxLength: 14,
    pageTitle: null,
    branchOnQuestionKey: null,
    branchOptionValue: null,
  },
];

/** A question's answer as the editor holds it: text, a checkbox list, or unset. */
type AnswerValue = string | string[];

function initialAnswer(a: TrainingRequestFormAnswer | undefined): AnswerValue {
  if (!a) return '';
  if (a.fieldType === 'checkbox' && a.raw) {
    try {
      const parsed = JSON.parse(a.raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      /* fall through to the readable text */
    }
  }
  if (a.fieldType === 'agency') return a.agencyId !== null ? String(a.agencyId) : '';
  return a.raw ?? a.value ?? '';
}

/** Whether a question should show, following the same branch rule as the public form. */
function showsQuestion(q: TrainingRequestFormQuestion, answers: Record<string, AnswerValue>): boolean {
  if (!q.branchOnQuestionKey) return true;
  const gate = answers[q.branchOnQuestionKey];
  if (Array.isArray(gate)) return gate.includes(q.branchOptionValue ?? '');
  return gate === q.branchOptionValue;
}

/**
 * One training request.
 *
 * The request itself is editable; the quotes, scheduled workshops and
 * payments are imported history and are shown read-only. The contact log is
 * the one child table staff keep adding to.
 */
export function TrainingRequestDrawer({
  trainingRequestId,
  kind = 'trainingRequest',
  canEdit,
  canDelete,
  onClose,
}: {
  trainingRequestId: number | null;
  /**
   * Which screen opened the drawer. A TPC request is a submitted form, so its
   * answers are what staff came to read and the drawer opens on that tab.
   */
  kind?: StoredRequestKind;
  canEdit: boolean;
  /** Deleting is super-admin/admin only, and only for requests with no history. */
  canDelete: boolean;
  onClose: () => void;
}) {
  const isTpc = kind === 'tpcRequest';
  const isEdit = trainingRequestId !== null;
  const qc = useQueryClient();

  useScrollLock();
  const resize = useResizableDrawer('pe.drawerWidth.trainingRequest');

  const [form, setForm] = useState<Record<string, string>>({});
  const [agency, setAgency] = useState<{ id: number | null; label: string }>({
    id: null,
    label: '',
  });
  const [isActive, setIsActive] = useState(true);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const [contactDate, setContactDate] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Form answers, keyed by question key, for the editable Form answers tab. */
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [answersError, setAnswersError] = useState<string | null>(null);
  /** Which tab is showing. Only meaningful when editing an existing request. */
  const [tab, setTab] = useState<
    'request' | 'financials' | 'scheduled' | 'contacts' | 'form'
  >(isTpc ? 'form' : 'request');

  /** Scheduled training tab: link an existing workshop or TPC Universal. */
  const [linking, setLinking] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState<{
    workshopId: number;
    label: string;
  } | null>(null);

  const { data: existing, isLoading } = useQuery({
    queryKey: ['training-request', trainingRequestId],
    queryFn: () => api.trainingRequests.get(trainingRequestId!),
    enabled: isEdit,
  });

  // When adding a training request, pull the training-request form's
  // questions so the staff member can fill in the form fields that are not
  // columns on the request itself (they are stored as FormAnswer rows).
  const { data: createFormQuestions } = useQuery({
    queryKey: ['training-request-form-questions'],
    queryFn: () => api.trainingRequests.trainingRequestQuestions(),
    enabled: !isEdit && !isTpc,
    staleTime: 5 * 60_000,
  });

  const createQuestions = createFormQuestions?.length ? createFormQuestions : FALLBACK_QUESTIONS;

  useEffect(() => {
    if (isEdit) return;
    const seeded: Record<string, AnswerValue> = {};
    for (const q of createQuestions) seeded[q.questionKey] = '';
    setAnswers(seeded);
  }, [isEdit, createQuestions]);

  useEffect(() => {
    if (!existing) return;
    setForm({
      requestDate: dateInput(existing.RequestDate),
      requestedBy: existing.RequestedBy ?? '',
      requestPhone: existing.RequestPhone ?? '',
      requestExt: existing.RequestExt?.toString() ?? '',
      requestEmail: existing.RequestEmail ?? '',
      description: existing.Description ?? '',
      participantCount: existing.ParticipantCount ?? '',
      invoiceNum: existing.InvoiceNum ?? '',
      invoiceDate: dateInput(existing.InvoiceDate),
      dueDate: dateInput(existing.DueDate),
      amtDue: existing.AmtDue?.toString() ?? '',
    });
    setAgency({ id: existing.AgencyID, label: existing.AgencyName ?? '' });
    setIsActive(existing.IsActive);

    // Seed the Form answers editor from the saved answers, keyed by question.
    const byKey = new Map<string, TrainingRequestFormAnswer>();
    for (const group of existing.formAnswers) {
      for (const a of group.answers) byKey.set(a.questionKey, a);
    }
    const seeded: Record<string, AnswerValue> = {};
    for (const q of existing.formQuestions?.length ? existing.formQuestions : FALLBACK_QUESTIONS) {
      seeded[q.questionKey] = initialAnswer(byKey.get(q.questionKey));
    }
    setAnswers(seeded);
  }, [existing]);

  function set(key: string, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function str(v: string | undefined): string | null {
    return v && v.trim() !== '' ? v.trim() : null;
  }

  function num(v: string | undefined): number | null {
    if (v === undefined || v.trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  const save = useMutation({
    mutationFn: async () => {
      const body: TrainingRequestWrite = {
        agencyId: agency.id,
        requestDate: str(form.requestDate),
        requestedBy: str(form.requestedBy),
        requestPhone: str(form.requestPhone),
        requestExt: num(form.requestExt),
        requestEmail: str(form.requestEmail),
        description: str(form.description),
        participantCount: str(form.participantCount),
        invoiceNum: str(form.invoiceNum),
        invoiceDate: str(form.invoiceDate),
        dueDate: str(form.dueDate),
        amtDue: num(form.amtDue),
        isActive,
      };
      if (isEdit) return api.trainingRequests.update(trainingRequestId!, body);
      const created = await api.trainingRequests.create(body);
      // The extra form fields (everything not a column on the request) are
      // stored as FormAnswer rows against the new request.
      const extra: Record<string, string | string[] | null> = {};
      for (const q of createQuestions) {
        if (q.questionKey === 'agency' || q.questionKey === 'requestDescription') continue;
        const v = answers[q.questionKey];
        if (Array.isArray(v)) extra[q.questionKey] = v.length > 0 ? v : null;
        else if (typeof v === 'string' && v.trim() !== '') extra[q.questionKey] = v;
      }
      if (Object.keys(extra).length > 0) {
        await api.trainingRequests.saveAnswers(created.trainingRequestId, extra);
      }
      return created;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['training-requests'] });
      qc.invalidateQueries({ queryKey: ['training-request', trainingRequestId] });
      if (!isEdit) onClose();
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const saveAnswers = useMutation({
    mutationFn: () => {
      const payload: Record<string, string | string[] | null> = {};
      for (const [key, value] of Object.entries(answers)) {
        if (Array.isArray(value)) payload[key] = value.length > 0 ? value : null;
        else payload[key] = value.trim() === '' ? null : value;
      }
      return api.trainingRequests.saveAnswers(trainingRequestId!, payload);
    },
    onSuccess: () => {
      setAnswersError(null);
      qc.invalidateQueries({ queryKey: ['training-request', trainingRequestId] });
      qc.invalidateQueries({ queryKey: ['training-requests'] });
    },
    onError: (e: Error) => setAnswersError(e.message),
  });

  const remove = useMutation({
    mutationFn: () => api.trainingRequests.remove(trainingRequestId!),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['training-requests'] });
      onClose();
    },
    onError: (e) => {
      // A 409 means the request has quotes, payments or a contact log; the
      // message explains which, so it is shown rather than a generic failure.
      setFormError(e instanceof HttpError ? e.message : 'Could not delete.');
      setConfirmDelete(false);
    },
  });

  const addContact = useMutation({    mutationFn: () =>
      api.trainingRequests.addContact(trainingRequestId!, {
        contactDate,
        note: str(contactNote),
      }),
    onSuccess: () => {
      setContactDate('');
      setContactNote('');
      qc.invalidateQueries({ queryKey: ['training-request', trainingRequestId] });
      qc.invalidateQueries({ queryKey: ['training-requests'] });
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const linkWorkshop = useMutation({
    mutationFn: (body: { workshopId?: number; tpcRequestId?: number }) =>
      api.trainingRequests.linkWorkshop(trainingRequestId!, body),
    onSuccess: () => {
      setLinking(false);
      setScheduleError(null);
      qc.invalidateQueries({ queryKey: ['training-request', trainingRequestId] });
      qc.invalidateQueries({ queryKey: ['training-requests'] });
    },
    onError: (e: Error) => setScheduleError(e.message),
  });

  const unlinkWorkshop = useMutation({
    mutationFn: (workshopId: number) =>
      api.trainingRequests.unlinkWorkshop(trainingRequestId!, workshopId),
    onSuccess: () => {
      setConfirmUnlink(null);
      setScheduleError(null);
      qc.invalidateQueries({ queryKey: ['training-request', trainingRequestId] });
      qc.invalidateQueries({ queryKey: ['training-requests'] });
    },
    onError: (e: Error) => {
      setScheduleError(e.message);
      setConfirmUnlink(null);
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const next: Errors = {};
    if (form.requestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.requestEmail)) {
      next.requestEmail = 'Enter a valid email';
    }
    if (form.requestExt && !/^\d+$/.test(form.requestExt)) {
      next.requestExt = 'Digits only';
    }
    if (form.amtDue && !Number.isFinite(Number(form.amtDue))) {
      next.amtDue = 'Enter a number';
    }
    // An invoice number without a date (or the reverse) is almost always a
    // half-finished entry, so ask for both rather than storing one.
    if (form.invoiceNum && !form.invoiceDate) {
      next.invoiceDate = 'Add the invoice date';
    }
    if (Object.keys(next).length > 0) {
      setErrors(next);
      return;
    }

    save.mutate();
  }

  function setAnswer(key: string, value: AnswerValue) {
    setAnswers((prev) => ({ ...prev, [key]: value }));
  }

  const formQuestions = existing?.formQuestions?.length
    ? existing.formQuestions
    : FALLBACK_QUESTIONS;

  const noun = isTpc ? 'TPC request' : 'training request';
  const title = isEdit
    ? (existing?.AgencyName ?? `${noun} ${trainingRequestId}`)
    : `Add ${noun}`;

  return (
    <div className="drawer-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside
        className="drawer drawer-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tr-title"
        ref={resize.drawerRef}
        style={resize.drawerStyle}
      >
        <DrawerResizeHandle dragging={resize.dragging} handleProps={resize.handleProps} />
        <header className="drawer-head">
          <h2 id="tr-title">{title}</h2>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        {isEdit && existing && (
          <div className="drawer-tabs" role="tablist" aria-label="Training request sections">
            <button
              type="button"
              role="tab"
              id="tab-request"
              className="drawer-tab"
              aria-selected={tab === 'request'}
              aria-controls="panel-request"
              onClick={() => setTab('request')}
            >
              Request
            </button>
            {/* A TPC request is free of charge, so it never has a quote or a
                payment and the tab is left out entirely. */}
            {!isTpc && (
              <button
                type="button"
                role="tab"
                id="tab-financials"
                className="drawer-tab"
                aria-selected={tab === 'financials'}
                aria-controls="panel-financials"
                onClick={() => setTab('financials')}
              >
                Quotes &amp; payments
                {existing.quotes.length + existing.payments.length > 0 && (
                  <span className="drawer-tab-count">
                    {existing.quotes.length + existing.payments.length}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              role="tab"
              id="tab-scheduled"
              className="drawer-tab"
              aria-selected={tab === 'scheduled'}
              aria-controls="panel-scheduled"
              onClick={() => setTab('scheduled')}
              hidden={isTpc && existing.scheduled.length === 0}
            >
              Scheduled training
              {existing.scheduled.length > 0 && (
                <span className="drawer-tab-count">{existing.scheduled.length}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              id="tab-contacts"
              className="drawer-tab"
              aria-selected={tab === 'contacts'}
              aria-controls="panel-contacts"
              onClick={() => setTab('contacts')}
            >
              Contact log
              {existing.contacts.length > 0 && (
                <span className="drawer-tab-count">{existing.contacts.length}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              id="tab-form"
              className="drawer-tab"
              aria-selected={tab === 'form'}
              aria-controls="panel-form"
              onClick={() => setTab('form')}
            >
              Form answers
              {existing.formAnswers.length > 0 && (
                <span className="drawer-tab-count">
                  {existing.formAnswers.reduce((n, g) => n + g.answers.length, 0)}
                </span>
              )}
            </button>
          </div>
        )}

        {isEdit && isLoading ? (
          <div className="drawer-body">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton" style={{ height: 44, marginBottom: 12 }} />
            ))}
          </div>
        ) : !isEdit || tab === 'request' ? (
          <form
            className="drawer-body"
            onSubmit={onSubmit}
            noValidate
            role="tabpanel"
            id="panel-request"
            aria-labelledby="tab-request"
          >
            {formError && (
              <div className="alert alert-error" role="alert">
                <IconAlert width={18} height={18} />
                <span>{formError}</span>
              </div>
            )}

            <fieldset className="fieldset" disabled={!canEdit}>
              <legend>Request</legend>

              <div className="field">
                <label htmlFor="tr-agency">Agency</label>
                <AgencyPicker
                  id="tr-agency"
                  value={agency.id}
                  label={agency.label}
                  onChange={(id, label) => setAgency({ id, label })}
                  disabled={!canEdit}
                  placeholder="Start typing the agency…"
                />
              </div>

              <div className="field">
                <label htmlFor="tr-desc">Description</label>
                <textarea
                  id="tr-desc"
                  rows={3}
                  maxLength={4000}
                  placeholder="What training was requested?"
                  value={form.description ?? ''}
                  onChange={(e) => set('description', e.target.value)}
                />
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="tr-date">Request date</label>
                  <input
                    id="tr-date"
                    type="date"
                    value={form.requestDate ?? ''}
                    onChange={(e) => set('requestDate', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tr-count">Participants</label>
                  <input
                    id="tr-count"
                    type="text"
                    maxLength={255}
                    placeholder="e.g. 20-30"
                    value={form.participantCount ?? ''}
                    onChange={(e) => set('participantCount', e.target.value)}
                  />
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="tr-by">Requested by</label>
                  <input
                    id="tr-by"
                    type="text"
                    maxLength={100}
                    value={form.requestedBy ?? ''}
                    onChange={(e) => set('requestedBy', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tr-email">Email</label>
                  <input
                    id="tr-email"
                    type="email"
                    maxLength={100}
                    value={form.requestEmail ?? ''}
                    onChange={(e) => set('requestEmail', e.target.value)}
                    aria-invalid={errors.requestEmail ? 'true' : undefined}
                  />
                  {errors.requestEmail && (
                    <span className="error" role="alert">{errors.requestEmail}</span>
                  )}
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="tr-phone">Phone</label>
                  <input
                    id="tr-phone"
                    type="tel"
                    maxLength={14}
                    value={form.requestPhone ?? ''}
                    onChange={(e) => set('requestPhone', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tr-ext">Extension</label>
                  <input
                    id="tr-ext"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={form.requestExt ?? ''}
                    onChange={(e) => set('requestExt', e.target.value)}
                    aria-invalid={errors.requestExt ? 'true' : undefined}
                  />
                  {errors.requestExt && (
                    <span className="error" role="alert">{errors.requestExt}</span>
                  )}
                </div>
              </div>

              <div className="checkbox-grid" style={{ marginTop: 4 }}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>Active — still being worked</span>
                </label>
              </div>
            </fieldset>

            <fieldset className="fieldset" disabled={!canEdit}>
              <legend>Invoice</legend>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="tr-inv">Invoice number</label>
                  <input
                    id="tr-inv"
                    type="text"
                    maxLength={10}
                    placeholder="e.g. 2027-004"
                    value={form.invoiceNum ?? ''}
                    onChange={(e) => set('invoiceNum', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tr-invdate">Invoice date</label>
                  <input
                    id="tr-invdate"
                    type="date"
                    value={form.invoiceDate ?? ''}
                    onChange={(e) => set('invoiceDate', e.target.value)}
                    aria-invalid={errors.invoiceDate ? 'true' : undefined}
                  />
                  {errors.invoiceDate && (
                    <span className="error" role="alert">{errors.invoiceDate}</span>
                  )}
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="tr-due">Due date</label>
                  <input
                    id="tr-due"
                    type="date"
                    value={form.dueDate ?? ''}
                    onChange={(e) => set('dueDate', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tr-amt">Amount due</label>
                  <input
                    id="tr-amt"
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={form.amtDue ?? ''}
                    onChange={(e) => set('amtDue', e.target.value)}
                    aria-invalid={errors.amtDue ? 'true' : undefined}
                  />
                  {errors.amtDue && <span className="error" role="alert">{errors.amtDue}</span>}
                </div>
              </div>
            </fieldset>

            {!isEdit && !isTpc && (
              <fieldset className="fieldset" disabled={!canEdit}>
                <legend>Training request form</legend>
                <p className="field-hint">
                  The remaining fields from the public Training request form. They are saved
                  as form answers on the request.
                </p>
                {createQuestions
                  .filter((q) => showsQuestion(q, answers))
                  .filter((q) => q.questionKey !== 'agency' && q.questionKey !== 'requestDescription')
                  .map((q) => (
                    <div className="field" key={q.questionKey}>
                      <label htmlFor={`cf-${q.questionKey}`}>
                        {q.label}
                        {q.isRequired && <span aria-hidden="true"> *</span>}
                      </label>
                      <textarea
                        id={`cf-${q.questionKey}`}
                        rows={q.fieldType === 'longtext' ? 3 : 2}
                        maxLength={q.maxLength ?? 2000}
                        placeholder={q.placeholder ?? ''}
                        value={
                          Array.isArray(answers[q.questionKey])
                            ? (answers[q.questionKey] as string[]).join(', ')
                            : typeof answers[q.questionKey] === 'string'
                              ? (answers[q.questionKey] as string)
                              : ''
                        }
                        onChange={(e) => setAnswer(q.questionKey, e.target.value)}
                      />
                      {q.options.length > 0 && (
                        <span className="field-hint">Options: {q.options.join(' | ')}</span>
                      )}
                    </div>
                  ))}
              </fieldset>
            )}

            {canEdit && (
              <div className="drawer-actions">
                {isEdit && canDelete && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-danger-text"
                    onClick={() => setConfirmDelete(true)}
                    style={{ marginRight: 'auto' }}
                  >
                    Delete
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={save.isPending}>
                  {save.isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Add request'}
                </button>
              </div>
            )}
          </form>
        ) : null}

        {isEdit && existing && !isTpc && tab === 'financials' && (
          <div
            className="drawer-body"
            role="tabpanel"
            id="panel-financials"
            aria-labelledby="tab-financials"
          >
            <div className="tab-section">
              <fieldset className="fieldset"><legend>Quotes ({existing.quotes.length})</legend>
              {existing.quotes.length === 0 ? (
                <p className="tab-empty">No quotes recorded.</p>
              ) : (
                <table className="data-table tab-table">
                  <thead>
                    <tr>
                      <th scope="col">Topic</th>
                      <th scope="col">Type</th>
                      <th scope="col">Dates</th>
                      <th scope="col" className="num">Sessions</th>
                      <th scope="col" className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {existing.quotes.map((q) => (
                      <tr key={q.TrainingRequestQuoteID}>
                        <td data-label="Topic">
                          {q.TopicRequested ?? '—'}
                          {q.Location && (
                            <div className="muted" style={{ fontSize: 12 }}>{q.Location}</div>
                          )}
                        </td>
                        <td data-label="Type" className="muted">{q.WorkshopType ?? '—'}</td>
                        <td data-label="Dates">
                          {q.DatesRequested ?? '—'}
                          {q.Duration && (
                            <div className="muted" style={{ fontSize: 12 }}>{q.Duration}</div>
                          )}
                        </td>
                        <td data-label="Sessions" className="num">{q.NumSessions ?? '—'}</td>
                        <td data-label="Amount" className="num">{fmtMoney(q.RequestAmt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              </fieldset>

              <fieldset className="fieldset"><legend>Payments ({existing.payments.length})</legend>
              {existing.payments.length === 0 ? (
                <p className="tab-empty">No payments recorded.</p>
              ) : (
                <table className="data-table tab-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Method</th>
                      <th scope="col" className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {existing.payments.map((p) => (
                      <tr key={p.PaymentID}>
                        <td data-label="Date">{fmtDate(p.PaymentDate)}</td>
                        <td data-label="Method" className="muted">{p.PaymentMethod ?? '—'}</td>
                        <td data-label="Amount" className="num">{fmtMoney(p.Amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              </fieldset>
            </div>
          </div>
        )}

        {isEdit && existing && tab === 'scheduled' && (
          <div
            className="drawer-body"
            role="tabpanel"
            id="panel-scheduled"
            aria-labelledby="tab-scheduled"
          >
            <div className="tab-section">
              <fieldset className="fieldset"><legend>Scheduled training ({existing.scheduled.length})</legend>

              {scheduleError && (
                <div className="alert alert-error" role="alert">
                  <IconAlert width={18} height={18} />
                  <span>{scheduleError}</span>
                </div>
              )}

              {canEdit && !linking && (
                <div className="tab-add" style={{ alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setScheduleError(null);
                      setLinking(true);
                    }}
                  >
                    Link a workshop or TPC Universal
                  </button>
                  <span className="field-hint" style={{ flexBasis: '100%', margin: 0 }}>
                    Pick an existing workshop or TPC Universal to link to this request.
                  </span>
                </div>
              )}

              {canEdit && linking && (
                <LinkWorkshopPicker
                  trainingRequestId={trainingRequestId!}
                  onPick={(t) =>
                    linkWorkshop.mutate(
                      t.kind === 'workshop'
                        ? { workshopId: t.id }
                        : { tpcRequestId: t.id },
                    )
                  }
                  onCancel={() => {
                    setLinking(false);
                    setScheduleError(null);
                  }}
                  busy={linkWorkshop.isPending}
                />
              )}

              {existing.scheduled.length === 0 ? (
                <p className="tab-empty">Nothing scheduled yet.</p>
              ) : (
                <ul className="presenter-list">
                  {existing.scheduled.map((s) => (
                    <li key={`${s.LinkKind}-${s.WorkshopID}-${s.ScheduledOn}`}>
                      <div className="presenter-main">
                        <span className="presenter-name">
                          {s.WorkshopName ??
                            (s.LinkKind === 'tpcRequest'
                              ? `TPC Universal ${s.WorkshopID}`
                              : `Workshop ${s.WorkshopID}`)}
                          {s.LinkKind === 'tpcRequest' && (
                            <span className="link-picker-kind">TPC Universal</span>
                          )}
                        </span>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {s.LinkKind === 'tpcRequest'
                            ? `requested ${fmtDate(s.StartDate)}`
                            : `${s.WorkshopCode ?? '—'} · starts ${fmtDate(s.StartDate)}`}
                        </span>
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        scheduled {fmtDate(s.ScheduledOn)}
                      </span>
                      {canEdit && s.WorkshopID !== null && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm btn-danger-text"
                          onClick={() =>
                            setConfirmUnlink({
                              workshopId: s.WorkshopID!,
                              label:
                                s.WorkshopName ??
                                (s.LinkKind === 'tpcRequest'
                                  ? `TPC Universal ${s.WorkshopID}`
                                  : `Workshop ${s.WorkshopID}`),
                            })
                          }
                        >
                          Unlink
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              </fieldset>
            </div>
          </div>
        )}

        {isEdit && existing && tab === 'contacts' && (
          <div
            className="drawer-body"
            role="tabpanel"
            id="panel-contacts"
            aria-labelledby="tab-contacts"
          >
            <div className="tab-section">
              <fieldset className="fieldset"><legend>Contact log ({existing.contacts.length})</legend>

              {canEdit && (
                <div className="tab-add">
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label htmlFor="tr-cdate">Date</label>
                    <input
                      id="tr-cdate"
                      type="date"
                      className="input"
                      value={contactDate}
                      onChange={(e) => setContactDate(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ marginBottom: 0, flex: '3 1 260px' }}>
                    <label htmlFor="tr-cnote">Note</label>
                    <input
                      id="tr-cnote"
                      type="text"
                      className="input"
                      maxLength={2000}
                      placeholder="What was discussed"
                      value={contactNote}
                      onChange={(e) => setContactNote(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!contactDate || addContact.isPending}
                    onClick={() => addContact.mutate()}
                  >
                    {addContact.isPending ? 'Adding…' : 'Log contact'}
                  </button>
                </div>
              )}

              {existing.contacts.length === 0 ? (
                <p className="tab-empty">No contacts logged.</p>
              ) : (
                <ul className="presenter-list">
                  {existing.contacts.map((c) => (
                    <li key={c.TrainingRequestContactID}>
                      <div className="presenter-main">
                        <span className="presenter-name">{fmtDate(c.ContactDate)}</span>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {c.Note ?? 'No note'}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              </fieldset>
            </div>
          </div>
        )}
        {isEdit && existing && tab === 'form' && (
          <div
            className="drawer-body"
            role="tabpanel"
            id="panel-form"
            aria-labelledby="tab-form"
          >
            {answersError && (
              <div className="alert alert-error" role="alert">
                <IconAlert width={18} height={18} />
                <span>{answersError}</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setAnswersError(null);
                saveAnswers.mutate();
              }}
              noValidate
            >
              {formQuestions
                .filter((q) => showsQuestion(q, answers))
                .map((q) => (
                  <div className="field" key={q.questionKey}>
                    <label htmlFor={`fa-${q.questionKey}`}>{q.label}</label>
                    <textarea
                      id={`fa-${q.questionKey}`}
                      rows={q.fieldType === 'longtext' ? 3 : 2}
                      maxLength={q.maxLength ?? 2000}
                      placeholder={q.placeholder ?? ''}
                      disabled={!canEdit}
                      value={
                        Array.isArray(answers[q.questionKey])
                          ? (answers[q.questionKey] as string[]).join(', ')
                          : typeof answers[q.questionKey] === 'string'
                            ? (answers[q.questionKey] as string)
                            : ''
                      }
                      onChange={(e) => setAnswer(q.questionKey, e.target.value)}
                    />
                    {q.options.length > 0 && (
                      <span className="field-hint">Options: {q.options.join(' | ')}</span>
                    )}
                  </div>
                ))}

              {canEdit && (
                <div className="drawer-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      const byKey = new Map<string, TrainingRequestFormAnswer>();
                      for (const group of existing.formAnswers) {
                        for (const a of group.answers) byKey.set(a.questionKey, a);
                      }
                      const seeded: Record<string, AnswerValue> = {};
                      for (const q of formQuestions) {
                        seeded[q.questionKey] = initialAnswer(byKey.get(q.questionKey));
                      }
                      setAnswers(seeded);
                      setAnswersError(null);
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saveAnswers.isPending}
                  >
                    {saveAnswers.isPending ? 'Saving…' : 'Save answers'}
                  </button>
                </div>
              )}
            </form>
          </div>
        )}
      </aside>

      {confirmDelete && (
        <div
          className="drawer-scrim"
          onMouseDown={(e) => e.target === e.currentTarget && setConfirmDelete(false)}
        >
          <div className="dialog" role="alertdialog" aria-modal="true">
            <h2>Delete this training request?</h2>
            <p>
              This cannot be undone. Use it for duplicates and mistakes — a request
              with quotes, scheduled workshops, payments or a contact log cannot be
              deleted, because that history would be lost. Close it instead.
            </p>
            <div className="drawer-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmDelete(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
              >
                {remove.isPending ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmUnlink && (
        <div
          className="drawer-scrim"
          onMouseDown={(e) => e.target === e.currentTarget && setConfirmUnlink(null)}
        >
          <div className="dialog" role="alertdialog" aria-modal="true">
            <h2>Unlink this item?</h2>
            <p>
              “{confirmUnlink.label}” will no longer be listed on this request. The
              workshop or TPC Universal itself is kept — it may have registrations or
              other history.
            </p>
            <div className="drawer-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmUnlink(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => unlinkWorkshop.mutate(confirmUnlink.workshopId)}
                disabled={unlinkWorkshop.isPending}
              >
                {unlinkWorkshop.isPending ? 'Unlinking…' : 'Unlink'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
