import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AdminSetting, AdminSettingsResponse, SettingKey } from '@neburyx/contracts';
import { isServerFailure, type ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { ChangeRow } from './change-list.js';
import './ai-privacy.css';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { ModelCard } from './ai-model-card.js';
import { DayRetentionRow, DELETED_WORDS, EXPORT_WORDS, daysOf } from './day-retention-row.js';
import { RetentionCard } from './retention-card.js';
import { THREAD_RULE_NAMES, ThreadRetentionRow } from './thread-retention-row.js';
import { BLOCKERS, SETTING_NAMES } from './setting-names.js';
import { DIALOG_BEHIND_ATTRIBUTE } from '../lifecycle/dialog-behind.js';

const FEATURES: Readonly<Record<SettingKey, { readonly name: string; readonly about: string }>> = {
  'features.ask': { name: SETTING_NAMES['features.ask'], about: 'Typed questions answered from the source, with citations' },
  'features.summary': { name: SETTING_NAMES['features.summary'], about: 'A cited, reviewable draft of the current view' },
  'features.assistant': { name: SETTING_NAMES['features.assistant'], about: 'Chat that answers from the view or proposes a plan to confirm' },
};

const onOrOff = (on: boolean): string => (on ? 'on' : 'off');

interface FeatureProps {
  readonly item: AdminSetting;
  /** A value chosen on a version that is no longer the newest, not saved. */
  readonly unsaved: boolean | undefined;
  readonly saving: boolean;
  readonly press: () => void;
  readonly inputRef: (input: HTMLInputElement | null) => void;
}

function Feature({ item, unsaved, saving, press, inputRef }: FeatureProps) {
  const { name, about } = FEATURES[item.key];
  const id = item.key.replace('.', '-');
  const described = [`${id}-about`, item.reason === null ? undefined : `${id}-reason`, unsaved === undefined ? undefined : `${id}-unsaved`].filter(Boolean).join(' ');
  return (
    <li>
      <div>
        <h3 id={`${id}-name`}>{name}</h3>
        <p id={`${id}-about`}>{about}</p>
        {item.reason === null ? null : (
          <p id={`${id}-reason`} className="ai-privacy-reason">
            {BLOCKERS[item.reason]}
          </p>
        )}
        {unsaved === undefined ? null : (
          <p id={`${id}-unsaved`} className="ai-privacy-unsaved">
            Your unsaved value · was {onOrOff(!unsaved)}
          </p>
        )}
      </div>
      <div className="ai-privacy-control">
        <span role="status">{saving ? 'Saving…' : ''}</span>
        <input
          ref={inputRef}
          type="checkbox"
          role="switch"
          checked={unsaved ?? item.available}
          disabled={!item.changeable}
          aria-disabled={saving}
          aria-busy={saving}
          data-unsaved={unsaved === undefined ? undefined : true}
          onChange={press}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.repeat) press();
          }}
          aria-labelledby={`${id}-name`}
          aria-describedby={described}
        />
      </div>
    </li>
  );
}

/** A value the person chose that was refused because the setting had another version by then. */
interface Choice {
  readonly value: boolean;
  /** The version it was chosen on: a newer one in the answer means the newest has been read. */
  readonly from: number;
}

type Choices = Partial<Record<SettingKey, Choice>>;

interface SaveFailure {
  readonly key: SettingKey;
  readonly value: boolean;
  readonly failure: ApiFailure;
}

const without = (choices: Choices, key: SettingKey): Choices => Object.fromEntries(Object.entries(choices).filter(([held]) => held !== key));

interface FeaturesProps {
  readonly items: readonly AdminSetting[];
  readonly onSaved: (item: AdminSetting) => void;
  readonly reload: () => void;
}

