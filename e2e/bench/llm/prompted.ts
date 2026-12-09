/**
 * Tools offered in the prompt, for models served without native function calling: the model replies
 * with one JSON object naming a tool, or with plain text when it is done. One call per turn.
 */
import type { ToolCall, ToolSpec } from './model.js';

export function promptedSystem(system: string, tools: readonly ToolSpec[]): string {
  const listed = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input: tool.input_schema,
  }));
  return (
    `${system}\n\nTools:\n${JSON.stringify(listed)}\n\n` +
    'To use a tool, reply with only a JSON object and nothing else: {"tool": "<name>", "input": {...}}. ' +
    'You will get its result in the next message. When the task is done, reply in plain text.'
  );
}

/** The tool call in a prompted reply, if it is one: the first JSON object in it that names a tool. */
export function parsePrompted(text: string, id: string): ToolCall | undefined {
  const cleaned = text.replace(/```(?:json)?/g, '');
  // Prose or a thinking block may hold other braces first: try each object in turn.
  for (let start = cleaned.indexOf('{'); start >= 0; start = cleaned.indexOf('{', start + 1)) {
    const call = toolCall(objectAt(cleaned, start), id);
    if (call !== undefined) return call;
  }
  return undefined;
}

function toolCall(json: string | undefined, id: string): ToolCall | undefined {
  if (json === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object') return undefined;
  const { tool, input } = parsed as { tool?: unknown; input?: unknown };
  if (typeof tool !== 'string') return undefined;
  const valid = input !== null && typeof input === 'object' && !Array.isArray(input);
  return {
    id,
    name: tool,
    input: valid ? (input as Record<string, unknown>) : {},
    ...(valid || input === undefined ? {} : { invalid: '"input" must be a JSON object' }),
  };
}

/** How a call is shown back to the model in its own turn. */
export function renderPromptedCall(call: ToolCall): string {
  return JSON.stringify({ tool: call.name, input: call.input });
}

export function renderPromptedResult(name: string, text: string): string {
  return `Result of ${name}:\n${text}`;
}

/** The balanced {...} starting at `start`, minding strings. */
function objectAt(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return text.slice(start, index + 1);
  }
  return undefined;
}
