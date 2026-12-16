import { GEOS, type Geo } from "@niro/doc";
import { GEO_NAMES } from "@niro/engine";
import { GeoIcon } from "./icons";

/**
 * Every outline a shape can take, as a grid of buttons: in the toolbar, to
 * pick what the shape tool draws; in the selection bar, to change the
 * selected shapes'.
 */
export function ShapePicker({
  selected,
  onPick,
  testPrefix,
}: {
  /** The outline shown as chosen, or null for none (a mixed selection). */
  selected: Geo | null;
  onPick(geo: Geo): void;
  /** Test ids are `<prefix>-<geo>`. */
  testPrefix: string;
}) {
  return (
    <fieldset className="shape-picker">
      <legend className="visually-hidden">Shapes</legend>
      {GEOS.map((geo) => (
        <button
          key={geo}
          type="button"
          aria-pressed={selected === geo}
          aria-label={GEO_NAMES[geo]}
          title={GEO_NAMES[geo]}
          data-testid={`${testPrefix}-${geo}`}
          onClick={() => onPick(geo)}
        >
          <GeoIcon geo={geo} />
        </button>
      ))}
    </fieldset>
  );
}
