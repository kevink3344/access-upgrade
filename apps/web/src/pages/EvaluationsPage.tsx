import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EvaluationFreeTextKind,
  EvaluationFreeTextRow,
  EvaluationSummary,
  EvaluationTypeSummary,
  EvaluationWorkshopOption,
} from '@pe/shared';
import { api } from '../api';
import { AppShell } from '../components/AppShell';
import { IconReports } from '../components/icons';

/**
 * Evaluations — post-workshop evaluation surveys.
 *
 * Report-centric: pick a school year, optionally narrow by evaluation type and
 * workshop, and read the results. A workshop filter is the fourth parameter
 * rather than a separate screen, so a workshop tab can link here later.
 *
 * Ratings are shown as a distribution, never as a bare average: the legacy
 * data skews heavily to 4 and 5, so an average near 4.5 says nothing on its
 * own. See docs/plans/evaluations.md.
 */

const FREE_TEXT_TABS: { kind: EvaluationFreeTextKind; label: string; empty: string }[] = [
  { kind: 'likedMost', label: 'Liked most', empty: 'No "liked most" answers recorded.' },
  { kind: 'likedLeast', label: 'Liked least', empty: 'No "liked least" answers recorded.' },
  { kind: 'practices', label: 'Practices', empty: 'No practices recorded.' },
  { kind: 'comments', label: 'Comments', empty: 'No general comments recorded.' },
  {
    kind: 'presenterComments',
    label: 'Presenter notes',
    empty: 'No presenter notes recorded.',
  },
];

