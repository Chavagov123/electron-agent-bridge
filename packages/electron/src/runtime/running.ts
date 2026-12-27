import type { MainNetworkCapture } from '../network/main-network.js';
import type { AuditSink } from '../audit/audit-log.js';
import type { HandshakeFile } from '../control/handshake-file.js';
import type { SocketServer } from '../control/socket-server.js';
import type { IpcCapture } from '../ipc/ipc-capture.js';
import type { MainLogCapture } from '../logs/main-logs.js';
import type { WorkerStackMapper } from '../logs/worker-stack-mapper.js';
import type { MainControl } from '../main-control/main-handlers.js';
import type { StateHookPreload } from '../state/state-hook-preload.js';
import type { ElectronTargetSource } from '../targets/electron-target-source.js';

/** A running bridge. */
export interface Runtime {
  readonly endpoint: string;
  readonly handshakePath: string;
  close(): Promise<void>;
}

/** What a started runtime holds, to stop it again. */
export interface RunningParts {
  readonly endpoint: string;
  readonly handshake: HandshakeFile;
  readonly server: SocketServer;
  readonly targets: ElectronTargetSource;
  readonly audit: AuditSink;
  readonly ipc: IpcCapture;
  readonly mainLogs: MainLogCapture;
  readonly mainControl: MainControl;
  readonly mainNetwork: MainNetworkCapture;
  readonly sourceMaps: WorkerStackMapper | undefined;
  readonly statePreload: StateHookPreload;
}

/** The started runtime: closing it stops everything in the reverse order of starting. */
export function running(parts: RunningParts): Runtime {
  const { endpoint, handshake, server, targets, audit, ipc, mainLogs, mainControl, mainNetwork } = parts;
  const { sourceMaps, statePreload } = parts;
  const removeHandshake = (): void => {
    handshake.remove();
  };
  process.once('exit', removeHandshake);
  return {
    endpoint,
    handshakePath: handshake.path,
    close: async () => {
      process.off('exit', removeHandshake);
      handshake.remove();
      mainControl.restore();
      sourceMaps?.close();
      mainNetwork.stop();
      mainLogs.stop();
      statePreload.stop();
      ipc.stop();
      targets.stop();
      await server.close();
      audit.close();
    },
  };
}
