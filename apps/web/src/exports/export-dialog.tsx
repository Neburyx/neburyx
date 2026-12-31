import { EXPORT_SCOPE, exportedTimeLine, maskedFieldCountOf } from '@neburyx/contracts';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import type { EvidencePackStatus, EvidencePackSummary } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, DownloadedFile } from '../api/client.js';
import type { PictureCapture } from '../canvas/masked-picture.js';
import { DIALOG_BEHIND_ATTRIBUTE } from '../lifecycle/dialog-behind.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { isLockedByPolicy, sensitiveFieldCount, sensitiveFieldNames } from '../mask/mask-view.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useNotRetrieved } from '../workspace/graph-scope.js';
import { KEY_SCOPE_ATTRIBUTE } from '../workspace/key-binding-handler.js';
import { remainderLine } from '../workspace/scope-text.js';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { COULD_NOT_DOWNLOAD_PACK, EVIDENCE_ABSENT_INTRO, EVIDENCE_CANNOT_DOWNLOAD, EVIDENCE_CANNOT_DOWNLOAD_WHY, EVIDENCE_NOTHING_ABSENT, EVIDENCE_REASON_SENTENCES } from '../investigations-page/copy.js';
import { INVESTIGATIONS_PATH } from '../shell/navigation.js';
import { CANCEL, CLOSE, PACK_DOWNLOAD, PACK_DOWNLOAD_BUSY, PACK_OPEN, PACK_UNAVAILABLE_KEY, packFiguresLine, packSignatureLine, PACK_CAPTURED_LINE, PACK_FOOTNOTE, PACK_PREVIEW_HEADING, PACK_SIGNATURE_LINE, CREATE_PACK, CREATING, EXPORT_BUSY, PACK_CREATED, PACK_FORMAT, FILE_MASKED_LINE, INCLUDE_SUMMARY, SUMMARY_REFUSED, EXPORT_TITLE, FOOTNOTE, FORMAT_LABEL, FORMAT_NAMES, NETWORK_FAILURE, PICTURE_FAILURE, PICTURE_MASKED_LINE, PREPARING, PREVIEW_HEADING, SCHEMA_FAILURE, TRY_AGAIN, downloadLabel, policyMaskedLine, tooLargeText, type PictureFormat, clearedFileLine, type Unsaved } from './copy.js';
import { exportRequestOf, keyAfter, newExportKey, packRequestOf, viewCountsOf } from './export-attempt.js';
import { packFailureNotice } from './pack-failure.js';
import { CREATING_NOTICE, PackNotice, type PackNoticeContent } from './pack-notice.js';
import { MaskButton, type MaskLock } from './mask-button.js';
import { useSummaryOption } from './summary-option.js';
import { composePicture, drawingBoundsFor } from './picture.js';
import { readMaskedView } from './masked-read.js';
import { madeUnderReply, releasesKept, saveArrived, saveKept, type Released } from '../access/file-held.js';
import { judge, type Held, pressedHere } from '../access/gate.js';
import { recordedRefs } from '../access/refs-held.js';
import { useRows } from '../access/list-held.js';
import { readPackSummary } from '../access/packs-held.js';
import { askedOnce, heldAccessOf, isOutOfDate, tagsKeyOf, useHeld } from '../access/held-access.js';
import type { Made, OutOfDate } from '../access/held-made.js';
import { ClearedLine, HeldUnavailable } from '../access/held-notice.js';
import { pictureForPack } from './pack-picture.js';
import { UiIcon } from '../shell/ui-icon.js';
import { Coverable } from '../access/cover.js';
import { useRereadAiWhenProvided } from '../shell/shell-data.js';

function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])';
type Choice = PictureFormat | 'pack';
const FORMATS: readonly Choice[] = ['json', 'csv', 'png', 'pack'];
const CHOICE_NAMES: Readonly<Record<Choice, string>> = { ...FORMAT_NAMES, pack: PACK_FORMAT };

type Availability = { readonly kind: 'pending' } | { readonly kind: 'available'; readonly keyId?: string } | { readonly kind: 'locked'; readonly reason: Extract<EvidencePackStatus, { available: false }>['reason'] };
type Download = { readonly kind: 'idle' } | { readonly kind: 'busy' } | { readonly kind: 'failed'; readonly title: string; readonly body?: string; readonly retry: boolean } | { readonly kind: 'refused'; readonly line: string };

