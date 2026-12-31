import type { MethodData } from '@electron-agent-bridge/core';

import { untrusted } from '../render/text.js';
import { needProtocol } from './speaks.js';
import type { SessionManager } from '../session/session-manager.js';

type Client = Awaited<ReturnType<SessionManager['current']>>;

/** Characters of the clipboard's text (or HTML) shown. */
const SHOW_CHARS = 8 * 1024;

/** action=clipboard: with `text`, copy it; else show what the clipboard holds. */
export async function useClipboard(client: Client, text: string | undefined): Promise<string> {
  needProtocol(client.session.protocolVersion, 1, 4, 'clipboard actions');
  if (text !== undefined) {
    await client.call('clipboard.write', { text });
    return (
      `Copied ${text.length} characters to the clipboard. Reset or disconnect puts back what it held ` +
      'before, unless something else is copied first.'
    );
  }
  const { data } = await client.call('clipboard.read', { maxChars: SHOW_CHARS });
  return renderClipboard(data);
}

/** A MIME type; other format names (any program can make one up) are only counted. */
const MIME_TYPE = /^[a-z][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i;

function renderClipboard(data: MethodData<'clipboard.read'>): string {
  const named = data.formats.filter((format) => format.length <= 64 && MIME_TYPE.test(format));
  const others = data.formats.length - named.length;
  const listed = [...named, ...(others === 0 ? [] : [`${others} other format${others === 1 ? '' : 's'}`])];
  const formats = listed.length === 0 ? 'empty' : listed.join(', ');
  const image = data.image === undefined ? '' : `; image ${data.image.width}×${data.image.height}`;
  const cut = data.truncated ? ` (first ${SHOW_CHARS} characters)` : '';
  const head = `Clipboard (${formats}${image})${cut}:`;
  if (data.text !== '') return `${head}\n${untrusted(data.text)}`;
  if (data.html !== undefined) return `${head}\nHTML:\n${untrusted(data.html)}`;
  return `${head}\nNo text.`;
}
