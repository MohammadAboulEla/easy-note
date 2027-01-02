import { useCallback, useEffect, useState } from 'react';
import {
  CancelUpdateDownload,
  CheckForUpdates,
  DownloadUpdate,
  GetUpdateStatus,
  InstallUpdate,
  OpenReleasePage,
  SkipUpdateVersion,
} from '../../wailsjs/go/main/App';
import { EventsOn } from '../../wailsjs/runtime/runtime';

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'applying'
  | 'error';

export interface UpdateStatus {
  state: UpdateState;
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  assetName: string;
  assetUrl: string;
  assetSize: number;
  assetSha256: string;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  lastCheckedAt: string;
  writable: boolean;
  error: string;
  updatedFrom: string;
}

const DEFAULT_STATUS: UpdateStatus = {
  state: 'idle',
  currentVersion: '',
  latestVersion: '',
  tagName: '',
  releaseName: '',
  releaseNotes: '',
  releaseUrl: 'https://github.com/MohammadAboulEla/easy-note/releases',
  publishedAt: '',
  assetName: '',
  assetUrl: '',
  assetSize: 0,
  assetSha256: '',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  lastCheckedAt: '',
  writable: true,
  error: '',
  updatedFrom: '',
};

export interface UpdaterApi {
  status: UpdateStatus;
  checkForUpdates: (manual?: boolean) => Promise<UpdateStatus>;
  downloadUpdate: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  installUpdate: () => Promise<void>;
  skipVersion: (version: string) => Promise<void>;
  openReleasePage: (url?: string) => Promise<void>;
}

export function isActionableUpdate(state?: string): boolean {
  return (
    state === 'available' ||
    state === 'downloading' ||
    state === 'verifying' ||
    state === 'ready' ||
    state === 'applying'
  );
}

export function useUpdater(): UpdaterApi {
  const [status, setStatus] = useState<UpdateStatus>(DEFAULT_STATUS);

  useEffect(() => {
    let active = true;
    GetUpdateStatus()
      .then(st => {
        if (active && st) setStatus(st as UpdateStatus);
      })
      .catch(() => {});

    const off = EventsOn('updater:status', (st: unknown) => {
      if (active && st && typeof st === 'object') {
        setStatus(st as UpdateStatus);
      }
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const checkForUpdates = useCallback(async (manual = true): Promise<UpdateStatus> => {
    try {
      const st = (await CheckForUpdates(Boolean(manual))) as UpdateStatus;
      if (st) setStatus(st);
      return st;
    } catch {
      const cur = (await GetUpdateStatus().catch(() => DEFAULT_STATUS)) as UpdateStatus;
      if (cur) setStatus(cur);
      return cur;
    }
  }, []);

  const downloadUpdate = useCallback(async () => {
    try {
      await DownloadUpdate();
    } catch {
      // Error state is emitted via updater:status.
    }
  }, []);

  const cancelDownload = useCallback(async () => {
    await CancelUpdateDownload().catch(() => {});
  }, []);

  const installUpdate = useCallback(async () => {
    await InstallUpdate();
  }, []);

  const skipVersion = useCallback(async (version: string) => {
    await SkipUpdateVersion(version || '').catch(() => {});
  }, []);

  const openReleasePage = useCallback(async (url?: string) => {
    await OpenReleasePage(url || '').catch(() => {});
  }, []);

  return {
    status,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    installUpdate,
    skipVersion,
    openReleasePage,
  };
}
