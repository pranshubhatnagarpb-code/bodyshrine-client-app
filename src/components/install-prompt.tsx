import { useEffect, useState } from "react";
import { CheckCircle2, Download, EllipsisVertical, Share, SquarePlus, X } from "lucide-react";
import { useInstall, type Platform } from "@/lib/install";

const APP_NAME = "The Body Shrine - Meadows";

// Closing the pop-up hides it only for this visit (this browser tab). The next
// time the client opens the link it shows again, until the app is installed.
// The Profile page's "Install the app" card is always there as a fallback.
const SESSION_DISMISS_KEY = "bodyshrine-install-popup-closed";
// Browsers that never offer their own install prompt (iPhone Safari, Firefox,
// in-app browsers) get step-by-step instructions after this short wait.
const FALLBACK_DELAY_MS = 2500;

/** How to add the app by hand, for when the browser has no install button. */
export function InstallSteps({ platform }: { platform: Platform }) {
  if (platform === "ios") {
    return (
      <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
        <li>Open this link in <span className="font-medium text-foreground">Safari</span>.</li>
        <li>
          Tap the Share button <Share className="inline h-3.5 w-3.5 align-text-bottom" /> at the bottom (or
          top) of the screen.
        </li>
        <li>
          Choose <span className="font-medium text-foreground">"Add to Home Screen"</span>{" "}
          <SquarePlus className="inline h-3.5 w-3.5 align-text-bottom" />, then tap Add.
        </li>
      </ol>
    );
  }
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
      <li>
        Open this link in <span className="font-medium text-foreground">Chrome</span>
        {platform === "desktop" ? " or Edge" : ""} (if you opened it from WhatsApp, use "Open in Chrome").
      </li>
      <li>
        Tap the menu <EllipsisVertical className="inline h-3.5 w-3.5 align-text-bottom" />
        {platform === "desktop" ? " or the install icon in the address bar" : ""}.
      </li>
      <li>
        Choose <span className="font-medium text-foreground">"Install app"</span> or{" "}
        <span className="font-medium text-foreground">"Add to Home screen"</span>.
      </li>
    </ol>
  );
}

/** Pop-up shown every time the portal link is opened in a browser. */
export function InstallPrompt() {
  const { deferredPrompt, installed, platform, promptInstall } = useInstall();
  const [closed, setClosed] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [fallbackReady, setFallbackReady] = useState(false);

  useEffect(() => {
    if (installed || closed) return;
    const t = window.setTimeout(() => setFallbackReady(true), FALLBACK_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [installed, closed]);

  const close = () => {
    try {
      sessionStorage.setItem(SESSION_DISMISS_KEY, "1");
    } catch {
      // private mode etc.: it just closes for now
    }
    setClosed(true);
  };

  const canPrompt = !!deferredPrompt;
  if (installed || closed || (!canPrompt && !fallbackReady)) return null;

  const install = async () => {
    await promptInstall();
    close();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-popup-title"
      onClick={close}
    >
      <div
        className="relative w-full max-w-sm rounded-3xl border bg-card p-5 shadow-xl safe-area-bottom"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={close}
          className="absolute right-3 top-3 rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex flex-col items-center text-center">
          <img src="/icons/icon-192.png" alt="" className="h-16 w-16 rounded-2xl shadow-sm" />
          <h2 id="install-popup-title" className="mt-3 font-display text-base font-bold text-foreground">
            Install {APP_NAME}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Add the app to your home screen to open your diet plan, reports and check-ins in one tap.
          </p>
        </div>

        {canPrompt ? (
          <button
            onClick={install}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 active:scale-95"
          >
            <Download className="h-4 w-4" />
            Install app
          </button>
        ) : (
          <div className="mt-4 rounded-2xl bg-muted/50 p-4">
            <InstallSteps platform={platform} />
          </div>
        )}

        <button
          onClick={close}
          className="mt-2 w-full rounded-full px-5 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          Not now
        </button>
        <p className="text-center text-xs text-muted-foreground">
          You can install it any time from the end of your Profile page.
        </p>
      </div>
    </div>
  );
}

/** Body of the always-visible "Install the app" card at the end of Profile. */
export function InstallAppCardBody() {
  const { deferredPrompt, installed, platform, promptInstall } = useInstall();

  if (installed) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
        You're using the installed app.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Add {APP_NAME} to your home screen for quick, full-screen access.
      </p>
      {deferredPrompt ? (
        <button
          onClick={() => promptInstall()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 active:scale-95"
        >
          <Download className="h-4 w-4" />
          Install app
        </button>
      ) : (
        <div className="rounded-2xl bg-muted/50 p-4">
          <InstallSteps platform={platform} />
        </div>
      )}
    </div>
  );
}
