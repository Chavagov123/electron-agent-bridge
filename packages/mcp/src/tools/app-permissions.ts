import {
  BridgeError,
  PERMISSION_DECISIONS,
  type PermissionDecision,
  type PermissionRequest,
} from '@electron-agent-bridge/core';

import { untrusted } from '../render/text.js';
import { needProtocol } from './speaks.js';
import type { SessionManager } from '../session/session-manager.js';

type Client = Awaited<ReturnType<SessionManager['current']>>;

/** action=permissions: with `permission` and `policy`, set a rule first; then list rules and requests. */
export async function usePermissions(
  client: Client,
  permission: string | undefined,
  policy: string | undefined,
): Promise<string> {
  needProtocol(client.session.protocolVersion, 1, 4, 'permission rules');
  if (permission !== undefined || policy !== undefined) {
    if (permission === undefined || !isDecision(policy)) {
      throw new BridgeError(
        'INVALID_PARAMS',
        'action=permissions sets a rule with both `permission` and `policy` (allow, deny or app)',
        { hint: 'e.g. permission "media", policy "deny"; permission "*" covers every other permission.' },
      );
    }
    await client.call('permission.policy', { permission, decision: policy });
  }
  const { data } = await client.call('permission.list', {});
  const rules = Object.entries(data.rules).map(([name, decision]) => `${name} ${decision}`);
  const head = `Permissions: ${[`default ${data.default}`, ...rules].join(', ')}.`;
  const requests =
    data.requests.length === 0
      ? 'No permission requests.'
      : untrusted(data.requests.map(renderRequest).join('\n'));
  return `${head}\n${requests}`;
}

function isDecision(value: string | undefined): value is PermissionDecision {
  return (PERMISSION_DECISIONS as readonly (string | undefined)[]).includes(value);
}

function renderRequest(request: PermissionRequest): string {
  const media = request.mediaTypes === undefined ? '' : ` (${request.mediaTypes.join(', ')})`;
  const page = request.target === undefined ? '' : ` from ${request.target}`;
  return `${request.id} ${request.permission}${media} ${request.outcome} by ${request.by}${page} ${request.url}`;
}
