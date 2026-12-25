import { useId, useState } from 'react';
import type { AgentInfo } from '../types.ts';

// Can't be a real model name: the server only takes names that start with a letter or digit.
const OTHER = '__other';

/**
 * The Model field: a menu of the models the server found for this agent, plus
 * "Default" (blank: the CLI chooses) and "Other…" for typing an exact name.
 * Give it `key={kind}` so switching agents starts it fresh.
 */
export function ModelPicker({ agent, value, onChange }: { agent: AgentInfo | undefined; value: string; onChange: (model: string) => void }) {
  const models = agent?.models ?? [];
  const [other, setOther] = useState(value !== '' && !models.some((m) => m.id === value));
  const hintId = useId();

  if (agent?.kind === 'echo') {
    return (
      <label>
        Model
        <select disabled>
          <option>None (test agent)</option>
        </select>
      </label>
    );
  }

  const description = other ? '' : (models.find((m) => m.id === value)?.description ?? '');
  const refused = models.filter((m) => m.problem);
  return (
    <div className="model-pick">
      <label>
        Model
        <select
          value={other ? OTHER : value}
          aria-describedby={description ? hintId : undefined}
          onChange={(e) => {
            const v = e.target.value;
            setOther(v === OTHER);
            onChange(v === OTHER ? '' : v);
          }}
        >
          <option value="">Default</option>
          {models.map((m) => (
            <option key={m.id} value={m.id} disabled={m.problem !== undefined}>
              {m.problem ? `${m.label} (not available)` : m.label}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
        {description && (
          <span className="hint" id={hintId}>
            {description}
          </span>
        )}
      </label>
      {refused.map((m) => (
        <p key={m.id} className="hint">
          {m.problem}
        </p>
      ))}
      {other && (
        <label>
          <span>
            Model name <span className="hint">(exact; case matters)</span>
          </span>
          <input value={value} placeholder={models[0]?.id ?? 'model name'} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        </label>
      )}
    </div>
  );
}
