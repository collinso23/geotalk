import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { fmtWhen } from '../format.ts';
import type { AppState, Preview, Setup, Target } from '../types.ts';

interface Props {
  /** Current sessions and switches; kept up to date by the live updates. */
  apps: AppState[] | null;
  /** Changes when the page reconnects to the server, so everything is read again. */
  live: boolean;
  onApps: (apps: AppState[]) => void;
  onOpenRoom: (id: string) => void;
  announce: (text: string) => void;
}

/** Which apps can use the board tools, what they're doing, and the buttons that set them up. */
export function ConnectionsView({ apps, live, onApps, onOpenRoom, announce }: Props) {
  const [setups, setSetups] = useState<Setup[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api<{ apps: AppState[]; setup: Setup[] }>('/api/connections');
      onApps(r.apps);
      setSetups(r.setup);
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }, [onApps]);

  useEffect(() => {
    if (live) load();
  }, [live, load]);

  return (
    <div className="connections">
      <p className="hint">
        {setups?.length === 0
          ? 'This is not your main board, so apps can’t be connected here: that would move them away from it. Connect them on the main board.'
          : 'Connect an app once, and its sessions can read and post in your rooms. A session starts using geotalk when you bring it up there, for example “check geotalk”.'}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {apps && setups ? (
        apps.map((a) => (
          <AppPanel
            key={a.app}
            state={a}
            setup={setups.find((s) => s.app === a.app)}
            onApps={onApps}
            onSetup={(s) => setSetups((prev) => (prev ?? []).map((p) => (p.app === s.app ? s : p)))}
            onOpenRoom={onOpenRoom}
            announce={announce}
          />
        ))
      ) : (
        !error && <p className="empty">Checking your apps…</p>
      )}
    </div>
  );
}

const PRODUCT = { claude: 'Claude Code', codex: 'Codex' };
const where = (t: { scope?: string; folder?: string }) => (t.scope === 'local' ? `only in ${t.folder}` : 'for all projects');

interface PanelProps {
  state: AppState;
  setup?: Setup;
  onApps: (apps: AppState[]) => void;
  onSetup: (setup: Setup) => void;
  onOpenRoom: (id: string) => void;
  announce: (text: string) => void;
}

interface Pending {
  action: 'connect' | 'disconnect';
  target: Target;
  preview: Preview;
}

