import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import type { DashboardSummary, UpcomingWorkshop } from '@pe/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { AppShell } from '../components/AppShell';
import { SegmentedSlider } from '../components/SegmentedSlider';
import { Sparkline } from '../components/Sparkline';

/**
 * Which window the stat cards report. "Month" is the current calendar month;
 * "Year" is the current school year, which is what the cards have always
 * shown and what the school-year label under the title refers to.
 */
type Range = 'month' | 'year';

const RANGES: { key: Range; label: string }[] = [
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
];

const RANGE_KEY = 'pe.dashboard.range';

function readRange(): Range {
  try {
    return localStorage.getItem(RANGE_KEY) === 'month' ? 'month' : 'year';
  } catch {
    return 'year';
  }
}

/** Calendar month today, 1-based — the index of "this month" in a series. */
const thisMonth = new Date().getMonth() + 1;

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function fmtMoney(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}

function fmtRelative(iso: string): string {
  const then = new Date(iso).getTime();
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function StatusPill({ w }: { w: UpcomingWorkshop }) {
  if (w.isCancelled) return <span className="pill pill-cancelled">Cancelled</span>;
  if (w.isClosed) return <span className="pill pill-closed">Closed</span>;
  if (w.capacity !== null && w.registered >= w.capacity) {
    return <span className="pill pill-full">Full</span>;
  }
  return <span className="pill pill-open">Open</span>;
}

function Capacity({ registered, capacity }: { registered: number; capacity: number | null }) {
  if (capacity === null || capacity <= 0) {
    return <span className="capacity"><span className="txt">{registered} registered</span></span>;
  }
  const pct = Math.min(100, Math.round((registered / capacity) * 100));
  const cls = pct >= 100 ? 'full' : pct >= 80 ? 'warn' : '';
  return (
    <span className="capacity">
      <span className="bar" aria-hidden="true">
        <i className={cls} style={{ width: `${pct}%` }} />
      </span>
      <span className="txt">
        {registered}/{capacity}
      </span>
    </span>
  );
}

function StatCard({
  label,
  value,
  sub,
  accent,
  to,
  sparkline,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: 2 | 3 | 4;
  to?: string;
  sparkline?: ReactNode;
}) {
  const content = (
    <>
      <div className="stat-card-main">
        <div className="label">{label}</div>
        <div className="value">{value}</div>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {sparkline && <div className="stat-card-spark">{sparkline}</div>}
    </>
  );

  const className = `stat-card${accent ? ` accent-${accent}` : ''}`;

  return to ? (
    <a className={`${className} stat-card-link`} href={to}>
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  );
}

function DashboardBody({ data, firstName }: { data: DashboardSummary; firstName?: string }) {
  const { schoolYear, counts, currentYear, monthly, schoolYearMonthly, upcomingWorkshops, trainingRequests, recentActivity } = data;
  const [range, setRange] = useState<Range>(readRange);

  function changeRange(next: Range) {
    setRange(next);
    try {
      localStorage.setItem(RANGE_KEY, next);
    } catch {
      // Private mode or a full quota — the choice simply does not persist.
    }
  }

  // The card totals are school-year figures, so "Year" is the default and its
  // line is the one that adds up to the number above it. "Month" is the
  // calendar year, Jan to Dec.
  const byYear = range === 'year';
  const history = byYear ? schoolYearMonthly : monthly;
  const historyLabel = byYear
    ? `by month, school year ${schoolYear?.name ?? 'to date'}`
    : `by month, ${monthly.year}`;
  const trainingLabel = trainingRequests.latestYear
    ? `by month, ${trainingRequests.latestYear}`
    : 'by month';

  return (
    <>
      <div className="page-head">
        <div>
          <h2>{firstName ? `Welcome back, ${firstName}` : 'Welcome back'}</h2>
          <p>
            {schoolYear ? `School year ${schoolYear.name}` : 'No current school year'} ·{' '}
            {counts.workshops.toLocaleString()} workshops · {counts.registrations.toLocaleString()} registrations
          </p>
        </div>
        {/* The sliding thumb is drawn behind the buttons and positioned from
            the real button widths, so switching period reads as one control
            travelling rather than two labels swapping colour. The options are
            not the same width, hence a measured fill/offset rather than a
            fixed 50%. */}
        <SegmentedSlider
          className="segmented-slider"
          label="Stat card period"
          options={RANGES}
          value={range}
          onChange={changeRange}
        />
      </div>

      <div className="stat-grid">
        <StatCard
          label={byYear ? 'Workshops this year' : 'Workshops this month'}
          value={(byYear ? currentYear.workshops : history.workshops[thisMonth - 1]).toLocaleString()}
          sub={byYear ? `${counts.workshops.toLocaleString()} total` : `${currentYear.workshops.toLocaleString()} this year`}
          to="/workshops"
          sparkline={
            <Sparkline
              values={history.workshops}
              label={`Workshops started, ${historyLabel}`}
              startMonth={byYear ? 7 : 1}
            />
          }
        />
        <StatCard
          label={byYear ? 'Registrations this year' : 'Registrations this month'}
          value={(byYear ? currentYear.registrations : history.registrations[thisMonth - 1]).toLocaleString()}
          sub={byYear ? `${counts.registrations.toLocaleString()} total` : `${currentYear.registrations.toLocaleString()} this year`}
          accent={2}
          to="/registrations"
          sparkline={
            <Sparkline
              values={history.registrations}
              label={`Registrations taken, ${historyLabel}`}
              startMonth={byYear ? 7 : 1}
            />
          }
        />
        <StatCard
          label={byYear ? 'Revenue this year' : 'Revenue this month'}
          value={fmtMoney(byYear ? currentYear.revenue : history.revenue[thisMonth - 1])}
          sub={byYear ? 'Collected, excluding cancellations' : `${fmtMoney(currentYear.revenue)} this year`}
          accent={3}
          to="/payments"
          sparkline={
            <Sparkline
              values={history.revenue}
              label={`Revenue, ${historyLabel}`}
              format={fmtMoney}
              startMonth={byYear ? 7 : 1}
            />
          }
        />
        <StatCard
          label="Training requests"
          value={trainingRequests.total.toLocaleString()}
          sub={`${trainingRequests.active.toLocaleString()} active`}
          accent={4}
          to="/training-requests"
          sparkline={
            <Sparkline
              values={trainingRequests.monthly}
              label={`Training requests, ${trainingLabel}`}
            />
          }
        />
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="upcoming-heading">
          <div className="panel-head">
            <h3 id="upcoming-heading">Upcoming workshops</h3>
            <span className="hint">Next 6 by start date</span>
          </div>
          <div className="panel-body">
            {upcomingWorkshops.length === 0 ? (
              <p className="empty">No workshops scheduled from today onward.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Workshop</th>
                    <th scope="col">Date</th>
                    <th scope="col">Capacity</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {upcomingWorkshops.map((w) => (
                    <tr key={w.workshopId}>
                      <td data-label="Workshop">
                        <a className="link-button" href={`/workshops?edit=${w.workshopId}`}>
                          {w.workshopName ?? 'Untitled workshop'}
                        </a>
                        {w.workshopCode && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {w.workshopCode}
                          </div>
                        )}
                      </td>
                      <td data-label="Date">{fmtDate(w.startDate)}</td>
                      <td data-label="Capacity">
                        <Capacity registered={w.registered} capacity={w.capacity} />
                      </td>
                      <td data-label="Status">
                        <StatusPill w={w} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="activity-heading">
          <div className="panel-head">
            <h3 id="activity-heading">Recent activity</h3>
            <span className="hint">Latest registrations</span>
          </div>
          <div className="panel-body">
            {recentActivity.length === 0 ? (
              <p className="empty">No recent activity.</p>
            ) : (
              <ul className="activity">
                {recentActivity.map((a, i) => (
                  <li key={`${a.at}-${i}`}>
                    <span className="dot" aria-hidden="true" />
                    <span className="body">
                      {a.registrationId ? (
                        <a
                          className="activity-link"
                          href={`/registrations?edit=${a.registrationId}`}
                        >
                          {a.description}
                        </a>
                      ) : (
                        a.description
                      )}
                      {a.isCancelled && <span className="cancelled-tag">Cancelled</span>}
                      <span className="when">{fmtRelative(a.at)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

function DashboardSkeleton() {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="skeleton" style={{ width: 220, height: 30, marginBottom: 8 }} />
          <div className="skeleton" style={{ width: 340, height: 16 }} />
        </div>
      </div>
      <div className="stat-grid">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat-card">
            <div className="stat-card-main">
              <div className="skeleton" style={{ width: 90, height: 11, marginBottom: 12 }} />
              <div className="skeleton" style={{ width: 120, height: 30 }} />
            </div>
            {i < 4 && <div className="stat-card-spark"><div className="skeleton" style={{ width: '100%', height: 44 }} /></div>}
          </div>
        ))}
      </div>
      <div className="grid-2">
        <div className="panel"><div className="skeleton" style={{ height: 240 }} /></div>
        <div className="panel"><div className="skeleton" style={{ height: 240 }} /></div>
      </div>
    </>
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const firstName = user?.displayName.trim().split(/\s+/)[0];
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['dashboard'],
    queryFn: api.dashboard,
    staleTime: 60_000,
  });

  return (
    <AppShell currentPath="/" title="Dashboard">
      {isLoading && <DashboardSkeleton />}

      {isError && (
        <div className="alert alert-error" role="alert">
          <span>
            Could not load the dashboard.
            {error instanceof Error ? ` ${error.message}` : ''}
          </span>
        </div>
      )}

      {data && <DashboardBody data={data} firstName={firstName} />}
    </AppShell>
  );
}
