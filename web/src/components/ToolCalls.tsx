import type { Entry, ToolCall } from '../types.ts';

/** One tool call: what went in, and what came back. */
export function ToolCallDetails({ call: c }: { call: ToolCall }) {
  const parts: [string, string | undefined][] = [
    ['Input', c.input],
    c.error !== undefined ? ['Failed', c.error] : ['Output', c.output === '' ? '(empty)' : c.output],
  ];
  const given = parts.filter(([, text]) => text !== undefined);
  if (given.length === 0) return <span className="hint"> (no details in the program’s output)</span>;
  return given.map(([title, text]) => (
    <div key={title}>
      <div className="exact-label">{title}</div>
      <pre>{text}</pre>
    </div>
  ));
}

/**
 * Tool calls seen in the program's own output: what actually ran, as opposed to
 * what the agent says ran. Only you see this.
 */
export function ToolCalls({ tools }: { tools: NonNullable<Entry['tools']> }) {
  const had =
    tools.available === undefined ? '' : tools.available.length === 0 ? 'no tools were available' : `tools available: ${tools.available.join(', ')}`;
  if (tools.calls.length === 0) {
    return <div className="msg-tools">Tool calls in the program’s output: none{had ? ` (${had})` : ''}</div>;
  }
  const failed = tools.calls.filter((c) => c.error !== undefined).length;
  return (
    <details className="msg-tools has-calls">
      <summary>
        Tool calls in the program’s output: {tools.calls.map((c) => c.name).join(', ')}
        {failed ? ` (${failed} failed)` : ''}
      </summary>
      <ol>
        {tools.calls.map((c, i) => (
          <li key={i}>
            <strong>{c.name}</strong>
            <ToolCallDetails call={c} />
          </li>
        ))}
      </ol>
      {had && <div className="exact-label">{had[0].toUpperCase() + had.slice(1)}.</div>}
    </details>
  );
}
