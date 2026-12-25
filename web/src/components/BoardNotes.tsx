import { useState } from 'react';
import { api, errorText } from '../api.ts';
import type { AppState, LogProblem } from '../types.ts';

const PRODUCT = { claude: 'Claude Code', codex: 'Codex' };

/** What you should know wherever you are on the page: apps geotalk switched off itself, and a log it can't write. */
export function BoardNotes({ apps, problem, onApps }: { apps: AppState[]; problem: LogProblem; onApps: (apps: AppState[]) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const off = apps.filter((a) => !a.on && a.offBecause);
  if (!problem && off.length === 0) return null;
  const names = off.map((a) => PRODUCT[a.app]).join(' and ');

  async function switchOn() {
    if (busy) return;
    setBusy(true);
    try {
      for (const { app } of off) onApps((await api<{ apps: AppState[] }>(`/api/connections/${app}/access`, { on: true })).apps);
      setError('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="board-notes" role="status">
      {problem && (
        <p>
          <strong>Geotalk can’t write its connections log.</strong> Until it can, it refuses every call from Claude Code and Codex. It tries again every 10 seconds.{' '}
          <span className="hint">({problem.reason})</span>
        </p>
      )}
      {off.length > 0 && (
        <p>
          <strong>{names} can’t use geotalk now.</strong>{' '}
          {off[0].offBecause === 'unclean stop'
            ? 'Geotalk didn’t stop cleanly last time, so it may have missed that you switched an app off.'
            : 'Geotalk couldn’t save that it started. You can switch them on once it can write again.'}{' '}
          <button type="button" aria-disabled={busy} onClick={switchOn}>
            Switch {names} on
          </button>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
