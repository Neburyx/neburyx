/** `caution` is the amber of a state of the investigation or of its export (closed elsewhere, changed, refused); `warning` keeps the look the banners of a request have. */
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
  /** A state of the investigation itself (closed, archived, source changed, changed elsewhere), drawn as the frames of those states draw it; a banner of a request is not. */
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
