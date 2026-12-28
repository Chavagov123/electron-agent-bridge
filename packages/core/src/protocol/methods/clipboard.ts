import { z } from 'zod';

import type { MethodDef } from '../method-def.js';

/** Most characters `clipboard.read` returns of the text, and of the HTML. */
export const MAX_CLIPBOARD_READ_CHARS = 1_000_000;
/** Most characters `clipboard.write` accepts for the text, and for the HTML. */
export const MAX_CLIPBOARD_WRITE_CHARS = 1_000_000;

/**
 * The system clipboard (main process; not in attach mode). It is shared with every other program of
 * the user, so both methods need `interact`: an observer never sees what the user copied elsewhere.
 */
export const clipboardMethods = {
  /** What the clipboard holds: its text, its HTML when there is some, its formats and image size. */
  'clipboard.read': {
    params: z.strictObject({
      /** Characters of the text (and of the HTML) to return; default 64 KB. */
      maxChars: z.number().int().min(1).max(MAX_CLIPBOARD_READ_CHARS).optional(),
    }),
    data: z.object({
      text: z.string(),
      html: z.string().optional(),
      /** MIME types on the clipboard, e.g. `text/plain`, `text/html`, `image/png`. */
      formats: z.array(z.string()),
      /** Size of the image on the clipboard, if any (its pixels are not returned). */
      image: z.object({ width: z.number().int(), height: z.number().int() }).optional(),
      /** The text or the HTML was longer than `maxChars`. */
      truncated: z.boolean(),
    }),
    capability: 'interact',
  },
  /**
   * Replace the clipboard with text, HTML or both. Reset and disconnect put back what it held before
   * the first write, unless something else was copied since.
   */
  'clipboard.write': {
    params: z
      .strictObject({
        text: z.string().max(MAX_CLIPBOARD_WRITE_CHARS).optional(),
        html: z.string().max(MAX_CLIPBOARD_WRITE_CHARS).optional(),
      })
      .refine((input) => input.text !== undefined || input.html !== undefined, {
        error: 'give text, html or both',
      }),
    data: z.object({ formats: z.array(z.string()) }),
    capability: 'interact',
  },
} as const satisfies Record<string, MethodDef>;