/** A horizontal bar for one rating, scaled to the largest count in the set. */
function DistributionBar({
  distribution,
  max,
}: {
  distribution: { rating: number; count: number }[];
  max: number;
}) {
  return (
    <div className="eval-distribution">
      {distribution.map((d) => (
        <div className="eval-dist-row" key={d.rating}>
          <span className="eval-dist-label">{d.rating}★</span>
          <div className="eval-dist-track">
            <div
              className="eval-dist-fill"
              style={{ width: max > 0 ? `${Math.round((d.count / max) * 100)}%` : '0%' }}
            />
          </div>
          <span className="eval-dist-count">{d.count.toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

export function EvaluationsPage() {
  // null until the default year loads; '' means the user picked "All years".
  // The two must stay distinct, or the default-year effect below would
  // immediately undo the user's choice.
  const [schoolYearId, setSchoolYearId] = useState<string | null>(null);
  const [evalTypeId, setEvalTypeId] = useState<string>('');
  const [workshopId, setWorkshopId] = useState<string>('');
  const [tab, setTab] = useState<EvaluationFreeTextKind>('likedMost');
  const [notice, setNotice] = useState<string | null>(null);
  const qc = useQueryClient();

  const { data: years } = useQuery({
    queryKey: ['lookup', 'school-years'],
    queryFn: () => api.lookups.get('school-years'),
    staleTime: 10 * 60_000,
  });

  const { data: defaultYear } = useQuery({
    queryKey: ['evaluations', 'default-year'],
    queryFn: () => api.evaluations.defaultYear(),
    staleTime: 10 * 60_000,
  });

  // Open on the newest year that actually has evaluations. Defaulting to the
  // current school year would land on an empty table, since 2025-26 and
  // 2026-27 have none.
  useEffect(() => {
    if (schoolYearId === null && defaultYear) {
      if (defaultYear.schoolYearId != null) setSchoolYearId(String(defaultYear.schoolYearId));
      else if (years?.data?.[0]?.id) setSchoolYearId(String(years.data[0].id));
    }
  }, [defaultYear, years, schoolYearId]);

  const { data: types } = useQuery({
    queryKey: ['evaluations', 'types'],
    queryFn: () => api.evaluations.types(),
    staleTime: 10 * 60_000,
  });

  const filter = useMemo(
    () => ({
      schoolYearId: schoolYearId || undefined,
      evalTypeId: evalTypeId || undefined,
      workshopId: workshopId || undefined,
    }),
    [schoolYearId, evalTypeId, workshopId],
  );

  const { data: summary, isFetching: summaryLoading } = useQuery({
    queryKey: ['evaluations', 'summary', filter],
    queryFn: () => api.evaluations.summary(filter),
    staleTime: 60_000,
  });

  const { data: questions } = useQuery({
    queryKey: ['evaluations', 'by-question', filter],
    queryFn: () => api.evaluations.byQuestion(filter),
    staleTime: 60_000,
  });

  const { data: freeText } = useQuery({
    queryKey: ['evaluations', 'free-text', tab, filter],
    queryFn: () => api.evaluations.freeText(tab, filter),
    staleTime: 60_000,
  });

  const { data: workshops } = useQuery({
    queryKey: ['evaluations', 'workshops', filter],
    queryFn: () => api.evaluations.workshops(filter),
    staleTime: 60_000,
  });

  // The selected workshop's link state, so staff can create or copy it.
  const { data: linkState } = useQuery({
    queryKey: ['evaluations', 'link', workshopId],
    queryFn: () => api.evaluations.link(Number(workshopId)),
    enabled: workshopId !== '',
  });

  const createLink = useMutation({
    mutationFn: (id: number) => api.evaluations.createLink(id),
    onSuccess: (r) => {
      setNotice(`Evaluation link ready: ${publicUrl(r.link.slug)}`);
      qc.invalidateQueries({ queryKey: ['evaluations', 'link', workshopId] });
      qc.invalidateQueries({ queryKey: ['evaluations', 'workshops'] });
    },
    onError: (e: Error) => setNotice(e.message),
  });

  const selectedWorkshop = workshops?.data?.find((w) => String(w.workshopId) === workshopId);

  const maxCount = Math.max(1, ...(summary?.distribution ?? []).map((d) => d.count));
  const activeTab = FREE_TEXT_TABS.find((t) => t.kind === tab)!;

  return (
    <AppShell currentPath="/evaluations" title="Evaluations">
      <div className="page-head">
        <div>
          <h2>Evaluations</h2>
          <p>
            Post-workshop evaluation surveys. Ratings are shown as a distribution — the data
            skews heavily to 4 and 5, so an average on its own says little.
          </p>
        </div>
      </div>

      {notice && (
        <div className="alert alert-info" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="panel">
        <div className="panel-body panel-body-padded">
          <div className="eval-filters">
            <div className="field">
              <label htmlFor="ev-year">School year</label>
              <select
                id="ev-year"
                value={schoolYearId ?? ''}
                onChange={(e) => {
                  setSchoolYearId(e.target.value);
                  setWorkshopId('');
                }}
              >
                <option value="">All years</option>
                {(years?.data ?? []).map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="ev-type">Evaluation type</label>
              <select
                id="ev-type"
                value={evalTypeId}
                onChange={(e) => {
                  setEvalTypeId(e.target.value);
                  setWorkshopId('');
                }}
              >
                <option value="">All types</option>
                {(types?.data ?? []).map((t) => (
                  <option key={t.evalTypeId} value={t.evalTypeId}>
                    {t.name}
                    {t.responses === 0 ? ' — no responses recorded' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="ev-workshop">Workshop</label>
              <select
                id="ev-workshop"
                value={workshopId}
                onChange={(e) => setWorkshopId(e.target.value)}
              >
                <option value="">All workshops</option>
                {(workshops?.data ?? []).map((w) => (
                  <option key={w.workshopId} value={w.workshopId}>
                    {w.startDate ?? '—'} · {w.workshopName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {evalTypeId && (types?.data ?? []).find((t) => String(t.evalTypeId) === evalTypeId)?.responses === 0 && (
            <p className="eval-note">
              This evaluation type has never received a response. The question catalog exists, but
              nothing was ever recorded against it.
            </p>
          )}
        </div>
      </div>

      {/* Summary */}
      <div className="panel">
        <div className="panel-body panel-body-padded">
          {summaryLoading && !summary ? (
            <div className="skeleton" style={{ height: 90 }} />
          ) : summary && summary.responses === 0 && summary.comments === 0 ? (
            <div className="empty">
              <IconReports width={28} height={28} />
              <p style={{ marginTop: 12 }}>
                <strong>{summary.emptyReason ?? 'No evaluations matched these filters.'}</strong>
              </p>
            </div>
          ) : (
            <div className="eval-summary">
              <div className="eval-stats">
                <div className="eval-stat">
                  <span className="eval-stat-value">{summary?.responses.toLocaleString() ?? 0}</span>
                  <span className="eval-stat-label">ratings</span>
                </div>
                <div className="eval-stat">
                  <span className="eval-stat-value">{summary?.workshops ?? 0}</span>
                  <span className="eval-stat-label">workshops</span>
                </div>
                <div className="eval-stat">
                  <span className="eval-stat-value">{summary?.comments.toLocaleString() ?? 0}</span>
                  <span className="eval-stat-label">free-text answers</span>
                </div>
                <div className="eval-stat">
                  <span className="eval-stat-value">{summary?.avg ?? '—'}</span>
                  <span className="eval-stat-label">avg rating</span>
                </div>
              </div>
              <DistributionBar distribution={summary?.distribution ?? []} max={maxCount} />
            </div>
          )}
        </div>
      </div>

      {/* By question */}
      <div className="panel">
        <div className="panel-body">
          <div className="eval-panel-head">
            <h3>By question</h3>
            <p>Legacy and new responses pooled, so a 2026 answer counts beside a 2013 one.</p>
          </div>
          {(questions?.data ?? []).length === 0 ? (
            <div className="empty">
              <p>No ratings matched these filters.</p>
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Question</th>
                  <th>Type</th>
                  <th className="num">Resp</th>
                  <th className="num">1★</th>
                  <th className="num">2★</th>
                  <th className="num">3★</th>
                  <th className="num">4★</th>
                  <th className="num">5★</th>
                  <th className="num">Avg</th>
                </tr>
              </thead>
              <tbody>
                {(questions?.data ?? []).map((q, i) => (
                  <tr key={`${q.evalQuestId ?? 'x'}-${i}`}>
                    <td>{q.question}</td>
                    <td>{q.evalType ?? '—'}</td>
                    <td className="num">{q.responses}</td>
                    <td className="num">{q.r1}</td>
                    <td className="num">{q.r2}</td>
                    <td className="num">{q.r3}</td>
                    <td className="num">{q.r4}</td>
                    <td className="num">{q.r5}</td>
                    <td className="num">{q.avg ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Free text */}
      <div className="panel">
        <div className="panel-body">
          <div className="eval-panel-head">
            <h3>Free text</h3>
            <p>What people wrote, newest workshop first.</p>
          </div>
          <div className="eval-tabs" role="tablist">
            {FREE_TEXT_TABS.map((t) => (
              <button
                key={t.kind}
                type="button"
                role="tab"
                aria-selected={tab === t.kind}
                className={`eval-tab${tab === t.kind ? ' is-active' : ''}`}
                onClick={() => setTab(t.kind)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {(freeText?.data ?? []).length === 0 ? (
            <div className="empty">
              <p>{activeTab.empty}</p>
            </div>
          ) : (
            <ul className="eval-comments">
              {(freeText?.data ?? []).map((row: EvaluationFreeTextRow, i: number) => (
                <li key={i} className="eval-comment">
                  <div className="eval-comment-meta">
                    <span>{row.startDate ?? 'No date'}</span>
                    {row.evalType && <span className="eval-chip">{row.evalType}</span>}
                    <span>{row.workshopName}</span>
                  </div>
                  <p>{row.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Collection — only when one workshop is selected */}
      {selectedWorkshop && (
        <div className="panel">
          <div className="panel-body panel-body-padded">
            <div className="eval-panel-head">
              <h3>Collect evaluations</h3>
              <p>
                {selectedWorkshop.concluded
                  ? 'This workshop has concluded, so an evaluation link can be shared.'
                  : 'Evaluations open once this workshop has concluded.'}
              </p>
            </div>

            {linkState?.link ? (
              <div className="eval-link-row">
                <code className="eval-link-url">{publicUrl(linkState.link.slug)}</code>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    void navigator.clipboard.writeText(publicUrl(linkState.link!.slug));
                    setNotice('Link copied.');
                  }}
                >
                  Copy
                </button>
                <span className="eval-link-count">
                  {linkState.link.responses} response
                  {linkState.link.responses === 1 ? '' : 's'}
                </span>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!selectedWorkshop.concluded || createLink.isPending}
                onClick={() => createLink.mutate(selectedWorkshop.workshopId)}
              >
                {createLink.isPending ? 'Creating…' : 'Create evaluation link'}
              </button>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}

/** The public evaluation URL, built from the current origin. */
function publicUrl(slug: string): string {
  return `${window.location.origin}/evaluate/${slug}`;
}

/** Re-exported for the workshop picker's type, so callers do not import twice. */
export type { EvaluationTypeSummary, EvaluationWorkshopOption, EvaluationSummary };
