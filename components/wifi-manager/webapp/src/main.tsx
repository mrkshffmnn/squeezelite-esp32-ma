import { render } from 'preact';
import { useEffect } from 'preact/hooks';
import { signal } from '@preact/signals';
import './styles.css';
import { Header } from './Header';
import { Overview } from './Dashboard';
import { Diagnostics } from './Diagnostics';
import { Player, Network } from './Setup';
import { Sound } from './Audio';
import { Presets, Dac, Spdif, Pins, OtherHardware } from './Hardware';
import { Firmware, Power, Logs, RawConfig, About } from './System';
import { Notice } from './ui';
import { startPolling, refreshConfig, dirtyKeys, saveAllDirty, lost, status } from './state';

const loadError = signal<string | null>(null);
const ready = signal(false);

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'settings', label: 'Settings' },
  { id: 'hardware', label: 'Hardware' },
  { id: 'system', label: 'System' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const fromHash = (): TabId => {
  const h = location.hash.replace('#', '');
  return TABS.some((t) => t.id === h) ? (h as TabId) : 'dashboard';
};

const tab = signal<TabId>(fromHash());

function Tabs() {
  return (
    <nav class="tabs" role="tablist" aria-label="Sections">
      {TABS.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={tab.value === t.id}
          class={tab.value === t.id ? 'tab on' : 'tab'}
          onClick={() => {
            tab.value = t.id;
            history.replaceState(null, '', `#${t.id}`);
          }}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );
}

function App() {
  useEffect(() => {
    startPolling();
    refreshConfig()
      .then(() => (ready.value = true))
      .catch((e) => (loadError.value = (e as Error).message));

    const onHash = () => (tab.value = fromHash());
    window.addEventListener('hashchange', onHash);

    // Leaving with unsaved edits loses them, since saving happens on blur.
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyKeys.value.length) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('beforeunload', warn);
    };
  }, []);

  const dirty = dirtyKeys.value;
  const which = tab.value;

  return (
    <>
      <Header />
      <Tabs />
      <main class="wrap">
        {lost.value && (
          <Notice kind="err">
            The device is not responding. It may be restarting, or it may have dropped off the
            network. This page keeps retrying.
          </Notice>
        )}
        {loadError.value && <Notice kind="err">Could not load settings: {loadError.value}</Notice>}
        {status.value?.recovery === 1 && (
          <Notice kind="warn">
            Running the recovery image — audio is unavailable. Boot the application image from
            the System tab.
          </Notice>
        )}

        {dirty.length > 0 && (
          <Notice kind="warn">
            {dirty.length} unsaved {dirty.length === 1 ? 'change' : 'changes'}: {dirty.join(', ')}
            <div class="actions" style="margin-top:0.5rem">
              <button class="primary sm" onClick={() => void saveAllDirty()}>
                Save them
              </button>
            </div>
          </Notice>
        )}

        {!ready.value && !loadError.value && <div class="muted">Loading settings…</div>}

        {ready.value && which === 'dashboard' && (
          <>
            <Overview />
            <Diagnostics />
            <Logs />
          </>
        )}
        {ready.value && which === 'settings' && (
          <>
            <Player />
            <Network />
            <Sound />
          </>
        )}
        {ready.value && which === 'hardware' && (
          <>
            <Presets />
            <Dac />
            <Spdif />
            <Pins />
            <OtherHardware />
          </>
        )}
        {ready.value && which === 'system' && (
          <>
            <Firmware />
            <Power />
            <RawConfig />
            <About />
          </>
        )}
      </main>
    </>
  );
}

render(<App />, document.getElementById('app')!);