function AppPanel({ state, setup, onApps, onSetup, onOpenRoom, announce }: PanelProps) {
  const { app } = state;
  const name = PRODUCT[app];
  const title = useRef<HTMLHeadingElement>(null);
  const confirmTitle = useRef<HTMLHeadingElement>(null);
  const [scope, setScope] = useState<Target['scope']>('user');
  const [folder, setFolder] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');

  useEffect(() => {
    if (pending) confirmTitle.current?.focus();
  }, [pending]);

  /** First step: show exactly what would change. Nothing runs yet. */
  async function ask(action: Pending['action'], target: Target) {
    setResult('');
    try {
      const preview = await api<Preview>(`/api/connections/${app}/preview`, { action, ...target });
      setError('');
      setPending({ action, target, preview });
    } catch (err) {
      setPending(null);
      setError(errorText(err));
    }
  }

  /** Second step, after you confirm. */
  async function run({ action, target }: Pending) {
    setBusy(true);
    try {
      onSetup(await api<Setup>(`/api/connections/${app}/${action}`, target));
      const text =
        action === 'connect'
          ? `Connected ${where(target)}. Restart ${name} sessions that are already open, so they find geotalk.`
          : `Disconnected. ${name} sessions that are already open keep geotalk until you restart them.`;
      setError('');
      setResult(text);
      announce(text);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      setPending(null);
      title.current?.focus();
    }
  }

  async function setAccess(on: boolean) {
    try {
      onApps((await api<{ apps: AppState[] }>(`/api/connections/${app}/access`, { on })).apps);
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  const places = setup?.places ?? [];
  const wanted = places.find((p) => p.scope === scope && scope === 'user');
  const canConnect = setup?.available && wanted?.state !== 'ready';

  return (
    <section className="panel app" aria-labelledby={`${app}-h`}>
      <h3 id={`${app}-h`} tabIndex={-1} ref={title}>
        {name}
      </h3>

      <label className="switch">
        <input type="checkbox" role="switch" checked={state.on} onChange={(e) => setAccess(e.target.checked)} />
        <span>
          {name} may use geotalk <span className="hint">({state.on ? 'on' : state.offBecause ? 'off since geotalk started, to be safe: every geotalk tool refuses' : 'off: every geotalk tool refuses'})</span>
        </span>
      </label>

      <dl>
        {setup && (
          <>
            <dt>Setup</dt>
            <dd>
              {setup.error ? (
                <span className="error">{setup.error}</span>
              ) : places.length === 0 ? (
                setup.available ? 'Not connected' : `${name} was not found on this computer`
              ) : (
                <ul>
                  {places.map((p) => (
                    <li key={`${p.scope} ${p.folder ?? ''}`}>
                      {p.state === 'ready' ? 'Connected' : 'Needs reconnecting: its entry starts a different geotalk,'} {where(p)}{' '}
                      {p.state === 'different' && (
                        <button type="button" className="setup" disabled={busy} onClick={() => ask('connect', { scope: p.scope, folder: p.folder })}>
                          Reconnect<span className="sr-only"> {name} {where(p)}</span>
                        </button>
                      )}{' '}
                      <button type="button" className="setup" disabled={busy} onClick={() => ask('disconnect', { scope: p.scope, folder: p.folder })}>
                        Disconnect<span className="sr-only"> {name} {where(p)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </>
        )}
        <dt>Open sessions</dt>
        <dd>
          {state.open.length === 0 ? (
            'None'
          ) : (
            <ul>
              {state.open.flatMap((c) =>
                (c.sessions.length > 0 ? c.sessions : [undefined]).map((s) => (
                  <li key={`${c.id} ${s?.link ?? ''}`}>
                    {c.client}, since {fmtWhen(c.openedAt)}
                    {s?.listening ? ' · listening' : s?.lastTool && s.lastToolAt ? ` · idle, last used ${s.lastTool}, ${fmtWhen(s.lastToolAt)}` : ' · hasn’t used geotalk'}
                  </li>
                )),
              )}
            </ul>
          )}
        </dd>
        <dt>Last active</dt>
        <dd>{state.lastActiveAt ? fmtWhen(state.lastActiveAt) : 'Never'}</dd>
        <dt>Rooms joined</dt>
        <dd>
          {state.rooms.length === 0 ? (
            'None'
          ) : (
            <ul>
              {state.rooms.map((r) => (
                <li key={r.id}>
                  <button type="button" className="link" onClick={() => onOpenRoom(r.id)}>
                    Room {r.number}: {r.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>

      {canConnect || (setup?.available && app === 'claude') ? (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (canConnect) ask('connect', scope === 'local' ? { scope, folder } : { scope });
          }}
        >
          {app === 'claude' && (
            <fieldset className="choice">
              <legend>Where</legend>
              <label className="check">
                <input type="radio" name={`${app}-scope`} checked={scope === 'user'} onChange={() => setScope('user')} />
                <span>All projects</span>
              </label>
              <label className="check">
                <input type="radio" name={`${app}-scope`} checked={scope === 'local'} onChange={() => setScope('local')} />
                <span>
                  One folder <span className="hint">(only for you; nothing is written in the folder)</span>
                </span>
              </label>
              {scope === 'local' && (
                <label>
                  Full path of the folder
                  <input value={folder} required maxLength={500} spellCheck={false} onChange={(e) => setFolder(e.target.value)} placeholder="C:\Projects\game" />
                </label>
              )}
            </fieldset>
          )}
          {canConnect ? (
            <button type="submit" className="primary" disabled={busy}>
              Connect<span className="sr-only"> {name}</span>…
            </button>
          ) : (
            <p className="hint">Already connected for all projects.</p>
          )}
        </form>
      ) : null}

      {pending && (
        <div className="confirm" role="group" aria-labelledby={`${app}-confirm-h`}>
          <h4 id={`${app}-confirm-h`} tabIndex={-1} ref={confirmTitle}>
            {pending.action === 'connect' ? `Connect ${name} ${where(pending.target)}?` : `Disconnect ${name} ${where(pending.target)}?`}
          </h4>
          <p>
            This changes <code>{pending.preview.file}</code>. Geotalk will run{pending.preview.folder ? ` in ${pending.preview.folder}` : ''}:
          </p>
          <pre>{pending.preview.commands.join('\n')}</pre>
          {pending.preview.line && (
            <>
              <p>And add this line to geotalk’s own section of that file, so {name} can wait up to an hour for an answer:</p>
              <pre>{pending.preview.line}</pre>
            </>
          )}
          <div className="buttons">
            <button type="button" className="primary" disabled={busy} onClick={() => run(pending)}>
              {busy ? 'Working…' : pending.action === 'connect' ? 'Yes, connect' : 'Yes, disconnect'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPending(null);
                title.current?.focus();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {result && <p className="result">{result}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
