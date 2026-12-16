import type { DocStore, Shape } from "@niro/doc";

/**
 * A document that only holds `shapes` and never changes: for drawing
 * shapes that aren't on any board, such as a template's preview.
 */
export function staticDoc(shapes: readonly Shape[]): DocStore {
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  return {
    readOnly: true,
    get: (id) => byId.get(id),
    all: () => byId.values(),
    transact() {
      throw new Error("A static document can't be changed");
    },
    subscribe: () => () => {},
    checkpoint() {},
    holdStep: () => () => {},
    undo() {},
    redo() {},
    canUndo: () => false,
    canRedo: () => false,
  };
}
