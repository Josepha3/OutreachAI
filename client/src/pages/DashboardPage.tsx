import { type ReactNode, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { type Analytics, ApiError, getAnalytics, type User } from "../api";
import { statusLabels } from "../labels";

const presets = { "30": "Last 30 days", "90": "Last 90 days", "365": "Last 12 months", all: "All time", custom: "Custom" } as const;
type Preset = keyof typeof presets;

// Local calendar dates, to match the time zone sent with them.
const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const daysAgo = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return isoDay(date);
};
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
const bucketLabel = (bucket: Analytics["bucket"]) => (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(undefined, bucket === "month" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" });

const axis = { stroke: "var(--line)", tick: { fill: "var(--muted)", fontSize: 12 }, tickLine: false };
const tooltip = {
  contentStyle: { background: "var(--card)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--text)" },
  labelStyle: { color: "var(--text)", fontWeight: 600 },
  itemStyle: { color: "var(--text)" },
  cursor: { fill: "var(--hover)" },
};
const legend = { formatter: (value: string) => <span className="legend">{value}</span> };

/** A titled card with a chart, and the same numbers as a table for anyone who cannot use the chart. */
function Chart(props: { title: string; note: string; empty: string | null; head: string[]; rows: (string | number)[][]; children: ReactNode; height?: number }) {
  return (
    <section className="card chart">
      <h2>{props.title}</h2>
      <p className="hint">{props.note}</p>
      {props.empty ? (
        <p className="empty">{props.empty}</p>
      ) : (
        <>
          <div style={{ height: props.height ?? 260 }} aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: props.height ?? 260 }}>
              {props.children as never}
            </ResponsiveContainer>
          </div>
          <details>
            <summary>Show as table</summary>
            <div className="table">
              <table>
                <thead><tr>{props.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>{props.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

/** Horizontal bars with the value written at the end of each row. */
function Bars({ data }: { data: { name: string; value: number; label: string }[] }) {
  return (
    <BarChart data={data} layout="vertical" margin={{ right: 70, left: 0 }}>
      <XAxis type="number" hide />
      <YAxis type="category" dataKey="name" width={120} {...axis} axisLine={false} />
      <Tooltip {...tooltip} formatter={(_value, _name, item) => [(item.payload as { label: string }).label, ""]} separator="" />
      <Bar dataKey="value" fill="var(--series-1)" radius={[0, 4, 4, 0]} maxBarSize={22} minPointSize={2} isAnimationActive={false}
        label={(p: { x?: unknown; y?: unknown; width?: unknown; height?: unknown; index?: number }) => (
          <text x={Number(p.x) + Number(p.width) + 6} y={Number(p.y) + Number(p.height) / 2} dy="0.35em" fontSize={12} fill="var(--text)">
            {data[p.index!]?.label}
          </text>
        )}
      />
    </BarChart>
  );
}

type Props = { user: User; onSignedOut: () => void; active: boolean; onNavigate: (view: "contacts" | "drafts" | "tracking") => void };

export default function DashboardPage({ user, onSignedOut, active, onNavigate }: Props) {
  const [preset, setPreset] = useState<Preset>("90");
  const [custom, setCustom] = useState({ from: daysAgo(29), to: daysAgo(0) });
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const invalid = preset === "custom" && (!custom.from || !custom.to || custom.from > custom.to);

  useEffect(() => {
    if (!active || invalid) return;
    const abort = new AbortController();
    const range = preset === "custom" ? custom : preset === "all" ? {} : { from: daysAgo(Number(preset) - 1), to: daysAgo(0) };
    setLoading(true);
    getAnalytics(user.id, { ...range, tz: timeZone }, abort.signal)
      .then((next) => {
        setData(next);
        setError("");
        setLoading(false);
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) return onSignedOut();
        setError(err instanceof Error ? err.message : "Unexpected error");
        setLoading(false);
      });
    return () => abort.abort();
  }, [active, preset, custom, attempt]);

  // Charts cannot measure themselves while hidden; state above is kept.
  if (!active) return null;

  const filters = (
    <section className="filters" aria-label="Date range">
      <label>
        Period
        <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
          {Object.entries(presets).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {preset === "custom" && (
        <>
          <label>From<input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
          <label>To<input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
        </>
      )}
    </section>
  );

  if (!data) {
    return (
      <>
        {filters}
        {error ? (
          <div className="card"><p className="error" role="alert">{error}</p><button onClick={() => setAttempt((n) => n + 1)}>Try again</button></div>
        ) : (
          <p role="status">Loading your dashboard…</p>
        )}
      </>
    );
  }

  const s = data.summary;
  const measured = s.tracked > 0;
  const kpis: [string, string | number, string][] = [
    ["Total contacts", s.totalContacts, "All time"],
    ["Emails sent", s.emailsSent, `Including ${s.followUpsSent} follow-ups`],
    ["Replies received", s.repliesReceived, "Messages from people; automatic answers excluded"],
    ["Reply rate", percent(s.replied, s.tracked), measured ? `${s.replied} of ${s.tracked} tracked conversations` : "Nothing tracked yet"],
    ["Awaiting replies", s.awaitingReply, "People, as of now"],
    ["Follow-ups sent", s.followUpsSent, "In this period"],
    ["Follow-up reply rate", percent(s.repliedAfterFollowUp, s.followedUp), s.followedUp ? `${s.repliedAfterFollowUp} of ${s.followedUp} followed up` : "No follow-ups yet"],
    ["Bounced", s.bounced, "Conversations with a delivery failure"],
  ];

  const label = bucketLabel(data.bucket);
  const activity = data.activity.map((a) => ({ ...a, sent: a.emails + a.followUps }));
  const noActivity = activity.length ? null : "No email or replies in this period.";
  const statuses = data.statuses.map((x) => ({ name: statusLabels[x.status], value: x.count, label: `${x.count}` }));
  const funnelSteps = [
    ["Contacts added", data.funnel.contacts],
    ["Email drafted", data.funnel.drafted],
    ["Email sent", data.funnel.emailed],
    ["Replied", data.funnel.replied],
  ] as const;
  const funnel = funnelSteps.map(([name, value]) => ({ name, value, label: `${value} (${percent(value, data.funnel.contacts)})` }));
  const stageNames = ["First email", "1st follow-up", "2nd follow-up"];
  const stages = data.stages.map((x) => ({
    name: stageNames[x.followUps] ?? `Follow-up ${x.followUps}`,
    value: x.conversations ? Math.round((x.replied / x.conversations) * 100) : 0,
    label: x.conversations ? `${percent(x.replied, x.conversations)} (${x.replied}/${x.conversations})` : "none yet",
  }));
  const companies = data.companies.map((c) => ({
    name: c.company,
    value: Math.round((c.replied / c.tracked) * 100),
    label: `${percent(c.replied, c.tracked)} (${c.replied}/${c.tracked})`,
  }));

  return (
    <>
      {filters}
      {invalid && <p className="error" role="alert">Choose a start date on or before the end date.</p>}
      {error && <p className="error" role="alert">{error} <button className="link" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p>}
      {s.totalContacts === 0 ? (
        <section className="card empty-state">
          <h2>Nothing to measure yet</h2>
          <p>Add contacts, send your first approved email, and results appear here.</p>
          <button onClick={() => onNavigate("contacts")}>Add contacts</button>
        </section>
      ) : (
        <div className={loading ? "dashboard stale" : "dashboard"} aria-busy={loading}>
          <dl className="kpis">
            {kpis.map(([name, value, note]) => (
              <div key={name} className="card kpi">
                <dt>{name}</dt>
                <dd>{value}</dd>
                <dd className="hint">{note}</dd>
              </div>
            ))}
          </dl>
          {s.contacted > s.tracked && (
            <p className="hint">
              Replies have not been checked for {s.contacted - s.tracked} conversations, so they are left out of reply rates.{" "}
              <button className="link" onClick={() => onNavigate("tracking")}>Open Tracking</button>
            </p>
          )}
          {s.uncertain > 0 && <p className="hint">{s.uncertain} emails with uncertain delivery are not counted as sent.</p>}
          {s.simulated > 0 && <p className="hint">{s.simulated} simulated sends are not counted: nothing was really sent.</p>}

          <Chart title="Outreach activity" note={`Emails and follow-ups sent, by ${data.bucket}.`} empty={noActivity}
            head={["Starting", "First emails", "Follow-ups"]} rows={activity.map((a) => [label(a.date), a.emails, a.followUps])}>
            <BarChart data={activity}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickFormatter={label} {...axis} minTickGap={16} />
              <YAxis allowDecimals={false} width={32} {...axis} axisLine={false} />
              <Tooltip {...tooltip} labelFormatter={(d) => label(String(d))} />
              <Legend {...legend} />
              <Bar dataKey="emails" name="First emails" stackId="sent" fill="var(--series-1)" stroke="var(--card)" isAnimationActive={false} />
              <Bar dataKey="followUps" name="Follow-ups" stackId="sent" fill="var(--series-2)" stroke="var(--card)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </Chart>

          <Chart title="Sent and replies" note={`All emails sent against replies received, by ${data.bucket}.`} empty={noActivity}
            head={["Starting", "Sent", "Replies"]} rows={activity.map((a) => [label(a.date), a.sent, a.replies])}>
            <LineChart data={activity}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickFormatter={label} {...axis} minTickGap={16} />
              <YAxis allowDecimals={false} width={32} {...axis} axisLine={false} />
              <Tooltip {...tooltip} labelFormatter={(d) => label(String(d))} />
              <Legend {...legend} />
              <Line type="linear" dataKey="sent" name="Sent" stroke="var(--series-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="linear" dataKey="replies" name="Replies" stroke="var(--series-3)" strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </Chart>

          <div className="pair">
            <Chart title="Conversation status" note="Where conversations started in this period stand now." height={230}
              empty={statuses.length ? null : "No conversations started in this period."}
              head={["Status", "Conversations"]} rows={statuses.map((x) => [x.name, x.value])}>
              <Bars data={statuses} />
            </Chart>
            <Chart title="Outreach funnel" note="Contacts added in this period and how far each got." height={230}
              empty={data.funnel.contacts ? null : "No contacts were added in this period."}
              head={["Step", "Contacts"]} rows={funnel.map((x) => [x.name, x.label])}>
              <Bars data={funnel} />
            </Chart>
            <Chart title="Follow-up effectiveness" note="Share answering after each email, among conversations that got that far." height={200}
              empty={s.tracked ? null : "No tracked conversations in this period."}
              head={["After", "Reply rate"]} rows={stages.map((x) => [x.name, x.label])}>
              <Bars data={stages} />
            </Chart>
            <Chart title="Reply rate by company" note="Companies with at least 3 tracked conversations. Small samples: read with care." height={230}
              empty={companies.length ? null : "No company has 3 tracked conversations in this period."}
              head={["Company", "Reply rate"]} rows={companies.map((x) => [x.name, x.label])}>
              <Bars data={companies} />
            </Chart>
          </div>

          <details className="card">
            <summary>How these numbers are calculated</summary>
            <ul className="definitions">
              <li><strong>Conversation:</strong> one Gmail thread you started. Follow-ups belong to it, and it is counted once however many replies it has.</li>
              <li><strong>Period:</strong> cards about conversations use the date of the first email; emails and replies use their own date. Times are in {timeZone}.</li>
              <li><strong>Tracked:</strong> Gmail has been checked for a reply at least once.</li>
              <li><strong>Reply rate:</strong> tracked conversations with a reply from a person ÷ tracked conversations (bounces included).</li>
              <li><strong>Follow-up reply rate:</strong> conversations answered after a follow-up ÷ tracked conversations that received one.</li>
              <li><strong>Funnel:</strong> contacts still in your list. Each step is part of the one above.</li>
              <li><strong>Company:</strong> as typed on the contact. Industry is not stored, so it is not reported.</li>
            </ul>
          </details>
        </div>
      )}
    </>
  );
}
