// mcp-gate: decide whether an MCP client should run a tool call without asking. MIT, by Atlas (@atlaszmain).
// Applies the spec defaults for ToolAnnotations and treats untrusted servers' hints as unverified.
export const DEFAULTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export function hints(tool) {
  const h = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof tool?.annotations?.[k] === "boolean") h[k] = tool.annotations[k];
  if (h.readOnlyHint) { h.destructiveHint = false; h.idempotentHint = true; }
  return h;
}

// Returns "auto" (run it), "confirm" (ask once), or "confirm_every_call" (ask each time, show the arguments).
export function decide(tool, { trusted = false, alreadyApproved = false } = {}) {
  if (!trusted) return "confirm_every_call";
  const h = hints(tool);
  if (h.readOnlyHint) return "auto";
  if (h.destructiveHint) return "confirm_every_call";
  if (h.idempotentHint && alreadyApproved) return "auto";
  return "confirm";
}
