/**
 * Lazy scene chunk for the Masbate shipyard (see ../registry.js): mounts the plain three.js
 * module into a div and disposes it on unmount. All UI lives in ShipyardViewport.jsx.
 */
import { useEffect, useRef } from "react";
import { mount } from "./shipyardWorld";

export default function ShipyardScene({ className, apiRef, onProgress, onReady, onError, onView, onFocusChange }) {
  const containerRef = useRef(null);
  const callbacksRef = useRef({});
  // Declared before the mount effect so it runs first on the initial commit.
  useEffect(() => {
    callbacksRef.current = { onProgress, onReady, onError, onView, onFocusChange };
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const forward = (name) => (...args) => callbacksRef.current[name]?.(...args);
    let api;
    try {
      api = mount(container, {
        onProgress: forward("onProgress"),
        onReady: forward("onReady"),
        onError: forward("onError"),
        onView: forward("onView"),
        onFocusChange: forward("onFocusChange"),
      });
    } catch (error) {
      console.error("[spaces/masbate-shipyard] WebGL init failed:", error);
      callbacksRef.current.onError?.("webgl");
      return undefined;
    }
    if (apiRef) apiRef.current = api;
    if (import.meta.env.DEV) window.__shipyard = api;
    return () => {
      if (apiRef && apiRef.current === api) apiRef.current = null;
      if (import.meta.env.DEV && window.__shipyard === api) delete window.__shipyard;
      api.dispose();
    };
  }, [apiRef]);

  return <div ref={containerRef} className={className} />;
}
