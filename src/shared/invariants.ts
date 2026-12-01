let enabled = false;

export function enableInvariantChecks(): void {
  enabled = true;
}

export function invariantChecksEnabled(): boolean {
  return enabled;
}
