import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FormQuestion } from '@pe/shared';

/**
 * Public evaluation page — `/evaluate/:slug`.
 *
 * Sibling to `/register/:slug`, but deliberately simpler: an evaluation is
 * anonymous, creates no registration, and only opens once the workshop has
 * concluded. The server enforces the last of those; this page just says so
 * plainly rather than rendering a form that will be rejected.
 */

interface EvaluatePayload {
  state: 'open' | 'revoked' | 'not-yet-open';
  form: {
    formTemplateVersionId: number;
    formTemplateId: number;
    versionNumber: number;
    questions: FormQuestion[];
  } | null;
  headerImageUrl: string | null;
  headerAltText: string | null;
  workshop: {
    title: string | null;
    code: string | null;
    startDate: string | null;
    endDate: string | null;
  };
}

async function fetchEvaluation(slug: string): Promise<EvaluatePayload> {
  const res = await fetch(`/api/public/evaluate/${encodeURIComponent(slug)}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? 'This link is not valid.');
  }
  return res.json() as Promise<EvaluatePayload>;
}

export function PublicEvaluatePage({ slug }: { slug: string }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading, isError, error: queryError } = useQuery({
    queryKey: ['public-evaluate', slug],
    queryFn: () => fetchEvaluation(slug),
    retry: false,
  });

  const set = (key: string, value: string) => setAnswers((a) => ({ ...a, [key]: value }));

  async function submit() {
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/evaluate/${encodeURIComponent(slug)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? 'Your evaluation could not be saved.');
      }
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  const shell = (children: React.ReactNode) => (
    <div className="public-shell">
      <main className="public-card">{children}</main>
    </div>
  );

  if (isLoading) {
    return shell(<p className="public-muted">Loading…</p>);
  }

  if (isError || !data) {
    return shell(
      <>
        <h1>Evaluation unavailable</h1>
        <p className="public-muted">{(queryError as Error)?.message ?? 'This link is not valid.'}</p>
      </>,
    );
  }

  if (done) {
    return shell(
      <>
        <h1>Thank you</h1>
        <p className="public-muted">
          Your evaluation has been recorded. We read every response.
        </p>
      </>,
    );
  }

  if (data.state === 'revoked') {
    return shell(
      <>
        <h1>This evaluation is closed</h1>
        <p className="public-muted">The link is no longer accepting responses.</p>
      </>,
    );
  }

  if (data.state === 'not-yet-open') {
    return shell(
      <>
        <h1>Not open yet</h1>
        <p className="public-muted">
          Evaluations open once the workshop has concluded. Please come back afterwards.
        </p>
      </>,
    );
  }

  if (!data.form) {
    return shell(
      <>
        <h1>Evaluation unavailable</h1>
        <p className="public-muted">This evaluation has no questions yet.</p>
      </>,
    );
  }

  const hasAnyAnswer = Object.values(answers).some((v) => v.trim() !== '');

  return shell(
    <>
      {data.headerImageUrl && (
        <img
          className="public-header"
          src={data.headerImageUrl}
          alt={data.headerAltText ?? ''}
        />
      )}

      <h1>{data.workshop.title ?? 'Workshop evaluation'}</h1>
      <p className="public-muted">
        {data.workshop.code ? `${data.workshop.code} · ` : ''}
        {data.workshop.startDate ?? ''}
        {data.workshop.endDate && data.workshop.endDate !== data.workshop.startDate
          ? ` – ${data.workshop.endDate}`
          : ''}
      </p>

      <p className="public-muted public-intro">
        Your answers are anonymous. There is no right answer — we use these to improve what we
        offer.
      </p>

      {data.form.questions.map((q) => (
        <div className="field" key={q.questionKey}>
          <label htmlFor={`q-${q.questionKey}`}>{q.label}</label>

          {q.fieldType === 'rating' || q.fieldType === 'scale' ? (
            <div className="eval-rating" role="radiogroup" aria-label={q.label}>
              {[1, 2, 3, 4, 5].map((n) => (
                <label key={n} className="eval-rating-option">
                  <input
                    type="radio"
                    name={`q-${q.questionKey}`}
                    value={n}
                    checked={answers[q.questionKey] === String(n)}
                    onChange={() => set(q.questionKey, String(n))}
                  />
                  <span>{n}</span>
                </label>
              ))}
              <span className="eval-rating-legend">1 — Not at all · 5 — Very much</span>
            </div>
          ) : q.fieldType === 'longtext' ? (
            <textarea
              id={`q-${q.questionKey}`}
              rows={3}
              value={answers[q.questionKey] ?? ''}
              onChange={(e) => set(q.questionKey, e.target.value)}
            />
          ) : (
            <input
              id={`q-${q.questionKey}`}
              type="text"
              value={answers[q.questionKey] ?? ''}
              onChange={(e) => set(q.questionKey, e.target.value)}
            />
          )}
        </div>
      ))}

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <button
        type="button"
        className="btn btn-primary"
        disabled={submitting || !hasAnyAnswer}
        onClick={() => void submit()}
      >
        {submitting ? 'Submitting…' : 'Submit evaluation'}
      </button>
    </>,
  );
}
