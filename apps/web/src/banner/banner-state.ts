/** The colour of a banner: `caution` is the amber of what the frames draw so (a source changed, a mapping changed, a change in another tab, a refused export), `neutral` the grey of a closed or archived investigation and of a request that is running, `warning` and `danger` the other requests. Whether it is drawn as a state of the investigation is `state`. */
export type BannerTone = 'neutral' | 'warning' | 'caution' | 'danger';

export interface BannerAction {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  /** Draws the button as the primary action of the banner. */
  readonly primary?: boolean;
  /** Draws the button in the colour of a destructive action. */
  readonly danger?: boolean;
}

export interface BannerState {
  /** The same ID updates the banner on screen in place; a new one replaces it. */
  readonly id: string;
  readonly tone: BannerTone;
  readonly chip: string;
  readonly headline: string;
  readonly text: string;
  readonly sideLabel?: string;
  readonly actions: readonly BannerAction[];
  /** A state of the investigation or of its export (closed, archived, source or mapping changed, changed elsewhere, a refused export), drawn as the frames of those states draw it: the height, chip and action sizes; a banner of a request in flight is not. */
  readonly state?: boolean;
  /** Whether the banner has a Dismiss button; a state of a request still in flight sets it to false. */
  readonly dismissible?: boolean;
  /** Moves the focus to the banner when it first appears, for a state the person must act on before they go on. */
  readonly moveFocus?: boolean;
  /** Runs when the person dismisses the banner with its Dismiss button. */
  readonly onDismiss?: () => void;
  /** Announces an update of the banner already on screen; a new banner is always announced. */
  readonly announce?: boolean;
}
