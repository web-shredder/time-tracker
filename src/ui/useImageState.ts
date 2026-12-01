"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";

type State = "loading" | "loaded" | "failed";

/**
 * Load state of one image URL. It also reads the image once after mount, because an image the
 * server rendered can finish or fail before React attaches its load and error handlers.
 */
export function useImageState(src: string | null | undefined) {
  const [entry, setEntry] = useState<{ src: string | null | undefined; state: State }>({ src, state: "loading" });
  const imgRef = useRef<HTMLImageElement>(null);
  // A new URL starts over.
  const state: State = entry.src === src ? entry.state : "loading";

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    setEntry({ src, state: img.naturalWidth > 0 ? "loaded" : "failed" });
  }, [src]);

  const onLoad = useCallback(() => setEntry({ src, state: "loaded" }), [src]);
  const onError = useCallback(() => setEntry({ src, state: "failed" }), [src]);
  return { state, imgRef, onLoad, onError };
}