const REASONS = Object.keys(EVIDENCE_REASON_SENTENCES);
const lockSentence = (reason: keyof typeof EVIDENCE_REASON_SENTENCES): string => (reason === 'key-not-configured' ? PACK_UNAVAILABLE_KEY : EVIDENCE_REASON_SENTENCES[reason]);

type Outcome = { readonly kind: 'none' } | { readonly kind: 'pack-created' } | { readonly kind: 'pack-failed'; readonly failure: ApiFailure } | { readonly kind: 'summary-refused' } | { readonly kind: 'failed'; readonly failure: ApiFailure } | { readonly kind: 'picture-failed' } | { readonly kind: 'cleared'; readonly why: OutOfDate; readonly unsaved: Unsaved | undefined } | { readonly kind: 'unsent' } | { readonly kind: 'withheld'; readonly file: Held<DownloadedFile>; readonly settings: string };

function failureText(failure: ApiFailure): string {
  if (!('message' in failure)) return failure.code === 'SCHEMA_MISMATCH' ? SCHEMA_FAILURE : NETWORK_FAILURE;
  // a conflict with no reason is the same key still running; one with a reason (a changed source) has its own sentence
  if (failure.code === 'CONFLICT' && failure.details?.reason === undefined) return EXPORT_BUSY;
  const { maxEntities, maxRelationships, maxAggregates } = failure.details ?? {};
  return failure.code === 'INVALID_REQUEST' && maxEntities !== undefined && maxRelationships !== undefined && maxAggregates !== undefined ? tooLargeText(failure.message, { maxEntities, maxRelationships, maxAggregates }) : failure.message;
}

function isSourceChanged(failure: ApiFailure): boolean {
  return failure.code === 'ACCESS_DENIED' && 'details' in failure && failure.details?.reason === 'export-source-changed';
}

/** Whether a failed download says the person's access changed since the export was made. */
function isAccessChanged(failure: ApiFailure): boolean {
  return failure.code === 'ACCESS_DENIED' && 'details' in failure && failure.details?.reason === 'access-changed';
}

export interface ExportDialogProps {
  readonly client: ApiClient;
  readonly onClose: () => void;
  /** Called, after the dialog is closed, when the download is refused because access changed. */
  readonly onAccessChanged: () => void;
  /** Called, after the dialog is closed, when the download is refused because the source of the export changed. */
  readonly onSourceChanged: () => void;
  /** Called when the file was handed to the browser. */
  readonly onDone?: () => void;
  readonly now?: () => Date;
}

