/** The palette of a banner; `caution` is the amber the frames draw for a state of the investigation or of its export. */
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
  /** Draws the chip of a state banner in the accent colors, as the frames draw a state that comes from who the person is. */
  readonly accentChip?: boolean;
  readonly headline: string;
  readonly text: string;
  /** Says that the loaded graph is still there, so it is neither drawn nor announced while the graph is covered; it stays the banner. */
  readonly saysGraphShown?: boolean;
  readonly sideLabel?: string;
  readonly actions: readonly BannerAction[];
  /** Draws the banner in the layout the frames give a state of the investigation or of its export; a banner of a request keeps the request layout. */
  readonly state?: boolean;
  /** A standing state that gives way to the Running state of a request, and comes back when that ends. */
  readonly yields?: boolean;
  /** Whether the banner has a Dismiss button; a state of a request still in flight sets it to false. */
  readonly dismissible?: boolean;
  /** Moves the focus to the banner when it first appears, for a state the person must act on before they go on. */
  readonly moveFocus?: boolean;
  /** Runs when the person dismisses the banner with its Dismiss button. */
  readonly onDismiss?: () => void;
  /** Announces an update of the banner already on screen; a new banner is always announced. */
  readonly announce?: boolean;
}
