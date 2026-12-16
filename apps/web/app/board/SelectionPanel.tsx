import {
  ALIGNS,
  COLORS,
  type ColorName,
  DASHES,
  FILLS,
  type Fill,
  FONTS,
  type FontName,
  type FontSize,
  HEADS,
  type LineRoute,
  REACTION_NAMES,
  REACTIONS,
  ROUTES,
  THICKNESSES,
  VALIGNS,
} from "@niro/doc";
import {
  DARK_PALETTE,
  type Engine,
  FONT_FAMILIES,
  GEO_NAMES,
  LIGHT_PALETTE,
  type Palette,
  type ReactionSummary,
  type TextStyle,
} from "@niro/engine";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AlignIcon,
  ArrangeIcon,
  BringForwardIcon,
  BringToFrontIcon,
  DuplicateIcon,
  FillIcon,
  GeoIcon,
  GroupIcon,
  HeadSampleIcon,
  LockIcon,
  RouteSampleIcon,
  SendBackwardIcon,
  SendToBackIcon,
  ShapesIcon,
  StrokeSampleIcon,
  TextFormatIcon,
  TrashIcon,
  UngroupIcon,
  UnlockIcon,
  VerticalAlignIcon,
} from "./icons";
import { MenuButton } from "./MenuButton";
import { ShapePicker } from "./ShapePicker";
import { useDarkTheme } from "./theme";
import { useEngineState } from "./useEngineState";

const NO_SELECTION: readonly string[] = [];
const TEXT_BAR_KEY = "niro.textBar";

type TextBarChoice = "open" | "closed";

function storedTextBar(): TextBarChoice | null {
  try {
    const saved = localStorage.getItem(TEXT_BAR_KEY);
    return saved === "open" || saved === "closed" ? saved : null;
  } catch {
    return null;
  }
}

function rememberTextBar(choice: TextBarChoice) {
  try {
    localStorage.setItem(TEXT_BAR_KEY, choice);
  } catch {
    // Not remembered; the bar starts open again next visit.
  }
}

/**
 * Whether the text formatting bar is open. The first time a browser selects
 * text the bar shows, so people find it; after that it starts folded away
 * behind one button in the selection bar, until someone opens it and so
 * chooses to keep it open.
 */
function useTextBar(showing: boolean): [open: boolean, toggle: () => void] {
  const [choice, setChoice] = useState(storedTextBar);
  const shown = useRef(false);
  useEffect(() => {
    if (choice !== null) return;
    if (showing && !shown.current) {
      shown.current = true;
      // Folded on the next visit even if this one ends with text still selected.
      rememberTextBar("closed");
    } else if (!showing && shown.current) {
      setChoice("closed");
    }
  }, [showing, choice]);
  const open = choice !== "closed";
  const toggle = useCallback(() => {
    const next = open ? "closed" : "open";
    setChoice(next);
    rememberTextBar(next);
  }, [open]);
  return [open, toggle];
}
const NO_REACTIONS: readonly ReactionSummary[] = [];

/**
 * Color, order, grouping, duplicate and delete for the selected shapes.
 * Hidden when nothing is selected.
 */
