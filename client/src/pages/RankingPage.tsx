import { type FormEvent, useEffect, useState } from "react";
import { ApiError, getRankingState, rankContacts, type Ranked, type Ranking, saveSelection, type User } from "../api";
import { unsavedPicks } from "../drafts";

const MAX_SELECTED = 50;
const PAGE = 50;
const statusLabels = { match: "Match", partial: "Partial", mismatch: "No match", unknown: "Unknown" };
const factorLabels = { role: "Role", similarity: "Similarity", skills: "Skills", company: "Company" };
const sorts = {
  score: (a: Ranked, b: Ranked) => (b.score ?? -1) - (a.score ?? -1),
  name: (a: Ranked, b: Ranked) => a.name.localeCompare(b.name),
  company: (a: Ranked, b: Ranked) => (a.company || "~").localeCompare(b.company || "~"),
};

type Props = { user: User; onSignedOut: () => void; dataVersion: number };

export default function RankingPage({ user, onSignedOut, dataVersion }: Props) {
  const [goal, setGoal] = useState("");
  const [ranking, setRanking] = useState<(Ranking & { version: number; goal: string }) | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [savedSelection, setSavedSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [sort, setSort] = useState<keyof typeof sorts>("score");
  const [shown, setShown] = useState(PAGE);

  const key = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b).join();
  const show = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onSignedOut();
    setError(err instanceof Error ? err.message : "Unexpected error");
  };

  useEffect(() => {
    getRankingState(user.id)
      .then((state) => {
        setGoal(state.goal);
        setSelected(new Set(unsavedPicks.get(user.id) ?? state.selected));
        setSavedSelection(key(state.selected));
        setReady(true);
      })
      .catch(show);
  }, []);

  const unsaved = ready && key(selected) !== savedSelection;
  useEffect(() => {
    if (!ready) return;
    if (!unsaved) {
      unsavedPicks.delete(user.id);
      return;
    }
    unsavedPicks.set(user.id, [...selected]);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [ready, unsaved, selected]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await rankContacts(user.id, goal);
      setRanking({ ...result, version: dataVersion, goal });
      setShown(PAGE);
      // Forget deleted contacts. A truncated list cannot tell deleted from unranked.
      if (!result.truncated) {
        const ids = new Set(result.results.map((r) => r.id));
        setSelected((current) => new Set([...current].filter((id) => ids.has(id))));
      }
    } catch (err) {
      show(err);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setError("");
    setSaving(true);
    try {
      const { selected: saved } = await saveSelection(user.id, [...selected]);
      setSelected(new Set(saved));
      setSavedSelection(key(saved));
    } catch (err) {
      show(err);
    } finally {
      setSaving(false);
    }
  }

  function toggle(id: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id) && next.size < MAX_SELECTED) next.add(id);
      return next;
    });
  }

  const term = search.trim().toLowerCase();
  const visible = (ranking?.results ?? [])
    .filter((r) => !term || `${r.name} ${r.company} ${r.role}`.toLowerCase().includes(term))
    .filter((r) => !role || r.families.includes(role))
    .filter((r) => minScore === 0 || (r.score ?? -1) >= minScore)
    .sort(sorts[sort]);
  const roles = [...new Set(ranking?.results.flatMap((r) => r.families) ?? [])].sort();
  const stale = ranking && (ranking.version !== dataVersion || ranking.goal !== goal);

  return (
    <>
      <form className="card goal" onSubmit={submit}>
        <label>
          Outreach goal
          <textarea
            rows={3}
            required
            minLength={10}
            maxLength={500}
            placeholder="Find software engineers and recruiters who could help me get a Summer 2027 internship."
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        <button type="submit" disabled={busy || !ready}>{busy ? "Ranking…" : "Rank my contacts"}</button>
      </form>

      <p role="status">{busy ? "Comparing your contacts. The first run takes longer." : ""}</p>
      {error && <p className="error" role="alert">{error}</p>}

      {ranking && (
        <section className="card stack">
          <h2>Ranked contacts</h2>
          {stale && <p className="error">Your goal, contacts or resume changed. Rank again to refresh.</p>}
          {ranking.warnings.map((warning) => <p key={warning}>{warning}</p>)}
          {ranking.results.length === 0 ? (
            <p>You have no contacts yet. Add or import some on the Contacts tab.</p>
          ) : (
            <>
              <p>
                <small>
                  Looking for: {ranking.intent.join(", ") || "no particular role"}. Scores compare your own contacts;
                  they are not a chance of getting a reply. If the roles are wrong, name job titles in your goal.
                </small>
              </p>
              <div className="grid">
                <label>Search<input value={search} onChange={(e) => setSearch(e.target.value)} /></label>
                <label>
                  Role
                  <select value={role} onChange={(e) => setRole(e.target.value)}>
                    <option value="">All</option>
                    {roles.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <label>
                  Minimum score
                  <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))}>
                    {[0, 40, 60, 75].map((n) => <option key={n} value={n}>{n || "Any"}</option>)}
                  </select>
                </label>
                <label>
                  Sort by
                  <select value={sort} onChange={(e) => setSort(e.target.value as keyof typeof sorts)}>
                    <option value="score">Score</option>
                    <option value="name">Name</option>
                    <option value="company">Company</option>
                  </select>
                </label>
              </div>
              <div className="actions">
                <button type="button" onClick={save} disabled={saving || key(selected) === savedSelection}>
                  {key(selected) === savedSelection ? "Selection saved" : "Save selection"} ({selected.size})
                </button>
                {selected.size > 0 && (
                  <button type="button" className="link" disabled={saving} onClick={() => setSelected(new Set())}>Clear selection</button>
                )}
              </div>
              {selected.size >= MAX_SELECTED && <p>You can select up to {MAX_SELECTED} contacts.</p>}
              {visible.length === 0 && <p>No contacts match these filters.</p>}
              <ul>
                {visible.slice(0, shown).map((r) => (
                  <li key={r.id} className="ranked">
                    <input type="checkbox" disabled={saving} checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} />
                    <div>
                      <strong>{r.name}</strong>
                      <span>{[r.role || "Role unknown", r.company || "Company unknown"].join(" · ")}</span>
                      <details>
                        <summary>Why this score</summary>
                        {r.factors.map((f) => (
                          <span key={f.factor}>
                            <b>{factorLabels[f.factor]}: {statusLabels[f.status]}.</b> {f.reason}
                          </span>
                        ))}
                      </details>
                    </div>
                    <strong className="score">{r.score ?? "Not enough info"}</strong>
                  </li>
                ))}
              </ul>
              {visible.length > shown && (
                <button type="button" className="link" onClick={() => setShown(shown + PAGE)}>Show more</button>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