function Features({ items, onSaved, reload }: FeaturesProps) {
  const client = useApiClient();
  const { refuseAdminRead, rereadAi } = useShellData();
  const [saving, setSaving] = useState<SettingKey>();
  const [choices, setChoices] = useState<Choices>({});
  const [failed, setFailed] = useState<SaveFailure>();
  const busy = useRef(false);
  const inputs = useRef(new Map<SettingKey, HTMLInputElement>());
  const open = items.flatMap((item) => {
    const choice = choices[item.key];
    // a choice that the newest version already holds, or that can no longer be saved, is gone
    if (choice === undefined || !item.changeable || (item.version > choice.from && item.on === choice.value)) return [];
    return [{ item, choice }];
  });
  const stale = open.some(({ item, choice }) => item.version <= choice.from);
  if (Object.keys(choices).length > open.length) setChoices(Object.fromEntries(open.map(({ item, choice }) => [item.key, choice])));

  async function save(item: AdminSetting, value: boolean): Promise<boolean> {
    setSaving(item.key);
    setFailed(undefined);
    const result = await client.putAdminSetting(item.key, { value, expectedVersion: item.version });
    setSaving(undefined);
    if (result.ok) {
      onSaved(result.value);
      setChoices((held) => without(held, item.key));
      reload();
      rereadAi();
      return true;
    }
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
    else if (isServerFailure(failure) && failure.code === 'CONFLICT' && failure.details?.reason === undefined) setChoices((held) => ({ ...held, [item.key]: { value, from: item.version } }));
    else {
      setFailed({ key: item.key, value, failure });
      // the change may have been made or refused for something that is different now
      reload();
    }
    return false;
  }

  /** One save at a time: a press while one runs sends nothing. */
  function once(work: () => Promise<unknown>) {
    if (busy.current) return;
    busy.current = true;
    void work().finally(() => (busy.current = false));
  }

  function press(item: AdminSetting) {
    if (busy.current || !item.changeable) return;
    if (choices[item.key] !== undefined) setChoices((held) => without(held, item.key));
    else once(() => save(item, !item.on));
  }

  // the button pressed leaves the page, so the focus goes to the switch it was about
  const focusFirst = () => {
    const [first] = open;
    if (first !== undefined) inputs.current.get(first.item.key)?.focus();
  };

  const retried = failed === undefined ? undefined : items.find((item) => item.key === failed.key);
  return (
    <section className="ai-privacy-card" aria-labelledby="ai-features-title">
      {stale ? (
        <ChangedElsewhere className="ai-privacy-conflict" text="Someone else changed these settings since you opened them. Reload to see their version; your choice is kept below." onReload={() => (focusFirst(), reload())} />
      ) : null}
      <h2 id="ai-features-title">Features</h2>
      {failed === undefined || retried === undefined ? null : (
        <FailureBox failure={failed.failure} prefix="Could not save the setting. " retry={{ name: RETRY_NAMES.saveSetting, run: () => once(() => save(retried, failed.value)) }} />
      )}
      <ul className="ai-privacy-features">
        {items.map((item) => (
          <Feature
            key={item.key}
            item={item}
            unsaved={open.find((held) => held.item.key === item.key)?.choice.value}
            saving={saving === item.key}
            press={() => press(item)}
            inputRef={(input) => void (input === null ? inputs.current.delete(item.key) : inputs.current.set(item.key, input))}
          />
        ))}
      </ul>
      {open.length === 0 ? null : (
        <div className="ai-privacy-actions">
          <button
            type="button"
            className="primary"
            aria-disabled={stale || saving !== undefined}
            aria-busy={saving !== undefined}
            onClick={() => {
              if (stale) return;
              focusFirst();
              once(async () => {
                for (const { item, choice } of open) if (!(await save(item, choice.value))) return;
              });
            }}
          >
            Save changes
          </button>
          <button type="button" className="secondary" onClick={() => (focusFirst(), setChoices({}))}>
            Discard
          </button>
        </div>
      )}
    </section>
  );
}

function Cards({ settings, reload }: { readonly settings: AdminSettingsResponse; readonly reload: () => void }) {
  const [saved, setSaved] = useState<Partial<Record<SettingKey, AdminSetting>>>({});
  // what a save answered stands until a read of the settings holds it or something newer
  const items = settings.items.map((item) => {
    const after = saved[item.key];
    return after !== undefined && after.version > item.version ? after : item;
  });
  return (
    <div className="ai-privacy" {...{ [DIALOG_BEHIND_ATTRIBUTE]: '' }}>
      <ModelCard
        settings={items}
        threadRetention={settings.threadRetention?.rule ?? null}
        features={<Features items={items} onSaved={(item) => setSaved((held) => ({ ...held, [item.key]: item }))} reload={reload} />}
        retention={
          <RetentionCard retention={settings.retention} reload={reload}>
            <DayRetentionRow words={DELETED_WORDS} setting={settings.deletedRetention} reload={reload} />
            <DayRetentionRow words={EXPORT_WORDS} setting={settings.exportRetention} reload={reload} />
            {settings.threadRetention === undefined ? null : <ThreadRetentionRow setting={settings.threadRetention} reload={reload} />}
          </RetentionCard>
        }
        changes={
        <section className="ai-privacy-card" aria-labelledby="ai-changes-title">
          <h2 id="ai-changes-title">Latest changes</h2>
          {settings.changes.length === 0 ? (
            <p>No changes yet</p>
          ) : (
            <ol className="change-list">
              {settings.changes.map((change) => (
                <ChangeRow key={`${change.key} ${change.version}`} by={change.by} at={change.at}>
                  <li>
                    {change.key === 'retention.assistant_threads' ? (
                      <>
                        {SETTING_NAMES[change.key]}: {THREAD_RULE_NAMES[change.from]} → {THREAD_RULE_NAMES[change.to]}
                      </>
                    ) : change.key === 'retention.audit_days' || change.key === 'retention.exports_days' || change.key === 'retention.deleted_investigations_days' ? (
                      <>
                        {SETTING_NAMES[change.key]}: {daysOf(change.from)} → {daysOf(change.to)}
                      </>
                    ) : (
                      <>
                        {FEATURES[change.key].name}: {onOrOff(change.from)} → {onOrOff(change.to)}
                      </>
                    )}
                  </li>
                </ChangeRow>
              ))}
            </ol>
          )}
        </section>
        }
      />
    </div>
  );
}

function Settings() {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminSettings(own), signal), [client]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  if (refused) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.settings, run: reloadMe }} />;
  return (
    <>
      {failure === undefined ? null : <FailureBox failure={failure} prefix={answer === undefined ? undefined : 'Could not refresh the settings. '} retry={{ name: RETRY_NAMES.settings, run: reload }} />}
      {answer === undefined ? (
        failure === undefined ? <p role="status">Loading the settings</p> : null
      ) : (
        <>
          {failure !== undefined ? <p>Last known settings</p> : null}
          <Cards settings={answer} reload={reload} />
        </>
      )}
    </>
  );
}

export function AiPrivacy() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.settings, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  return (
    <>
      <PageHeading title="AI and privacy" source={null} focused description="Which AI features are on, where their data goes and how long records are kept. Keys are never shown." />
      <Settings key={me.data.principal.id} />
    </>
  );
}
