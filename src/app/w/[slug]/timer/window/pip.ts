// The browser side of the timer window: Document Picture-in-Picture where the browser has it
// (Chrome and Edge 116+, Firefox 151+), and a small ordinary window elsewhere (Safari).
//
// A Picture-in-Picture window is a blank same-origin document that stays on top of other windows,
// cannot be navigated and never outlives its opener. It starts without styles, so the opener's
// stylesheets are cloned into it and kept in step (Next adds style tags as routes load), and the
// root element's class (the font variables) and data-theme are mirrored.

type PipApi = {
  requestWindow(options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
    preferInitialWindowPlacement?: boolean;
  }): Promise<Window>;
  window: Window | null;
};

function pipApi(): PipApi | null {
  if (typeof window === "undefined") return null;
  return ((window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture ?? null) as PipApi | null;
}

export type WindowSupport = "pip" | "popup" | "none";

/** What this browser can open. Phones and narrow screens get none: the button is hidden there. */
export function windowSupport(): WindowSupport {
  if (typeof window === "undefined") return "none";
  if (window.matchMedia("(max-width: 767px), (pointer: coarse) and (hover: none)").matches) return "none";
  return pipApi() ? "pip" : "popup";
}

const STYLE_NODES = 'style, link[rel="stylesheet"]';

function cloneStyle(node: Element, into: Document): Element {
  if (node instanceof HTMLLinkElement) {
    const link = into.createElement("link");
    link.rel = "stylesheet";
    link.href = node.href;
    if (node.media) link.media = node.media;
    return link;
  }
  const style = into.createElement("style");
  for (const attr of Array.from(node.attributes)) style.setAttribute(attr.name, attr.value);
  style.textContent = node.textContent;
  return style;
}

/**
 * Copies the opener's styles, font variables and theme into `target` and keeps them in step.
 * Returns a function that stops following the opener.
 */
export function mirrorDocument(target: Window, title: string): () => void {
  const from = document;
  const to = target.document;
  to.title = title;

  const meta = to.createElement("meta");
  meta.name = "color-scheme";
  meta.content = "light dark";
  to.head.append(meta);

  // Each opener style node and its copy, so a removed or changed node is removed or changed here.
  const copies = new Map<Element, Element>();
  const add = (node: Element) => {
    if (copies.has(node)) return;
    const copy = cloneStyle(node, to);
    copies.set(node, copy);
    to.head.append(copy);
  };
  from.querySelectorAll(STYLE_NODES).forEach(add);

  const syncRoot = () => {
    to.documentElement.className = from.documentElement.className;
    to.documentElement.lang = from.documentElement.lang || "en";
    const theme = from.documentElement.getAttribute("data-theme");
    if (theme) to.documentElement.setAttribute("data-theme", theme);
    else to.documentElement.removeAttribute("data-theme");
  };
  syncRoot();

  const styles = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (n instanceof Element && n.matches(STYLE_NODES)) add(n);
      });
      r.removedNodes.forEach((n) => {
        if (n instanceof Element && copies.has(n)) {
          copies.get(n)!.remove();
          copies.delete(n);
        }
      });
      // A style tag rewritten in place (CSS edits in development).
      const owner = r.target instanceof Element ? r.target.closest("style") : r.target.parentElement?.closest("style");
      if (owner && copies.has(owner)) copies.get(owner)!.textContent = owner.textContent;
    }
  });
  styles.observe(from.head, { childList: true, subtree: true, characterData: true });
  const root = new MutationObserver(syncRoot);
  root.observe(from.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "lang"] });

  return () => {
    styles.disconnect();
    root.disconnect();
  };
}

/**
 * Opens the Picture-in-Picture window. Rejects without a user gesture, so callers outside a click
 * catch and ignore the refusal.
 */
export async function openPip(size: { width: number; height: number }): Promise<Window> {
  const api = pipApi();
  if (!api) throw new Error("Document Picture-in-Picture is not available.");
  return api.requestWindow({ width: size.width, height: size.height });
}

/** The open Picture-in-Picture window of this tab, if any. */
export function currentPip(): Window | null {
  return pipApi()?.window ?? null;
}

/** Resizes the window when the browser allows it (it needs a user gesture); otherwise leaves it. */
export function tryResize(win: Window | null | undefined, size: { width: number; height: number }) {
  if (!win) return;
  try {
    // Keep a width the person chose; change only the height the view needs.
    const dh = size.height - win.innerHeight;
    if (Math.abs(dh) > 2) win.resizeBy(0, dh);
  } catch {
    // Refused without a user gesture: the layout is fluid, so the window still works at its size.
  }
}

/** Opens the small ordinary window used where Picture-in-Picture is not available. */
export function openPopup(slug: string, size: { width: number; height: number }): Window | null {
  const left = Math.max(0, window.screenX + window.outerWidth - size.width - 40);
  const top = Math.max(0, window.screenY + 80);
  return window.open(
    `/timer-window/${encodeURIComponent(slug)}`,
    `timer-window-${slug}`,
    `popup,width=${size.width},height=${size.height},left=${left},top=${top}`,
  );
}