export function SelectionPanel({ engine }: { engine: Engine }) {
  const selection = useEngineState(engine, (s) => s.selection, NO_SELECTION);
  const color = useEngineState(engine, (s) => s.selectionColor, null);
  const canGroup = useEngineState(engine, (s) => s.canGroup, false);
  const canUngroup = useEngineState(engine, (s) => s.canUngroup, false);
  const readOnly = useEngineState(engine, (s) => s.readOnly, false);
  const reactions = useEngineState(engine, (s) => s.selectionReactions, NO_REACTIONS);
  const locked = useEngineState(engine, (s) => s.selectionLocked, false);
  const line = useEngineState(engine, (s) => s.selectionLine, null);
  const text = useEngineState(engine, (s) => s.selectionText, null);
  const outline = useEngineState(engine, (s) => s.selectionOutline, null);
  const arrangeable = useEngineState(engine, (s) => s.arrangeable, 0);
  // Swatches show each color the way the board draws it in this theme.
  const palette = useDarkTheme() ? DARK_PALETTE : LIGHT_PALETTE;
  const hasText = text !== null && selection.length > 0 && !readOnly && !locked;
  const [textBarOpen, toggleTextBar] = useTextBar(hasText);
  if (selection.length === 0 || readOnly) return null;

  const reactionButtons = (
    <fieldset className="reactions">
      <legend className="visually-hidden">Reactions</legend>
      {REACTION_NAMES.map((name) => {
        const summary = reactions.find((r) => r.reaction === name);
        return (
          <button
            key={name}
            type="button"
            aria-pressed={summary?.mine ?? false}
            aria-label={`React ${name}${summary ? `, ${summary.count}` : ""}`}
            title={`React ${name}`}
            data-testid={`react-${name}`}
            className="reaction"
            onClick={() => engine.toggleReaction(name)}
          >
            <span aria-hidden="true">{REACTIONS[name]}</span>
            {summary && <span className="reaction-count">{summary.count}</span>}
          </button>
        );
      })}
    </fieldset>
  );

  // Locked shapes can be unlocked, copied and reacted to; nothing else changes them.
  if (locked)
    return (
      <div className="panel selection-panel" role="toolbar" aria-label="Selection (locked)">
        <button
          type="button"
          aria-label="Unlock"
          title="Unlock (Shift Alt L)"
          data-testid="unlock"
          onClick={engine.toggleLock}
        >
          <UnlockIcon />
        </button>
        <span className="divider" />
        {reactionButtons}
        <span className="divider" />
        <button
          type="button"
          aria-label="Duplicate"
          title="Duplicate (Ctrl D)"
          data-testid="duplicate"
          onClick={engine.duplicateSelection}
        >
          <DuplicateIcon />
        </button>
      </div>
    );

  return (
    <>
      <div className="panel selection-panel" role="toolbar" aria-label="Selection">
        <fieldset className="swatches">
          <legend className="visually-hidden">Color</legend>
          {COLORS.map((name: ColorName) => (
            <button
              key={name}
              type="button"
              aria-pressed={color === name}
              aria-label={name}
              title={name}
              data-testid={`color-${name}`}
              className="swatch"
              style={{ background: palette.solid[name] }}
              onClick={() => engine.setSelectionColor(name)}
            />
          ))}
        </fieldset>
        {outline && (
          <>
            <span className="divider" />
            <MenuButton
              label={`Shape: ${outline.geo ? GEO_NAMES[outline.geo] : "mixed"}`}
              title="Change the shape"
              icon={outline.geo ? <GeoIcon geo={outline.geo} /> : <ShapesIcon />}
              testId="outline-menu"
              side="below"
            >
              {(close) => (
                <ShapePicker
                  selected={outline.geo}
                  testPrefix="outline"
                  onPick={(geo) => {
                    engine.setOutlineStyle({ geo });
                    close();
                  }}
                />
              )}
            </MenuButton>
            <fieldset className="swatches">
              <legend className="visually-hidden">Fill</legend>
              {FILLS.map((fill: Fill) => (
                <button
                  key={fill}
                  type="button"
                  aria-pressed={outline.fill === fill}
                  aria-label={FILL_LABELS[fill]}
                  title={FILL_LABELS[fill]}
                  data-testid={`fill-${fill}`}
                  onClick={() => engine.setOutlineStyle({ fill })}
                >
                  <FillIcon fill={fill} />
                </button>
              ))}
            </fieldset>
          </>
        )}
        {text && (
          <>
            <span className="divider" />
            <button
              type="button"
              aria-expanded={textBarOpen}
              aria-controls="text-panel"
              aria-label="Text formatting"
              title={
                textBarOpen
                  ? "Hide text formatting"
                  : "Text formatting: font, size, style, alignment and color"
              }
              data-testid="text-format-toggle"
              className={textBarOpen ? "active" : undefined}
              // While typing, the bar opens for the words being typed.
              onMouseDown={keepFocus}
              onClick={toggleTextBar}
            >
              <TextFormatIcon />
            </button>
          </>
        )}
        <span className="divider" />
        <button
          type="button"
          aria-label="Bring to front"
          title="Bring to front (Shift ])"
          data-testid="bring-to-front"
          onClick={() => engine.reorderSelection("front")}
        >
          <BringToFrontIcon />
        </button>
        <button
          type="button"
          aria-label="Bring forward"
          title="Bring forward (])"
          onClick={() => engine.reorderSelection("forward")}
        >
          <BringForwardIcon />
        </button>
        <button
          type="button"
          aria-label="Send backward"
          title="Send backward ([)"
          onClick={() => engine.reorderSelection("backward")}
        >
          <SendBackwardIcon />
        </button>
        <button
          type="button"
          aria-label="Send to back"
          title="Send to back (Shift [)"
          data-testid="send-to-back"
          onClick={() => engine.reorderSelection("back")}
        >
          <SendToBackIcon />
        </button>
        {arrangeable >= 2 && (
          <MenuButton
            label="Align and arrange"
            title="Align, space evenly, or tidy into a grid"
            icon={<ArrangeIcon action="left" />}
            testId="arrange-menu"
            side="below"
          >
            {(close) => (
              <fieldset className="shape-picker arrange-picker">
                <legend className="visually-hidden">Align and arrange</legend>
                {ARRANGE_ACTIONS.map(({ action, label, keys }) => (
                  <button
                    key={action}
                    type="button"
                    aria-label={label}
                    title={`${label} (${keys})`}
                    data-testid={`arrange-${action}`}
                    disabled={(action === "horizontal" || action === "vertical") && arrangeable < 3}
                    onClick={() => {
                      if (action === "tidy") engine.tidySelection();
                      else if (action === "horizontal" || action === "vertical")
                        engine.distributeSelection(action);
                      else engine.alignSelection(action);
                      close();
                    }}
                  >
                    <ArrangeIcon action={action} />
                  </button>
                ))}
              </fieldset>
            )}
          </MenuButton>
        )}
        {(canGroup || canUngroup) && <span className="divider" />}
        {canGroup && (
          <button
            type="button"
            aria-label="Group"
            title="Group (Ctrl G)"
            data-testid="group"
            onClick={engine.groupSelection}
          >
            <GroupIcon />
          </button>
        )}
        {canUngroup && (
          <button
            type="button"
            aria-label="Ungroup"
            title="Ungroup (Ctrl Shift G)"
            data-testid="ungroup"
            onClick={engine.ungroupSelection}
          >
            <UngroupIcon />
          </button>
        )}
        <span className="divider" />
        <span className="divider" />
        {reactionButtons}
        <span className="divider" />
        <button
          type="button"
          aria-label="Duplicate"
          title="Duplicate (Ctrl D)"
          data-testid="duplicate"
          onClick={engine.duplicateSelection}
        >
          <DuplicateIcon />
        </button>
        <button
          type="button"
          aria-label="Lock"
          title="Lock (Shift Alt L)"
          data-testid="lock"
          onClick={engine.toggleLock}
        >
          <LockIcon />
        </button>
        <button
          type="button"
          aria-label="Delete"
          title="Delete (Del)"
          data-testid="delete"
          onClick={engine.deleteSelection}
        >
          <TrashIcon />
        </button>
      </div>
      {line && (
        <div className="panel selection-panel line-panel" role="toolbar" aria-label="Line style">
          <fieldset className="line-style">
            <legend className="visually-hidden">Line style</legend>
            {DASHES.map((dash) => (
              <button
                key={dash}
                type="button"
                aria-pressed={line.dash === dash}
                aria-label={dash}
                title={`Line: ${dash}`}
                data-testid={`dash-${dash}`}
                onClick={() => engine.setLineStyle({ dash })}
              >
                <StrokeSampleIcon dash={dash === "solid" ? undefined : dash} />
              </button>
            ))}
            <span className="divider" />
            {THICKNESSES.map((thickness, i) => (
              <button
                key={thickness}
                type="button"
                aria-pressed={line.thickness === thickness}
                aria-label={thickness}
                title={`Thickness: ${thickness}`}
                data-testid={`thickness-${thickness}`}
                onClick={() => engine.setLineStyle({ thickness })}
              >
                <StrokeSampleIcon width={[1, 2, 4][i]} />
              </button>
            ))}
            {line.routable && (
              <>
                <span className="divider" />
                {ROUTES.map((route) => (
                  <button
                    key={route}
                    type="button"
                    aria-pressed={line.route === route}
                    aria-label={`${route} arrow`}
                    title={ROUTE_TITLES[route]}
                    data-testid={`route-${route}`}
                    onClick={() => engine.setLineStyle({ route })}
                  >
                    <RouteSampleIcon route={route} />
                  </button>
                ))}
              </>
            )}
            <span className="divider" />
            {HEADS.map((head) => (
              <button
                key={head}
                type="button"
                aria-pressed={line.head === head}
                aria-label={`arrowheads: ${head}`}
                title={`Arrowheads: ${head === "none" ? "none" : head === "both" ? "both ends" : `${head} only`}`}
                data-testid={`head-${head}`}
                onClick={() => engine.setLineStyle({ head })}
              >
                <HeadSampleIcon head={head} />
              </button>
            ))}
          </fieldset>
        </div>
      )}
      {text && textBarOpen && <TextPanel engine={engine} text={text} palette={palette} />}
    </>
  );
}

