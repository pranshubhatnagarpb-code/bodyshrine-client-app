import { useSyncExternalStore } from "react";

// Shared "install the app" state, so the pop-up and the Profile page card use
// the same captured browser prompt. The listeners are attached as soon as this
// module loads (it's imported by the root route), because Chrome fires
// `beforeinstallprompt` only once, early in the page's life.

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type Platform = "ios" | "android" | "desktop";

interface InstallState {
  /** The browser's own install prompt, when it offered one. */
  deferredPrompt: BeforeInstallPromptEvent | null;
  /** Running as the installed app, or installed during this visit. */
  installed: boolean;
}

let state: InstallState = { deferredPrompt: null, installed: false };
const listeners = new Set<() => void>();

function set(patch: Partial<InstallState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function isStandalone() {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function getPlatform(): Platform {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support gives it away.
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/iPad|iPhone|iPod/.test(ua) || iPadOS) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

if (typeof window !== "undefined") {
  state.installed = isStandalone();
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we show our own pop-up instead of the mini-infobar
    set({ deferredPrompt: e as BeforeInstallPromptEvent });
  });
  window.addEventListener("appinstalled", () => {
    set({ deferredPrompt: null, installed: true });
  });

  // A service worker with a fetch handler keeps the app installable on every
  // Chromium version. It caches nothing (see public/sw.js).
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useInstall() {
  const s = useSyncExternalStore(subscribe, () => state, () => state);
  return {
    ...s,
    platform: getPlatform(),
    /** Opens the browser's install dialog. Returns true if the user accepted. */
    promptInstall: async () => {
      const p = state.deferredPrompt;
      if (!p) return false;
      await p.prompt();
      const { outcome } = await p.userChoice;
      // A prompt can only be used once.
      set({ deferredPrompt: null, installed: outcome === "accepted" || state.installed });
      return outcome === "accepted";
    },
  };
}