/** "Export current view": the format, the lines every export starts with, and the file. */
export function ExportDialog({ client, onClose, onAccessChanged, onSourceChanged, onDone, now = () => new Date() }: ExportDialogProps) {
  const rereadAi = useRereadAiWhenProvided();
  const state = useClientState();
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const notRetrieved = useNotRetrieved();
  const opened = useMemo(() => now().toISOString(), [now]);
  const shown = useMemo(() => state.visibleGraph().nodes.length, [state]);
  const sourceId = useStoreSelector(state.investigation, (held) => held.sourceId) ?? '';
  const [choice, setChoice] = useState<Choice>('json');
  const format: PictureFormat = choice === 'pack' ? 'json' : choice;
  const isPack = choice === 'pack';
  const commands = useCanvasCommands();
  const sessionMask = useStoreSelector(state.mask, (held) => held);
  const profile = useProfileWhenProvided();
  const [availability, setAvailability] = useState<Availability>({ kind: 'pending' });
  const [stored, setStored] = useState<{ readonly packId: string; readonly sourceId: string | undefined; readonly summary: Held<EvidencePackSummary> | undefined } | undefined>(undefined);
  const [download, setDownload] = useState<Download>({ kind: 'idle' });
  const downloadAbort = useRef<AbortController | undefined>(undefined);
  // the bytes of the pack made here that could not be checked as they arrived
  const keptPack = useRef<Held<DownloadedFile> | undefined>(undefined);
  const [chosen, setChosen] = useState(false);
  const [sending, setSending] = useState(false);
  // a kept file is being judged: nothing else is asked for or saved until it is
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'none' });
  const access = heldAccessOf(state);
  const rows = useRows(state);
  // the access the file or pack now held or on its way was asked for under
  const asked = useRef<Made | undefined>(undefined);
  const held = useHeld(state, stored !== undefined || outcome.kind === 'withheld' ? asked.current : undefined);
  const key = useRef(newExportKey());
  // the picture drawn for a key, and the access it was drawn under
  const picture = useRef<{ readonly key: string; readonly mask: boolean; readonly under: string | undefined; readonly image: string | undefined } | undefined>(undefined);
  const dialog = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const previewId = useId();
  const sendingNow = useRef(false);
  // the last press that asked to save and has not saved: what access takes from it is said as not saved
  const press = useRef<{ readonly unsaved: Unsaved } | undefined>(undefined);
  const summaryId = useId();
  const lockedId = useId();
  const option = useSummaryOption(format, now === undefined ? undefined : () => now().getTime());
  const [include, setInclude] = useState(false);
  const summaryToken = option.kind === 'offered' && include ? option.token : undefined;
  const view = state.visibleGraph();
  const policyHolds = useStoreSelector(state.maskLocked, (held) => held);
  const lock: MaskLock | undefined = policyHolds || isLockedByPolicy(view) ? 'policy' : sessionMask ? 'switch' : undefined;
  const maskOn = lock !== undefined || chosen;
  // a file that was kept is one of these settings: under any other it is gone
  const settings = `${choice} ${maskOn} ${include}`;
  useEffect(() => {
    setOutcome((held) => (held.kind === 'withheld' && held.settings !== settings ? { kind: 'none' } : held));
  }, [settings]);
  const open = useRef(true);
  const latest = useRef(settings);
  latest.current = settings;
  // counted, so that a choice changed and changed back still gives up what was asked for under it
  const choices = `${choice} ${chosen} ${include}`;
  const choosing = useRef({ choices, turn: 0 });
  if (choosing.current.choices !== choices) choosing.current = { choices, turn: choosing.current.turn + 1 };
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  /** Asked at the press: whether its file is still waited for, as the dialog is open, nothing in it was chosen anew and the person is where they were. */
  const stillAsked = (where: { readonly masked: boolean }): (() => boolean) => {
    const at = choosing.current.turn;
    const here = pressedHere(state, where);
    return () => open.current && choosing.current.turn === at && here();
  };
  /** For a file already here: saved only while the dialog and the mask are also as they were. */
  const stillWanted = (): (() => boolean) => {
    const at = latest.current;
    const asked = stillAsked({ masked: true });
    return () => latest.current === at && asked();
  };

  useEffect(() => {
    const behind = document.querySelectorAll(`[${KEY_SCOPE_ATTRIBUTE}="workspace"], [${DIALOG_BEHIND_ATTRIBUTE}]`);
    for (const element of behind) element.setAttribute('inert', '');
    dialog.current?.querySelector<HTMLElement>('input[type="radio"]:checked')?.focus();
    return () => {
      for (const element of behind) element.removeAttribute('inert');
    };
  }, []);

  // whether packs can be made is read once, when the dialog opens: until it answers, and when it cannot be read, the choice stays off and the other formats work
  useEffect(() => {
    const controller = new AbortController();
    void client.evidencePackStatus(controller.signal).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setAvailability(result.value.available ? { kind: 'available', ...(result.value.keyId === undefined ? {} : { keyId: result.value.keyId }) } : { kind: 'locked', reason: result.value.reason });
    });
    return () => controller.abort();
  }, [client]);

  // a download still out when the dialog closes is cut off and saves nothing
  useEffect(() => () => downloadAbort.current?.abort(), []);

  // the button that was pressed goes off while the request is out and is gone once the pack is made: the focus stays in the dialog, so Esc and Tab keep working
  useEffect(() => {
    if (isPack && dialog.current !== null && !dialog.current.contains(document.activeElement)) dialog.current.focus();
  }, [isPack, sending, outcome.kind, download.kind]);

  useEffect(() => {
    if (!isOutOfDate(held)) return;
    const unsaved = press.current?.unsaved;
    dropDownload();
    // what is still on its way for that press says nothing more
    press.current = undefined;
    setStored(undefined);
    clear(held, unsaved);
  }, [held]);

  const pickChoice = (next: Choice): void => {
    dropDownload();
    // the made pack's card does not come back, so nothing of it is left to watch
    setStored(undefined);
    key.current = newExportKey();
    setOutcome({ kind: 'none' });
    setChoice(next);
  };

  const toggleMask = (): void => {
    dropDownload();
    key.current = newExportKey();
    setChosen((held) => !held);
  };

  const stopSending = (next: Outcome): void => {
    sendingNow.current = false;
    setSending(false);
    setOutcome(next);
  };

  const clear = (why: OutOfDate, unsaved: Unsaved | undefined): void => {
    key.current = newExportKey();
    stopSending({ kind: 'cleared', why, unsaved });
  };

  const begin = (): object => (press.current = { unsaved: isPack ? 'pack' : 'file' });

  /** Says what became of a file that was to be saved: one made under other access is dropped, one that cannot be judged now is kept or asked for again. */
  const settle = (released: Released): boolean => {
    if (released.saved) {
      press.current = undefined;
      return true;
    }
    if (released.why === 'unchecked') stopSending(releasesKept(state, sourceId) ? { kind: 'withheld', file: released.kept, settings } : { kind: 'unsent' });
    else if (released.why !== 'not-wanted') clear(released.why, press.current?.unsaved);
    else stopSending({ kind: 'none' });
    return false;
  };

  const release = async (file: DownloadedFile, wanted: () => boolean, drawn?: Parameters<typeof saveArrived>[4]): Promise<boolean> => settle(await saveArrived(state, asked.current ?? askedOnce(state, sourceId), file, wanted, drawn));

  /** The kept file, on a press of its own. */
  const saveAgain = async (file: Held<DownloadedFile>): Promise<void> => {
    if (sendingNow.current) return;
    sendingNow.current = true;
    setSaving(true);
    const mine = begin();
    try {
      const released = await saveKept(state, file, stillWanted());
      if (press.current !== mine || !settle(released)) return;
      onDone?.();
      onClose();
    } finally {
      sendingNow.current = false;
      setSaving(false);
    }
  };

  /** The items read again for a picture, each answer under what the file was made under. */
  const readAgain = (made: () => Made | undefined) => recordedRefs(state, client, made);

  /** Takes what the reply that made it says as what the file or pack was made under; false, with its line, where that is not what it was asked under. */
  const stampedBy = (reply: object): boolean => {
    const made = madeUnderReply(state, asked.current ?? askedOnce(state, sourceId), reply);
    if (typeof made === 'string') {
      // a pack is stored by the server before it can be judged, so it is not said as unsaved
      clear(made, isPack ? undefined : press.current?.unsaved);
      return false;
    }
    asked.current = made;
    return true;
  };

  /** The picture of the canvas as it is, when it shows the values the file is to show; with the mask added by the button it is drawn from masked data instead, after the server has agreed to the export. */
  const sendPicture = async (refs: ReturnType<typeof exportRequestOf>, id: string, apart: PictureCapture | undefined, wanted: () => boolean): Promise<void> => {
    let drawing: Blob | undefined;
    const canvasMasked = state.mask.getState();
    if (apart === undefined) {
      try {
        if (commands === undefined) throw new Error('nothing is drawn');
        drawing = await commands.snapshot(drawingBoundsFor());
      } catch {
        stopSending({ kind: 'picture-failed' });
        return;
      }
    }
    const created = await client.createExport(id, refs, key.current);
    if (!created.ok) {
      key.current = keyAfter(created.failure, key.current);
      stopSending({ kind: 'failed', failure: created.failure });
      return;
    }
    try {
      if (!('header' in created.value)) throw new Error('not a picture');
      if (!stampedBy(created.value)) return;
      // the server masked a file whose drawing was taken before masking was on: it is drawn again from masked data, or not at all
      const late = apart === undefined && !canvasMasked && created.value.header.masking !== 'off';
      if (late) drawing = undefined;
      const redraw = late ? commands?.capture() : apart;
      if (redraw !== undefined) {
        const read = await readMaskedView(readAgain(() => asked.current), sourceId, refs, created.value.header);
        if (!read.ok) throw new Error('the masked items cannot be drawn');
        drawing = await redraw.draw({ nodes: read.nodes, edges: read.edges }, drawingBoundsFor());
      }
      if (drawing === undefined) throw new Error('nothing is drawn');
      const picture = await composePicture(drawing, created.value.header.lines);
      // the floor arrived meanwhile: a drawing of the canvas made without the mask is not saved
      if (apart === undefined && !canvasMasked && !late && state.maskLocked.getState()) throw new Error('the drawing shows what the file must not');
      if (!(await release({ blob: picture, filename: created.value.filename }, wanted, { client, named: { refs, mask: maskOn } }))) return;
    } catch {
      key.current = newExportKey();
      stopSending({ kind: 'picture-failed' });
      return;
    }
    stopSending({ kind: 'none' });
    onDone?.();
    onClose();
  };

  /** The picture of the view for the pack, drawn once for a key so that a retry with the same key sends the same request; none when it cannot be drawn, and the pack then says so. */
  const apartOf = (): PictureCapture | undefined => {
    if (!maskOn || sessionMask || commands === undefined) return undefined;
    try {
      return commands.capture();
    } catch {
      return undefined;
    }
  };

  const pictureOf = async (refs: Parameters<typeof readMaskedView>[2], made: Made): Promise<string | undefined> => {
    const under = tagsKeyOf(made.under);
    const drawn = picture.current;
    if (drawn?.key === key.current) {
      if (drawn.mask === maskOn && drawn.under === under) return drawn.image;
      // the request changes with the setting or the access, so it is sent under a key of its own
      key.current = newExportKey();
    }
    const given = key.current;
    const apart = apartOf();
    const bytes = await pictureForPack({
      mask: maskOn,
      canvasShowsMasked: sessionMask,
      snapshot: (bounds) => {
        if (commands === undefined) return Promise.reject(new Error('nothing is drawn'));
        return commands.snapshot(bounds);
      },
      ...(apart === undefined ? {} : { apart }),
      readMasked: () => readMaskedView(readAgain(() => made), sourceId, refs, undefined),
    });
    const image = bytes === undefined ? undefined : base64Of(bytes);
    // the floor arrived while it was drawn: the drawing may show what the pack must not
    if (!maskOn && state.maskLocked.getState()) return undefined;
    picture.current = { key: given, mask: maskOn, under, image };
    return image;
  };

  const sendPack = async (id: string, made: Made): Promise<void> => {
    const request = packRequestOf(state.visibleGraph(), maskOn);
    const image = await pictureOf(request, made);
    // judged after the drawing, which takes as long as the canvas needs: nothing drawn under other access leaves
    const { withheld } = await judge(state, client, made, { refs: request, mask: maskOn });
    if (withheld === 'unchecked') {
      stopSending({ kind: 'unsent' });
      return;
    }
    if (withheld !== undefined) {
      clear(withheld, press.current?.unsaved);
      return;
    }
    const created = await client.createEvidencePack(id, image === undefined ? request : { ...request, viewImage: image }, key.current);
    if (!created.ok) {
      key.current = keyAfter(created.failure, key.current);
      const reason = created.failure.code === 'EVIDENCE_UNAVAILABLE' && 'details' in created.failure ? created.failure.details?.reason : undefined;
      // the choice was offered and the server says it cannot work: the dialog takes the locked state for that reason and goes back to JSON
      if (typeof reason === 'string' && REASONS.includes(reason)) {
        setAvailability({ kind: 'locked', reason: reason as keyof typeof EVIDENCE_REASON_SENTENCES });
        setChoice('json');
        stopSending({ kind: 'none' });
        return;
      }
      stopSending({ kind: 'pack-failed', failure: created.failure });
      return;
    }
    if (!stampedBy(created.value)) return;
    const standing = access.standing(asked.current);
    if (isOutOfDate(standing)) {
      clear(standing, undefined);
      return;
    }
    key.current = newExportKey();
    const packSource = investigationId === null ? undefined : state.sourceOfInvestigation(investigationId);
    press.current = undefined;
    setStored({ packId: created.value.packId, sourceId: packSource, summary: undefined });
    stopSending({ kind: 'pack-created' });
    void readPackSummary(client, created.value.packId, undefined, packSource).then((read) => {
      if (read.ok) setStored((held) => (held?.packId === created.value.packId ? { ...held, summary: read.value } : held));
    });
  };

  /** The button reads as busy until the file is judged, not only until it has arrived. */
  const downloadPack = async (): Promise<void> => {
    if (stored === undefined || downloadAbort.current !== undefined) return;
    const made = asked.current ?? askedOnce(state, stored.sourceId ?? sourceId);
    const controller = new AbortController();
    const settlePack = (released: Released): void => {
      // an attempt given up settles nothing of the one made after it
      if (downloadAbort.current !== controller) return;
      keptPack.current = !released.saved && released.why === 'unchecked' ? released.kept : undefined;
      // a press access refused is kept, so that the watch of what is held says the same of it
      if (released.saved || released.why === 'not-wanted') press.current = undefined;
      if (released.saved) onDone?.();
      // said until a press saves it or is cancelled; where the record has changed too, the watch of what is held clears the pack as well
      else if (released.why !== 'not-wanted') setDownload({ kind: 'refused', line: clearedFileLine(released.why === 'unchecked' ? 'unresolved' : released.why, 'pack') });
    };
    downloadAbort.current = controller;
    begin();
    // the attempt is given up by cancelling, closing the dialog or changing what it is set to, up to the moment the file is saved
    const waited = stillWanted();
    const wanted = (): boolean => !controller.signal.aborted && waited();
    setDownload({ kind: 'busy' });
    try {
      if (keptPack.current !== undefined && releasesKept(state, made.sourceId)) {
        settlePack(await saveKept(state, keptPack.current, wanted));
        return;
      }
      const result = await client.downloadEvidencePack(stored.packId, controller.signal, stored.sourceId);
      if (controller.signal.aborted) return;
      if (result.ok) {
        settlePack(await saveArrived(state, made, result.value, wanted));
        return;
      }
      press.current = undefined;
      setDownload(result.failure.code === 'EVIDENCE_PACK_DAMAGED' ? { kind: 'failed', title: EVIDENCE_CANNOT_DOWNLOAD, body: EVIDENCE_CANNOT_DOWNLOAD_WHY, retry: false } : { kind: 'failed', title: COULD_NOT_DOWNLOAD_PACK, retry: true });
    } finally {
      // a press given up leaves the button to the one made after it
      if (downloadAbort.current === controller) {
        downloadAbort.current = undefined;
        setDownload((held) => (held.kind === 'busy' ? { kind: 'idle' } : held));
      }
    }
  };

  const cancelDownload = (): void => {
    downloadAbort.current?.abort();
    downloadAbort.current = undefined;
    press.current = undefined;
    setDownload({ kind: 'idle' });
  };

  /** A pack left behind takes its download with it: the one on its way, what was kept of it and what was said. */
  const dropDownload = (): void => {
    cancelDownload();
    keptPack.current = undefined;
  };

  const send = async (): Promise<void> => {
    if (sendingNow.current || investigationId === null) return;
    sendingNow.current = true;
    begin();
    setSending(true);
    setOutcome({ kind: 'none' });
    // a file asked for is the view as it was at the press, masked or not as it was then
    const wanted = stillAsked({ masked: false });
    const made = askedOnce(state, state.sourceOfInvestigation(investigationId) ?? sourceId);
    asked.current = made;
    if (isPack) {
      await sendPack(investigationId, made);
      return;
    }
    const refs = exportRequestOf(state.visibleGraph(), format, maskOn, summaryToken);
    if (format === 'png') {
      await sendPicture(refs, investigationId, maskOn && !sessionMask ? commands?.capture() : undefined, wanted);
      return;
    }
    const created = await client.createExport(investigationId, refs, key.current);
    if (!created.ok) {
      key.current = keyAfter(created.failure, key.current);
      // a token that is refused is refused as one answer: the dialog says the summary could not be included and the next try goes without it
      const refusedSummary = created.failure.code === 'ACCESS_DENIED' && 'details' in created.failure && created.failure.details?.reason === 'summary-refused';
      if (refusedSummary) {
        setInclude(false);
        rereadAi();
      }
      stopSending(refusedSummary ? { kind: 'summary-refused' } : { kind: 'failed', failure: created.failure });
      return;
    }
    if (!('id' in created.value)) {
      stopSending({ kind: 'picture-failed' });
      return;
    }
    if (!stampedBy(created.value)) return;
    const before = access.standing(asked.current);
    if (isOutOfDate(before)) {
      clear(before, press.current?.unsaved);
      return;
    }
    const downloaded = await client.downloadExport(created.value.id, undefined, state.sourceOfInvestigation(investigationId));
    if (downloaded.ok) {
      if (!(await release(downloaded.value, wanted))) return;
      stopSending({ kind: 'none' });
      onDone?.();
      onClose();
      return;
    }
    sendingNow.current = false;
    setSending(false);
    if (isAccessChanged(downloaded.failure)) {
      onClose();
      onAccessChanged();
      return;
    }
    if (isSourceChanged(downloaded.failure)) {
      onClose();
      onSourceChanged();
      return;
    }
    key.current = newExportKey();
    setOutcome({ kind: 'failed', failure: downloaded.failure });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!sending) onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const failure = outcome.kind === 'failed' ? outcome.failure : undefined;
  const problem = outcome.kind === 'cleared' || outcome.kind === 'withheld' || outcome.kind === 'unsent' ? '' : outcome.kind === 'picture-failed' ? PICTURE_FAILURE : outcome.kind === 'summary-refused' ? SUMMARY_REFUSED : failure === undefined ? '' : failureText(failure);
  const failed = outcome.kind !== 'none';
  const summary = stored?.summary === undefined ? undefined : rows.content(stored.summary);
  const figures = summary === undefined ? undefined : packFiguresLine(summary.detail.captured, summary.detail.absent.map((item) => item.count), EVIDENCE_NOTHING_ABSENT, EVIDENCE_ABSENT_INTRO);
  const created = outcome.kind === 'pack-created';
  // what the pack holds is said only while it may be offered
  const covered = created && held !== 'current';
  const notice: PackNoticeContent | undefined = !isPack || covered ? undefined : sending ? CREATING_NOTICE : outcome.kind === 'pack-created' ? { tone: 'done', title: PACK_CREATED, ...(figures === undefined ? {} : { body: figures }) } : outcome.kind === 'pack-failed' ? packFailureNotice(outcome.failure, viewCountsOf(view)) : undefined;
  // counted as the file counts them: the masked properties of what is exported
  const masked = lock === 'policy' ? maskedFieldCountOf(view.nodes, view.edges) : undefined;
  const maskLine = !maskOn ? 'masking: off' : format === 'png' ? PICTURE_MASKED_LINE : masked !== undefined && masked > 0 ? policyMaskedLine(masked) : FILE_MASKED_LINE;
  const scopeLines = [`scope: ${EXPORT_SCOPE}`, `coverage: ${remainderLine(shown, notRetrieved)}`, maskLine];
  const lines = isPack ? [`source: ${sourceId}`, PACK_CAPTURED_LINE, ...scopeLines, availability.kind === 'available' && availability.keyId !== undefined ? packSignatureLine(availability.keyId) : PACK_SIGNATURE_LINE] : [`source: ${sourceId}`, exportedTimeLine(new Date(opened)), ...scopeLines];

  return createPortal(
    <div className="sheet-scrim export-scrim">
      <div ref={dialog} className="sheet export-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId} aria-describedby={notice === undefined ? previewId : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="export-title">
          <h2 id={headingId} className="sheet-heading">
            {EXPORT_TITLE}
          </h2>
          <button type="button" className="sheet-close" aria-label="Close" onClick={onClose} disabled={sending}>
            <UiIcon name="close-large" />
          </button>
        </div>
        <Coverable>
          <fieldset className={isPack && sending ? 'export-formats export-formats-busy' : 'export-formats'} disabled={sending}>
            <legend>{FORMAT_LABEL}</legend>
            {FORMATS.map((option) => {
              const off = option === 'pack' && availability.kind !== 'available';
              return (
                <label key={option} className={option === 'pack' ? `export-format export-format-pack${off ? ' export-format-locked' : ''}` : 'export-format'}>
                  <input type="radio" name={`${headingId}-format`} value={option} checked={choice === option} disabled={off} aria-describedby={off && availability.kind === 'locked' ? lockedId : undefined} onChange={() => pickChoice(option)} />
                  {off && availability.kind === 'locked' ? <span className="icon icon-lock" aria-hidden="true" /> : null}
                  {CHOICE_NAMES[option]}
                </label>
              );
            })}
          </fieldset>
          {availability.kind === 'locked' ? (
            <p id={lockedId} className="export-pack-unavailable">
              <span className="icon icon-lock" aria-hidden="true" />
              {lockSentence(availability.reason)}
            </p>
          ) : null}
          {notice === undefined && !covered ? (
            <>
            <div id={previewId} className="export-preview">
              <p className="export-preview-heading">{isPack ? PACK_PREVIEW_HEADING : PREVIEW_HEADING}</p>
              <ul className="export-preview-lines">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            {isPack ? null : (
              <div className="export-summary">
                <label className="export-summary-option">
                  <input type="checkbox" className={option.kind === 'offered' ? undefined : 'export-summary-locked'} checked={option.kind === 'offered' && include} disabled={option.kind !== 'offered' || sending} aria-describedby={option.kind === 'disabled' ? summaryId : undefined} onChange={(event) => setInclude(event.target.checked)} />
                  {option.kind === 'offered' ? null : <span className="icon icon-lock" aria-hidden="true" />}
                  {INCLUDE_SUMMARY}
                </label>
                {option.kind === 'disabled' ? (
                  <p id={summaryId} className="export-summary-reason">
                    {option.reason}
                  </p>
                ) : null}
              </div>
            )}
            <MaskButton on={maskOn} lock={lock} fields={masked ?? sensitiveFieldCount(profile, view)} names={sensitiveFieldNames(profile, view)} disabled={sending} forPack={isPack} revealed={state.revealOf(sourceId) !== undefined} onToggle={toggleMask} />
            <p className={isPack ? 'export-footnote export-footnote-pack' : 'export-footnote'}>{isPack ? PACK_FOOTNOTE : FOOTNOTE}</p>
            <p role="status" className="export-problem">
              {problem}
            </p>
            {outcome.kind === 'cleared' ? <ClearedLine text={clearedFileLine(outcome.why, outcome.unsaved)} /> : null}
            {outcome.kind === 'withheld' && held === 'unchecked' ? <HeldUnavailable onRetry={access.reread} /> : null}
            {outcome.kind === 'unsent' ? <HeldUnavailable onRetry={() => void send()} /> : null}
            {outcome.kind === 'withheld' && held === 'current' && outcome.settings === settings ? (
              <button type="button" className="secondary" disabled={saving} onClick={() => void saveAgain(outcome.file)}>
                {downloadLabel(format, maskOn)}
              </button>
            ) : null}
            </>
          ) : (
            <>
              {notice === undefined ? null : <PackNotice notice={notice} />}
              {created && !covered && stored !== undefined ? (
                <>
                  {download.kind === 'refused' ? <ClearedLine text={download.line} /> : null}
                  {download.kind === 'failed' ? <PackNotice notice={{ tone: 'error', title: download.title, ...(download.body === undefined ? {} : { body: download.body }) }} /> : null}
                  <div className="export-pack-links">
                    <Link to={`${INVESTIGATIONS_PATH}?tab=evidence`} onClick={onClose}>
                      {PACK_OPEN}
                    </Link>
                    {download.kind === 'busy' ? null : (
                      <button type="button" disabled={download.kind === 'failed' && !download.retry} onClick={() => void downloadPack()}>
                        {PACK_DOWNLOAD}
                      </button>
                    )}
                  </div>
                </>
              ) : null}
              {created && held === 'unchecked' ? <HeldUnavailable onRetry={access.reread} /> : null}
            </>
          )}
          <div className="export-actions">
            {created && download.kind === 'busy' ? (
              <>
                <button type="button" className="secondary" onClick={cancelDownload}>
                  {CANCEL}
                </button>
                <button type="button" className="primary" aria-disabled="true" aria-busy="true">
                  {PACK_DOWNLOAD_BUSY}
                </button>
              </>
            ) : created ? (
              <button type="button" className="secondary" onClick={onClose}>
                {CLOSE}
              </button>
            ) : (
              <>
                <button type="button" className="secondary" onClick={onClose} disabled={sending}>
                  {CANCEL}
                </button>
                <button type="button" className="primary" disabled={sending || saving || investigationId === null} aria-busy={sending} onClick={() => void send()}>
                  {sending ? (isPack ? CREATING : PREPARING) : (isPack ? notice?.retry === true : failed) ? TRY_AGAIN : isPack ? CREATE_PACK : downloadLabel(format, maskOn)}
                </button>
              </>
            )}
          </div>
        </Coverable>
      </div>
    </div>,
    document.body,
  );
}
