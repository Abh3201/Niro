import { type Engine, TEMPLATES, type Template, type TemplateCategory } from "@niro/engine";
import { useEffect, useMemo, useRef, useState } from "react";

const CATEGORIES: readonly TemplateCategory[] = ["Plan", "Meet", "Diagram", "Strategy"];

/** Each template's picture, drawn once per page: they never change. */
const previews = new Map<string, string | null>();

function previewOf(engine: Engine, template: Template): string | null {
  if (!previews.has(template.id)) {
    const svg = engine.templatePreview(template.build());
    previews.set(
      template.id,
      svg === null ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    );
  }
  return previews.get(template.id) ?? null;
}

/**
 * Ready-made boards to start from (kanban, retrospective, flowchart...),
 * in a modal dialog. Picking one adds its shapes to the board, beside
 * what's there, and closes the dialog.
 */
export function TemplatesDialog({
  engine,
  open,
  onClose,
}: {
  engine: Engine;
  open: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [category, setCategory] = useState<TemplateCategory | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  // Drawn when first opened, so a board that never opens the dialog never draws them.
  const shown = useMemo(
    () =>
      open
        ? TEMPLATES.filter((t) => category === null || t.category === category).map((template) => ({
            template,
            preview: previewOf(engine, template),
          }))
        : [],
    [engine, open, category],
  );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a modal dialog by itself; the click only handles the backdrop.
    <dialog
      ref={dialog}
      className="panel templates"
      aria-labelledby="templates-title"
      data-testid="templates-dialog"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="templates-content">
        <header>
          <h2 id="templates-title">Templates</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <fieldset className="templates-filter">
          <legend className="visually-hidden">Show</legend>
          {[null, ...CATEGORIES].map((c) => (
            <button
              key={c ?? "all"}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
            >
              {c ?? "All"}
            </button>
          ))}
        </fieldset>
        <ul className="templates-grid">
          {shown.map(({ template, preview }) => (
            <li key={template.id}>
              <button
                type="button"
                className="template-card"
                data-testid={`template-${template.id}`}
                onClick={() => {
                  engine.insertTemplate(template.build());
                  onClose();
                }}
              >
                <span className="template-preview">
                  {preview && <img src={preview} alt="" draggable={false} />}
                </span>
                <span className="template-name">{template.name}</span>
                <span className="template-description">{template.description}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
