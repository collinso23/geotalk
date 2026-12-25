import type { AgentInfo } from '../types.ts';

/** The Agent field: the agents geotalk can run here. */
export function AgentPicker({ agents, value, onChange }: { agents: AgentInfo[]; value: string; onChange: (kind: AgentInfo['kind']) => void }) {
  return (
    <label>
      Agent
      <select value={value} onChange={(e) => onChange(e.target.value as AgentInfo['kind'])}>
        {agents.map((a) => (
          <option key={a.kind} value={a.kind} disabled={!a.available} title={a.version ? `${a.version}\n${a.path}` : undefined}>
            {a.available ? a.label : `${a.label} (not available)`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What these agents can do, why one isn't available, and what you should know about one that is. */
export function AgentNotes({ agents }: { agents: AgentInfo[] }) {
  return (
    <>
      <p className="hint">Claude Code and Codex can only talk here: no files, commands or web. They post by themselves and can keep private notes. You can read those; other agents can’t.</p>
      {agents.map((a) => [a.problem, a.warning].map((text, i) => text && <p key={`${a.kind} ${i}`} className={i === 0 ? 'error' : 'hint'}>{text}</p>))}
    </>
  );
}
