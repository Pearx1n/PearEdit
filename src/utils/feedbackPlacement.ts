import type { EditorView } from "@codemirror/view";

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type FeedbackPlacement = "bottom" | "top" | "statusbar" | "hidden";

export const FEEDBACK_CAPSULE_HEIGHT = 30;
export const FEEDBACK_EDGE_OFFSET = 15;
export const FEEDBACK_SAFE_MARGIN = 9;
export const FEEDBACK_MIN_WIDTH = 72;
export const FEEDBACK_MAX_WIDTH = 280;

export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function inflateRect(r: RectBox, margin: number): RectBox {
  return {
    left: r.left - margin,
    top: r.top - margin,
    right: r.right + margin,
    bottom: r.bottom + margin,
  };
}

/**
 * Pure 4-tier smart avoidance placement solver:
 * 1. Bottom horizontal center of editor viewport (15px above bottom edge, >= 9px clearance)
 * 2. Top horizontal center of editor viewport (15px below top edge, >= 9px clearance)
 * 3. Inline inside the StatusBar (when status bar is visible)
 * 4. Silent ("hidden") in Zen Mode when status bar is hidden and no safe whitespace exists
 *    (except critical readonly/error warnings which still fall back to "top").
 */
export function chooseFeedbackPlacement(
  hostRect: RectBox,
  capsuleWidth: number,
  occupiedRects: RectBox[],
  options: {
    zenMode: boolean;
    isCritical?: boolean;
  }
): FeedbackPlacement {
  const hostWidth = Math.max(0, hostRect.right - hostRect.left);
  const hostHeight = Math.max(0, hostRect.bottom - hostRect.top);
  const effectiveWidth = Math.min(
    FEEDBACK_MAX_WIDTH,
    Math.max(FEEDBACK_MIN_WIDTH, capsuleWidth),
    Math.max(0, hostWidth - 16)
  );

  // If viewport is too small to host a floating capsule cleanly, degrade directly
  const canFloat =
    hostWidth >= FEEDBACK_MIN_WIDTH + 16 &&
    hostHeight >= FEEDBACK_CAPSULE_HEIGHT + FEEDBACK_EDGE_OFFSET * 2 + FEEDBACK_SAFE_MARGIN;

  if (canFloat) {
    const centerLeft = hostRect.left + (hostWidth - effectiveWidth) / 2;
    const centerRight = centerLeft + effectiveWidth;

    const bottomCandidate: RectBox = {
      left: centerLeft,
      right: centerRight,
      top: hostRect.bottom - FEEDBACK_EDGE_OFFSET - FEEDBACK_CAPSULE_HEIGHT,
      bottom: hostRect.bottom - FEEDBACK_EDGE_OFFSET,
    };
    const bottomSafe = inflateRect(bottomCandidate, FEEDBACK_SAFE_MARGIN);
    const bottomBlocked = occupiedRects.some((occ) => rectsIntersect(bottomSafe, occ));
    if (!bottomBlocked) {
      return "bottom";
    }

    const topCandidate: RectBox = {
      left: centerLeft,
      right: centerRight,
      top: hostRect.top + FEEDBACK_EDGE_OFFSET,
      bottom: hostRect.top + FEEDBACK_EDGE_OFFSET + FEEDBACK_CAPSULE_HEIGHT,
    };
    const topSafe = inflateRect(topCandidate, FEEDBACK_SAFE_MARGIN);
    const topBlocked = occupiedRects.some((occ) => rectsIntersect(topSafe, occ));
    if (!topBlocked) {
      return "top";
    }
  }

  if (!options.zenMode) {
    return "statusbar";
  }

  return options.isCritical ? "top" : "hidden";
}

/**
 * Collect real bounding boxes of visible text (including wrapped visual lines),
 * cursor/selection, active IME composition area, and floating overlays inside the editor host.
 * Never scrolls the editor or alters layout.
 */
export function collectOccupiedEditorRects(
  hostEl: HTMLElement | null,
  view: EditorView | null
): RectBox[] {
  if (!hostEl) return [];
  const hostRect = hostEl.getBoundingClientRect();
  const occupied: RectBox[] = [];

  const pushIfVisible = (r: DOMRect | { left: number; top: number; right: number; bottom: number } | null) => {
    if (!r) return;
    if (r.right <= r.left && r.bottom <= r.top) return;
    if (r.bottom < hostRect.top || r.top > hostRect.bottom) return;
    if (r.right < hostRect.left || r.left > hostRect.right) return;
    occupied.push({
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    });
  };

  // 1. Floating overlays (FindReplaceBar, GotoLineBar, Update banner)
  const overlays = hostEl.querySelectorAll<HTMLElement>("[data-pear-overlay]");
  overlays.forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      pushIfVisible(r);
    }
  });

  if (!view) return occupied;

  // 2. Active cursor(s), selection endpoints, and IME candidate buffer zone
  const sel = view.state.selection;
  for (const range of sel.ranges) {
    const headCoords = view.coordsAtPos(range.head);
    if (headCoords) {
      pushIfVisible({
        left: headCoords.left - 4,
        top: headCoords.top,
        right: headCoords.right + 4,
        bottom: headCoords.bottom,
      });
      // Reserve extra clearance beneath/around active IME composition so candidate window is never covered
      if (view.composing) {
        pushIfVisible({
          left: headCoords.left - 24,
          top: headCoords.top - 4,
          right: headCoords.right + 220,
          bottom: headCoords.bottom + 48,
        });
      }
    }
    if (!range.empty) {
      const fromCoords = view.coordsAtPos(range.from);
      const toCoords = view.coordsAtPos(range.to);
      if (fromCoords) pushIfVisible(fromCoords);
      if (toCoords) pushIfVisible(toCoords);
      if (fromCoords && toCoords && Math.abs(fromCoords.top - toCoords.top) < 4) {
        pushIfVisible({
          left: Math.min(fromCoords.left, toCoords.left),
          top: Math.min(fromCoords.top, toCoords.top),
          right: Math.max(fromCoords.right, toCoords.right),
          bottom: Math.max(fromCoords.bottom, toCoords.bottom),
        });
      }
    }
  }

  // 3. Visible rendered visual lines (handles soft-wrapped lines accurately via Range.getClientRects)
  const lineEls = view.contentDOM.querySelectorAll<HTMLElement>(".cm-line");
  const rangeObj = typeof document !== "undefined" ? document.createRange() : null;

  for (let i = 0; i < lineEls.length; i++) {
    const lineEl = lineEls[i];
    const lineBox = lineEl.getBoundingClientRect();
    if (lineBox.bottom < hostRect.top || lineBox.top > hostRect.bottom) {
      continue;
    }

    const hasText = (lineEl.textContent ?? "").trim().length > 0;
    if (!hasText) continue;

    if (rangeObj && lineEl.firstChild) {
      try {
        rangeObj.selectNodeContents(lineEl);
        const clientRects = rangeObj.getClientRects();
        if (clientRects.length > 0) {
          for (let j = 0; j < clientRects.length; j++) {
            const cr = clientRects[j];
            if (cr.width > 0.5 && cr.height > 0.5) {
              pushIfVisible(cr);
            }
          }
          continue;
        }
      } catch {
        // Fallback to line element box below
      }
    }

    pushIfVisible(lineBox);
  }

  return occupied;
}
