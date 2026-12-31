import type { Download, DownloadPolicy } from '@electron-agent-bridge/core';

import { untrusted } from '../render/text.js';
import { definedOf } from './defined.js';
import type { SessionManager } from '../session/session-manager.js';

type Client = Awaited<ReturnType<SessionManager['current']>>;

/** `download.wait`'s own default, and how much longer the call waits for its answer. */
const DEFAULT_DOWNLOAD_WAIT_MS = 10_000;
const RPC_MARGIN_MS = 5_000;

/** Bytes of a download `read` shows. */
const READ_BYTES = 32 * 1024;

/** action=downloads: set the policy when given, then list. */
export async function listDownloads(client: Client, policy: DownloadPolicy | undefined): Promise<string> {
  if (policy !== undefined) await client.call('download.policy', { policy });
  const { data } = await client.call('download.list', {});
  const list =
    data.downloads.length === 0 ? 'No downloads.' : untrusted(data.downloads.map(renderDownload).join('\n'));
  return `Download policy: ${data.policy}.\n${list}`;
}

/** action=download: wait for one to finish, and with `read` show its text. */
export async function waitDownload(
  client: Client,
  input: {
    downloadId?: string | undefined;
    url?: string | undefined;
    timeoutMs?: number | undefined;
    read?: boolean | undefined;
  },
): Promise<string> {
  const { data } = await client.call(
    'download.wait',
    definedOf({ id: input.downloadId, url: input.url, timeoutMs: input.timeoutMs }),
    // The call must outlive the wait: if it gave up first, the runtime would still claim the download.
    { timeoutMs: (input.timeoutMs ?? DEFAULT_DOWNLOAD_WAIT_MS) + RPC_MARGIN_MS },
  );
  const head = untrusted(renderDownload(data.download));
  if (input.read !== true) return head;
  if (!data.download.readable) {
    return `${head}\nNot readable: only completed downloads saved under policy save can be read.`;
  }
  const file = await client.call('download.read', { id: data.download.id, maxBytes: READ_BYTES });
  const cut = file.data.truncated ? ` (first ${READ_BYTES} of ${file.data.bytes} bytes)` : '';
  return `${head}\nContent${cut}:\n${untrusted(file.data.content)}`;
}

function renderDownload(download: Download): string {
  const size =
    download.totalBytes > 0 && download.receivedBytes !== download.totalBytes
      ? `${download.receivedBytes} of ${download.totalBytes} B`
      : `${download.receivedBytes} B`;
  const page = download.target === undefined ? '' : ` from ${download.target}`;
  const flags = [download.policy === 'save' ? 'saved by the bridge' : `policy ${download.policy}`];
  if (download.readable) flags.push('readable');
  return (
    `${download.id} ${download.state} ${JSON.stringify(download.filename)} ${download.mimeType || '?'} ${size}` +
    `${page} ${download.url} (${flags.join(', ')})`
  );
}
