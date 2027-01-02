// Central settings hook: holds Settings in state, reflects them onto the DOM,
// loads them from the Go backend on mount, and persists changes (debounced).
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AiBehavior, Appearance, DEFAULT_SETTINGS, Dir, LayoutMode, Settings, ThemeChoice, UpdateSettings, applySettings,
} from './settings';
import { GetSettings, SaveSettings } from '../../wailsjs/go/main/App';
import { settings as settingsModel } from '../../wailsjs/go/models';

const SAVE_MS = 400;

export interface SettingsApi {
  settings: Settings;
  setSettings: React.Dispatch<React.SetStateAction<Settings>>;
  setTheme: (t: ThemeChoice) => void;
  toggleTheme: () => void;
  setDir: (d: Dir) => void;
  setLayout: (l: LayoutMode) => void;
  setAccent: (hex: string) => void;
  patchAppearance: (patch: Partial<Appearance>) => void;
  patchApi: (patch: Partial<Settings['api']>) => void;
  patchAi: (patch: Partial<AiBehavior>) => void;
  setAiBehavior: (ai: AiBehavior) => void;
  patchUpdate: (patch: Partial<UpdateSettings>) => void;
  flushSave: () => Promise<void>;
}

export function useSettings(): SettingsApi {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<Settings>(settings);
  settingsRef.current = settings;
  const loaded = useRef(false);
  const dirtyRef = useRef(false);
  const saveTimer = useRef<number | null>(null);

  // reflect onto the DOM on every change
  useEffect(() => { applySettings(settings); }, [settings]);

  // load persisted settings from Go on mount
  useEffect(() => {
    GetSettings().then(s => {
      const loadedSettings = s as unknown as Settings;
      const merged: Settings = {
        ...DEFAULT_SETTINGS,
        ...loadedSettings,
        update: { ...DEFAULT_SETTINGS.update, ...(loadedSettings.update ?? {}) },
      };
      settingsRef.current = merged;
      setSettings(merged);
      loaded.current = true;
    });
  }, []);

  // persist changes (debounced); skip until the initial load lands
  useEffect(() => {
    if (!loaded.current) return;
    dirtyRef.current = true;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      dirtyRef.current = false;
      void SaveSettings(settingsModel.Settings.createFrom(settingsRef.current));
    }, SAVE_MS);
  }, [settings]);

  const flushSave = useCallback(async () => {
    if (!loaded.current) return;
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    await SaveSettings(settingsModel.Settings.createFrom(settingsRef.current)).catch(() => {});
  }, []);

  const setTheme = useCallback((theme: ThemeChoice) =>
    setSettings(s => ({ ...s, theme })), []);
  const toggleTheme = useCallback(() =>
    setSettings(s => ({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' })), []);
  const setDir = useCallback((dir: Dir) =>
    setSettings(s => ({ ...s, dir })), []);
  const setLayout = useCallback((layout: LayoutMode) =>
    setSettings(s => ({ ...s, layout })), []);
  const setAccent = useCallback((accent: string) =>
    setSettings(s => ({ ...s, appearance: { ...s.appearance, accent } })), []);
  const patchAppearance = useCallback((patch: Partial<Appearance>) =>
    setSettings(s => ({ ...s, appearance: { ...s.appearance, ...patch } })), []);
  const patchApi = useCallback((patch: Partial<Settings['api']>) =>
    setSettings(s => ({ ...s, api: { ...s.api, ...patch } })), []);
  const patchAi = useCallback((patch: Partial<AiBehavior>) =>
    setSettings(s => ({ ...s, ai: { ...s.ai, ...patch } })), []);
  const setAiBehavior = useCallback((ai: AiBehavior) =>
    setSettings(s => ({ ...s, ai })), []);
  const patchUpdate = useCallback((patch: Partial<UpdateSettings>) =>
    setSettings(s => ({ ...s, update: { ...s.update, ...patch } })), []);

  return {
    settings, setSettings, setTheme, toggleTheme, setDir, setLayout, setAccent,
    patchAppearance, patchApi, patchAi, setAiBehavior, patchUpdate, flushSave,
  };
}
