import { BridgeError, parseVersion } from '@electron-agent-bridge/core';

/** Whether a protocol version is at least `major.minor`. */
export function speaksAtLeast(version: string, major: number, minor: number): boolean {
  const parsed = parseVersion(version);
  return parsed !== undefined && (parsed.major > major || (parsed.major === major && parsed.minor >= minor));
}

/** Throw `UNSUPPORTED` when the app's bridge is older than the protocol `what` needs. */
export function needProtocol(version: string, major: number, minor: number, what: string): void {
  if (speaksAtLeast(version, major, minor)) return;
  throw new BridgeError(
    'UNSUPPORTED',
    `the app's bridge speaks protocol ${version}; ${what} need ${major}.${minor}`,
    {
      hint: 'Update @electron-agent-bridge/electron in the app.',
    },
  );
}