const ARRANGE_ACTIONS = [
  { action: "left", label: "Align left", keys: "Alt A" },
  { action: "center", label: "Align centers across", keys: "Alt H" },
  { action: "right", label: "Align right", keys: "Alt D" },
  { action: "top", label: "Align top", keys: "Alt W" },
  { action: "middle", label: "Align middles", keys: "Alt V" },
  { action: "bottom", label: "Align bottom", keys: "Alt S" },
  { action: "horizontal", label: "Space evenly across", keys: "Alt Shift H" },
  { action: "vertical", label: "Space evenly down", keys: "Alt Shift V" },
  { action: "tidy", label: "Tidy into a grid", keys: "Alt Shift T" },
] as const;

const FILL_LABELS: Record<Fill, string> = {
  solid: "Fill: solid",
  light: "Fill: light, with an edge",
  none: "No fill, edge only",
};

const ROUTE_TITLES: Record<LineRoute, string> = {
  straight: "Straight",
  elbow: "Elbow: right angles around shapes",
  curve: "Curved",
};

const FONT_LABELS: Record<FontName, string> = {
  sans: "Sans",
  serif: "Serif",
  mono: "Mono",
  hand: "Hand",
};
/** Sizes offered, in world units; any other size set elsewhere is offered too. */
const FONT_SIZES = [12, 16, 20, 24, 32, 48, 64, 96, 128];

