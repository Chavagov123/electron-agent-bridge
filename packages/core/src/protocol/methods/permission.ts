import { z } from 'zod';

import type { MethodDef } from '../method-def.js';

/** Permission requests remembered at once; beyond this the oldest are forgotten. */
export const MAX_PERMISSION_REQUESTS = 100;
/** Longest `permission.wait`. */
export const MAX_PERMISSION_WAIT_MS = 60_000;

/**
 * How a permission is answered: `app` leaves it to the app's own handler (or Electron's default, which
 * grants), `allow` grants and `deny` refuses, without asking the app or the user.
 */
export const PERMISSION_DECISIONS = ['app', 'allow', 'deny'] as const;
export const PermissionDecisionSchema = z.enum(PERMISSION_DECISIONS);
export type PermissionDecision = z.infer<typeof PermissionDecisionSchema>;

/** Electron's permission names (`media`, `geolocation`, `notifications`…); `*` stands for all others. */
const PermissionNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(\*|[a-zA-Z][a-zA-Z-]*)$/, 'a permission name such as "media", or "*"');

export const PermissionRequestSchema = z.object({
  id: z.string(),
  /** Electron's name for it: `media` (camera, microphone), `geolocation`, `notifications`… */
  permission: z.string(),
  /** For `media`: what was asked for. */
  mediaTypes: z.array(z.string()).optional(),
  /** The page that asked (secret-looking query values redacted). */
  url: z.string(),
  /** The page's target, when known. */
  target: z.string().optional(),
  /** `pending` while the app's own handler has not answered yet. */
  outcome: z.enum(['allowed', 'denied', 'pending']),
  /** Who answered: the bridge's rule, or the app (its handler, or Electron's default). */
  by: z.enum(['bridge', 'app']),
  at: z.number(),
});
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

const PolicySchema = z.object({
  /** For permissions without a rule of their own. */
  default: PermissionDecisionSchema,
  rules: z.record(z.string(), PermissionDecisionSchema),
});

/** Permissions pages ask for (main process; not in attach mode). */
export const permissionMethods = {
  /**
   * Answer a permission (or, with `*`, every permission without a rule of its own) from now on. Rules
   * also answer permission checks. Reset and disconnect go back to `app`.
   */
  'permission.policy': {
    params: z.strictObject({ permission: PermissionNameSchema, decision: PermissionDecisionSchema }),
    data: PolicySchema,
    capability: 'interact',
  },
  /** The rules, and the permission requests since the session started (or the last reset), oldest first. */
  'permission.list': {
    params: z.strictObject({}),
    data: PolicySchema.extend({ requests: z.array(PermissionRequestSchema) }),
    capability: 'observe',
  },
  /**
   * Wait for a permission request and return it: the oldest one no earlier wait returned, optionally
   * only of one permission. Its outcome may still be `pending` while the app's handler decides.
   */
  'permission.wait': {
    params: z.strictObject({
      permission: PermissionNameSchema.optional(),
      timeoutMs: z.number().int().min(0).max(MAX_PERMISSION_WAIT_MS).optional(),
    }),
    data: z.object({ request: PermissionRequestSchema }),
    capability: 'observe',
  },
} as const satisfies Record<string, MethodDef>;
