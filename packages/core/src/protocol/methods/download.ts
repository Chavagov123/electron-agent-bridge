import { z } from 'zod';

import type { MethodDef } from '../method-def.js';

/** Downloads remembered at once; beyond this the oldest finished ones are forgotten. */
export const MAX_DOWNLOADS = 100;
/** Longest `download.wait`. */
export const MAX_DOWNLOAD_WAIT_MS = 60_000;
/** Most bytes `download.read` returns. */
export const MAX_DOWNLOAD_READ_BYTES = 1024 * 1024;

/**
 * What happens to the next downloads: `app` leaves them to the app (Electron shows a save dialog unless
 * the app picks a path), `save` saves them without asking into a folder the bridge owns, `cancel`
 * cancels them.
 */
export const DOWNLOAD_POLICIES = ['app', 'save', 'cancel'] as const;
export const DownloadPolicySchema = z.enum(DOWNLOAD_POLICIES);
export type DownloadPolicy = z.infer<typeof DownloadPolicySchema>;

export const DOWNLOAD_STATES = ['progressing', 'completed', 'cancelled', 'interrupted'] as const;

export const DownloadSchema = z.object({
  id: z.string(),
  /** Where it came from (secret-looking query values redacted). */
  url: z.string(),
  /** The file name Electron chose (from the response, the link's `download` attribute or the URL). */
  filename: z.string(),
  mimeType: z.string(),
  /** 0 when the server did not say. */
  totalBytes: z.number().int(),
  receivedBytes: z.number().int(),
  state: z.enum(DOWNLOAD_STATES),
  /** Whether it is over (completed, cancelled or failed for good). */
  done: z.boolean(),
  /** The policy it met. */
  policy: DownloadPolicySchema,
  /** Saved into the bridge's folder: `download.read` can read it. */
  readable: z.boolean(),
  /** The page that started it, when known. */
  target: z.string().optional(),
  startedAt: z.number(),
  endedAt: z.number().optional(),
});
export type Download = z.infer<typeof DownloadSchema>;

/** Downloads (main process; not in attach mode). */
export const downloadMethods = {
  /** Choose what happens to the next downloads; reset and disconnect go back to `app`. */
  'download.policy': {
    params: z.strictObject({ policy: DownloadPolicySchema }),
    data: z.object({ policy: DownloadPolicySchema }),
    capability: 'interact',
  },
  /** Downloads since the session started (or the last reset), oldest first. */
  'download.list': {
    params: z.strictObject({}),
    data: z.object({ policy: DownloadPolicySchema, downloads: z.array(DownloadSchema) }),
    capability: 'observe',
  },
  /**
   * Wait until a download is over and return it: the one with `id`, or else the oldest one no earlier
   * wait returned (optionally only those whose URL matches the `url` glob).
   */
  'download.wait': {
    params: z.strictObject({
      id: z.string().max(32).optional(),
      url: z.string().min(1).max(2_000).optional(),
      timeoutMs: z.number().int().min(0).max(MAX_DOWNLOAD_WAIT_MS).optional(),
    }),
    data: z.object({ download: DownloadSchema }),
    capability: 'observe',
  },
  /** The content of a completed download the bridge saved (policy `save`). */
  'download.read': {
    params: z.strictObject({
      id: z.string().max(32),
      encoding: z.enum(['text', 'base64']).optional(),
      maxBytes: z.number().int().min(1).max(MAX_DOWNLOAD_READ_BYTES).optional(),
    }),
    data: z.object({
      encoding: z.enum(['text', 'base64']),
      content: z.string(),
      /** The file's size. */
      bytes: z.number().int(),
      truncated: z.boolean(),
    }),
    capability: 'observe',
  },
} as const satisfies Record<string, MethodDef>;