/** Keeps the text editor open when a button is pressed while typing: the change is for the shape being edited. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * Font, size, bold, italic, underline, strikethrough, alignment and text
 * color. For selected shapes, each applies to all of their text; while
 * typing, to the selected words (alignment: to their paragraphs), or with
 * nothing selected, to what's typed next. The panel keeps the editor open
 * (`data-keeps-editor`): its dropdowns take focus, and give it back.
 */
function TextPanel({
  engine,
  text,
  palette,
}: {
  engine: Engine;
  text: TextStyle;
  palette: Palette;
}) {
  const sizes =
    typeof text.fontSize === "number" && !FONT_SIZES.includes(text.fontSize)
      ? [...FONT_SIZES, text.fontSize].sort((a, b) => a - b)
      : FONT_SIZES;
  const toggles = [
    { style: "bold", label: "Bold", key: "Ctrl B", glyph: <b>B</b> },
    { style: "italic", label: "Italic", key: "Ctrl I", glyph: <i>I</i> },
    { style: "underline", label: "Underline", key: "Ctrl U", glyph: <u>U</u> },
    { style: "strike", label: "Strikethrough", key: "", glyph: <s>S</s> },
  ] as const;
  return (
    <div
      id="text-panel"
      className="panel selection-panel text-panel"
      role="toolbar"
      aria-label="Text"
      data-keeps-editor=""
    >
      <select
        aria-label="Font"
        title="Font"
        data-testid="text-font"
        value={text.font ?? ""}
        onChange={(event) => engine.setTextStyle({ font: event.target.value as FontName })}
      >
        {text.font === null && (
          <option value="" disabled>
            Mixed
          </option>
        )}
        {FONTS.map((font) => (
          <option key={font} value={font} style={{ fontFamily: FONT_FAMILIES[font] }}>
            {FONT_LABELS[font]}
          </option>
        ))}
      </select>
      <select
        aria-label="Font size"
        title="Font size (in a shape, the largest: longer text still shrinks to fit)"
        data-testid="text-size"
        value={text.fontSize === null ? "" : String(text.fontSize)}
        onChange={(event) => {
          const value = event.target.value;
          const fontSize: FontSize = value === "auto" ? "auto" : Number(value);
          engine.setTextStyle({ fontSize });
        }}
      >
        {text.fontSize === null && (
          <option value="" disabled>
            Mixed
          </option>
        )}
        <option value="auto">Auto</option>
        {sizes.map((size) => (
          <option key={size} value={String(size)}>
            {size}
          </option>
        ))}
      </select>
      <span className="divider" />
      {toggles.map(({ style, label, key, glyph }) => (
        <button
          key={style}
          type="button"
          aria-pressed={text[style] === true}
          aria-label={label}
          title={key ? `${label} (${key})` : label}
          data-testid={`text-${style}`}
          className="text-toggle"
          onMouseDown={keepFocus}
          onClick={() => engine.toggleTextStyle(style)}
        >
          {glyph}
        </button>
      ))}
      <span className="divider" />
      {ALIGNS.map((align) => (
        <button
          key={align}
          type="button"
          aria-pressed={text.align === align}
          aria-label={`Align ${align}`}
          title={`Align ${align}`}
          data-testid={`text-align-${align}`}
          onMouseDown={keepFocus}
          onClick={() => engine.setTextStyle({ align })}
        >
          <AlignIcon align={align} />
        </button>
      ))}
      {text.boxes && (
        <>
          <span className="divider" />
          {VALIGNS.map((valign) => (
            <button
              key={valign}
              type="button"
              aria-pressed={text.valign === valign}
              aria-label={`Text at ${valign}`}
              title={`Text at the ${valign}`}
              data-testid={`text-valign-${valign}`}
              onMouseDown={keepFocus}
              onClick={() => engine.setTextStyle({ valign })}
            >
              <VerticalAlignIcon valign={valign} />
            </button>
          ))}
        </>
      )}
      <span className="divider" />
      <fieldset className="swatches">
        <legend className="visually-hidden">Text color</legend>
        {text.boxes && (
          <button
            type="button"
            aria-pressed={text.textColor === "auto"}
            aria-label="Text color: automatic"
            title="Text color: automatic"
            data-testid="text-color-auto"
            className="swatch swatch-auto"
            onMouseDown={keepFocus}
            onClick={() => engine.setTextStyle({ textColor: "auto" })}
          >
            A
          </button>
        )}
        {COLORS.map((name: ColorName) => (
          <button
            key={name}
            type="button"
            aria-pressed={text.textColor === name}
            aria-label={`Text color: ${name}`}
            title={`Text color: ${name}`}
            data-testid={`text-color-${name}`}
            className="swatch"
            style={{ background: palette.solid[name] }}
            onMouseDown={keepFocus}
            onClick={() => engine.setTextStyle({ textColor: name })}
          />
        ))}
      </fieldset>
    </div>
  );
}
