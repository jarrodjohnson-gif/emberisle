// #766 first slice: the title's Profile sheet (docs/design/profiles.md, "Profile and Wins surfaces"). Sign in, create a
// profile, resume a remembered one and sign out, against the host this page plays on. The host is shown before anything is
// sent and every credential request confirms it first; a signed-in session rides on the next Host or Join through the store's
// `profile`, never in game state or a saved seat. Guest play never waits on this sheet.
// #766 second slice: signed in, the player edits the profile's text and colours and changes the PIN. A login change and a
// PIN change ask for the current PIN; a temporary PIN from a local reset must be changed before anything else. The two
// forms live in their own chunk (ProfileForms), loaded when one opens; this sheet keeps the state and the requests.
// #1437: the recovery code's screens live in ProfileRecovery. Create profile, and the change of a temporary PIN, wait for
// that chunk before they ask the host; the client holds a code just made in page memory until Done, so a chunk that fails
// to load never loses it, and while it holds one "Save your recovery code" replaces everything else.
import { useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SeatDot } from "@/components/game/SeatDot";
import { useBackdropClose } from "@/lib/backdrop-close";
import { useFocusTrap } from "@/lib/focus-trap";
import { useGame } from "@/lib/game/store";
import { PLAYER_COLORS, PLAYER_NAMES } from "@/lib/game/types";
import { ProfileForms, ProfileRecords, ProfileRecovery, profileForms as forms, profileRecords as records, profileRecovery as recovery } from "@/components/game/chunks";
import { LazyBoundary } from "@/lib/lazy";
import { ProfileClientError, createProfileClient, profileStorageKey } from "@/lib/net/profiles";
import { LOGIN } from "@/lib/net/proto";
import { hostUrl } from "@/lib/net/table";
import { play } from "@/lib/sound";


type Client = ReturnType<typeof createProfileClient>;
type Form = Record<"displayName" | "login" | "pin" | "newPin" | "pinConfirm" | "catchphrase" | "color" | "backupColor" | "winSongId", string>;
// What the sheet hands its forms chunk: its state and its fields. The forms send their own requests, so a wrong current PIN
// can be refused beside that field.
export interface FormsUi {
  kind: "edit" | "pin";
  c: Client;
  form: Form;
  setForm: Dispatch<SetStateAction<Form>>;
  errors: Errors;
  setErrors: (errors: Errors) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  showPin: boolean;
  setShowPin: (show: boolean) => void;
  back: () => void;
}
// What the sheet hands the recovery chunk (#1437): which screen, the client, and the view switch.
export interface RecoveryUi {
  kind: "link" | "row" | "save" | "code" | "recover";
  c: Client;
  go: (to: "signin" | "code" | "recover") => void;
  keep: boolean;
  setKeep: (keep: boolean) => void;
  showPin: boolean;
  setShowPin: (show: boolean) => void;
}
// #2301: Tab scrolls a control only into the sheet body's box, where the sticky action bar can cover it. The focused control
// sits clear of the bar if it comes before it, or of the body's bottom edge if not, with 8 px for its focus ring, measured as
// things are now so any text size fits. #2401: the recovery link can land after the sheet opens and push the focused control
// down, so this runs on focus and again whenever the body's contents change. #2469: a press focuses a button on mouse down, and
// moving it before the mouse comes up loses the click, so only a focus the keyboard made (:focus-visible) scrolls.
const clearBar = (s: HTMLElement) => {
  const t = document.activeElement, bar = s.querySelector<HTMLElement>(".sticky");
  if (!t || !s.contains(t) || bar?.contains(t) || !t.matches(":focus-visible")) return;
  // Where the bar comes to rest: it may still sit lower, held under the top of its form, until the sheet has scrolled (#2908).
  let edge = s.getBoundingClientRect().bottom;
  if (bar && bar.compareDocumentPosition(t) & 2) edge = Math.min(bar.getBoundingClientRect().top, edge - parseFloat(getComputedStyle(s).paddingBottom) - bar.offsetHeight);
  s.scrollTop += Math.max(0, t.getBoundingClientRect().bottom + 8 - edge);
};
// #2908: at large text on a short screen the title and the action bar can leave no room for a field between them. Then the
// whole sheet scrolls, the title with it, and the bar stays at its foot (styles.css, data-flow). Measured with the usual
// layout, at every text size: Edit profile and Change PIN need it at 568x320 even at 100% (#2926). Returns whichever element scrolls.
const fitSheet = (d: HTMLElement) => {
  const head = d.firstElementChild as HTMLElement, body = d.lastElementChild as HTMLElement;
  const top = d.scrollTop;
  d.removeAttribute("data-flow");
  const items = body.querySelectorAll<HTMLElement>("p:not(li p), button");
  items.forEach((e) => (e.style.marginTop = ""));
  const bar = body.querySelector<HTMLElement>(".sticky");
  // Buttons count too: "Save your recovery code" and the signed-in summary have no text field. The bar's own are in its height.
  const field = Math.max(0, ...Array.from(body.querySelectorAll<HTMLElement>('input:not([type="checkbox"]), select, button'), (f) => (bar?.contains(f) ? 0 : f.offsetHeight)));
  // #2930: Wins and Your games need their title and first entry above the bar, and room for any later row. Large text only.
  const list = parseFloat(getComputedStyle(d).fontSize) > 16 ? Array.from(body.querySelectorAll<HTMLElement>('dl, li, [data-testid="records-empty"]')) : [];
  const read = list[0] ? Math.max(list[0].getBoundingClientRect().bottom - body.firstElementChild!.getBoundingClientRect().top, ...list.map((e) => e.offsetHeight)) : 0;
  const short = head.offsetHeight + parseFloat(getComputedStyle(body).paddingBottom) + (bar?.offsetHeight ?? 0) + Math.max(field, read) + 16 <= parseFloat(getComputedStyle(d).maxHeight);
  // #2956: the signed-in summary on a 320 px tall screen has room for a button and still opens with its lines cut by the bar.
  if (short && !(innerHeight < 360 && body.querySelector(".grid-cols-2"))) return body;
  d.setAttribute("data-flow", short ? "short" : "");
  // Whatever the bar (stuck at the foot here) would cut through starts under it instead, however long the lines above are.
  // A button's neighbour moves down with it (styles.css).
  if (short) {
    d.scrollTop = 0; // The stuck bar's offsetTop moves with the scroll; the line below puts it back.
    const edge = bar!.offsetTop;
    for (const e of items) {
      const y = e.offsetTop;
      if (y < edge && y + e.offsetHeight > edge) e.style.marginTop = `${edge - y}px`;
    }
  }
  d.scrollTop = top;
  return d;
};
// One client per page: it keeps the session in memory between openings so Host and Join can attach it.
let client: Client | null = null;
// #1352: the title chip's name and colour follow the client for the life of the page, whether or not the sheet is open.
function boot() {
  if (client) return client;
  const c = (client = import.meta.env.DEV ? createProfileClient(hostUrl(location), { development: true }) : createProfileClient(hostUrl(location)));
  c.subscribe(() => {
    const { profile: p, status } = c.getSnapshot(), o = useGame.getState().profileChip;
    const n = p ? { displayName: p.displayName, color: p.color, pinMustChange: p.pinMustChange === true, offline: status == "offline" } : null;
    if (n ? !o || o.displayName != n.displayName || o.color != n.color || o.pinMustChange != n.pinMustChange || o.offline != n.offline : o) useGame.setState({ profileChip: n });
  });
  return c;
}

const FIELD = "h-11 w-full rounded-[12px] border border-border bg-surface px-3 text-base text-fg aria-[invalid=true]:border-accent-ink";
const UNAVAILABLE = "Profiles unavailable on this host.";
const STATUS_MSG: Record<string, string> = {
  offline: "The host is offline. You can still play as a guest.",
  insecure: "Profiles need the HTTPS link. You can still play as a guest.",
  unsupported: UNAVAILABLE,
};
const SUMMARY_BTNS = [
  ["wins", "Wins"],
  ["history", "Your games"],
  ["edit", "Edit profile"],
  ["pin", "Change PIN"],
] as const;
type Text = "displayName" | "login" | "pin" | "newPin" | "pinConfirm" | "catchphrase";
export type Errors = Partial<Record<Text | "form", string>>;

export function ProfileSheet({ onClose, opener }: { onClose: () => void; opener: HTMLElement | null }) {
  const c = boot();
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot);
  const root = useRef<HTMLDivElement>(null);
  useFocusTrap(root, true, '[aria-label="Close"]', opener);
  const backdrop = useBackdropClose(onClose);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Signed in, "signin" is the summary; "edit" and "pin" are its two forms, "wins" and "history" its records (#767).
  const [view, setView] = useState<"signin" | "create" | "edit" | "pin" | "wins" | "history" | "code" | "recover">("signin");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [showPin, setShowPin] = useState(false);
  const [keep, setKeep] = useState(true);
  const [form, setForm] = useState<Form>(() => {
    const s = useGame.getState();
    return { displayName: s.name.trim(), login: "", pin: "", newPin: "", pinConfirm: "", catchphrase: "", color: s.color ?? PLAYER_COLORS[0], backupColor: "", winSongId: "" };
  });
  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const profile = snap.profile;
  const mustChange = profile?.pinMustChange === true;

  useEffect(() => {
    useGame.setState({ profile: c });
    void c.check();
    const onKey = (e: KeyboardEvent) => {
      if (e.key != "Escape") return;
      e.stopPropagation();
      play("ui_back");
      onCloseRef.current();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [c]);

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const s = scroller.current!, d = root.current!, fit = () => clearBar(fitSheet(d)), m = new MutationObserver(fit), r = new ResizeObserver(fit);
    m.observe(s, { childList: true, subtree: true });
    r.observe(d.firstElementChild!);
    addEventListener("resize", fit);
    return () => {
      m.disconnect();
      r.disconnect();
      removeEventListener("resize", fit);
    };
  }, []);
  // A refused field takes the focus, so its message beside it is in view and read out.
  useEffect(() => root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [errors]);

  // Signed in, prefetch forms and records quietly; a temporary PIN opens Change PIN once its recovery chunk is in too.
  const signedIn = Boolean(profile);
  useEffect(() => {
    if (signedIn) {
      void forms.prefetch();
      void records.prefetch();
    }
    if (mustChange) void open("pin");
  }, [signedIn, mustChange]);

  // #3199: the host refused a records request because this sign-in has run out, so the client dropped the session and the sign-in
  // form takes this view's place. Say why, and let the next sign-in open the summary.
  useEffect(() => {
    if (signedIn || (view != "wins" && view != "history")) return;
    back();
    setErrors({ form: new ProfileClientError("signedOut").message });
  }, [signedIn]);

  // Every request confirms the host shown above it, then reports a refusal beside the field it is about.
  const send = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setErrors({});
    try {
      c.confirmHost(snap.host);
      await run();
      setForm((f) => ({ ...f, pin: "", pinConfirm: "" }));
    } catch (e) {
      const known = e instanceof ProfileClientError;
      const message = known ? e.message : UNAVAILABLE;
      setErrors(known && e.code == "loginTaken" ? { login: message } : { form: message });
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const create = view == "create";
    const displayName = form.displayName.trim();
    const login = form.login.trim().toLowerCase();
    const { pin, pinConfirm } = form;
    const bad: Errors = {};
    if (create && !displayName) bad.displayName = "Enter a display name.";
    if (login.length < 3 || login.length > 24 || !LOGIN.test(login)) bad.login = "Use 3 to 24 lowercase letters, digits and single dashes.";
    if (!/^\d{4}$/.test(pin)) bad.pin = "Enter four digits.";
    if (create && pinConfirm != pin) bad.pinConfirm = "The PINs don't match.";
    if (Object.keys(bad).length) return setErrors(bad);
    void send(() =>
      create
        ? recovery.load().then(() => c.create({ displayName, login, color: form.color, pin, pinConfirm }, keep))
        : c.login(login, pin, keep),
    );
  };
  // Every switch between the summary and its forms drops the errors and every PIN typed so far.
  const back = (to: typeof view = "signin") => {
    setErrors({});
    setForm((f) => ({ ...f, pin: "", newPin: "", pinConfirm: "" }));
    setView(to);
  };
  // A form opens once its chunk is in. If it can't load, the summary says so and the same button tries the network again.
  // While a temporary PIN waits, the recovery chunk must be in as well: the change's reply carries a new code (#1437).
  const open = (to: "edit" | "pin" | "wins" | "history") => {
    const isForm = to == "edit" || to == "pin";
    return Promise.all([(isForm ? forms : records).load(), mustChange && recovery.load()]).then(
      () => back(to),
      () => setErrors({ form: `Couldn't load ${isForm ? "this form" : "your records"}. Try again.` }),
    );
  };

  const guest = (
    <Button variant="ghost" className="w-full" onClick={onClose} back>
      Continue as guest
    </Button>
  );
  const formError = errors.form ? <p role="alert" className="text-sm text-accent-ink">{errors.form}</p> : null;
  // The main action row sticks to the bottom of the scrolling sheet, so it stays on screen on a short phone.
  // #2958, #2963: while the body scrolls, the row rests on the card's bottom edge, not on the body's pb-5 above it, so no
  // line or button shows beneath it. Its corners follow the card's, as on Wins and Your games. Where nothing scrolls it sits
  // above that padding. Nothing follows the summary's row, so on a short screen it takes short:-mb-5 to stay on the edge to the
  // end of the scroll. Buttons follow Sign in's and Create profile's rows, so those take none.
  const actions = (children: ReactNode, end = "") => (
    <div className={`sticky -bottom-5 ${end} -mx-5 space-y-3 rounded-b-[19px] border-t border-border bg-surface px-5 pb-5 pt-3`}>{children}</div>
  );
  // Every recovery screen sits in its own boundary: a chunk that fails to load leaves the rest of the sheet working, and the
  // client still holds any new code for the next opening.
  const rc = (kind: RecoveryUi["kind"]) => <LazyBoundary failed={null}><ProfileRecovery ui={{ kind, c, go: back, keep, setKeep, showPin, setShowPin }} /></LazyBoundary>;
  let body: ReactNode;
  // The code and recover views open from the row and the link, which the recovery chunk draws, so they never suspend.
  // A held code's save screen comes first.
  if (profile) {
    if (snap.code || view == "code") body = rc(snap.code ? "save" : "code");
    else if (view == "edit" || view == "pin") {
      // Only reached once `open` has loaded the forms chunk, so this never suspends.
      body = <ProfileForms ui={{ kind: view, c, form, setForm, errors, setErrors, busy, setBusy, showPin, setShowPin, back }} />;
    } else if (view == "wins" || view == "history") {
      // Only reached once `open` has loaded the records chunk, so this never suspends.
      body = <ProfileRecords c={c} kind={view} back={() => back()} />;
    } else {
      body = (
        <>
          <p className="flex items-center gap-2 text-base text-fg">
            <SeatDot color={profile.color} className="size-4" />
            <span className="min-w-0 break-words">Signed in as <strong>{profile.displayName}</strong></span>
          </p>
          {profile.catchphrase ? <p className="break-words text-sm text-fg">“{profile.catchphrase}”</p> : null}
          <p className="text-sm text-muted">Login: {profile.login}</p>
          <p className="text-sm text-muted">{`${snap.remembered ? "R" : "Not r"}emembered on this device.`}</p>
          <div className="grid grid-cols-2 gap-2">
            {SUMMARY_BTNS.map(([to, label]) => (
              <Button key={to} variant="secondary" data-opens={to} onClick={() => void open(to)}>
                {label}
              </Button>
            ))}
          </div>
          {rc("row")}
          {formError}
          {actions(
            <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void send(() => c.logout().finally(() => back()))}>
              Sign out
            </Button>,
            "short:-mb-5",
          )}
        </>
      );
    }
  } else if (snap.status != "available") {
    body = (
      <>
        <p role="status" className="text-sm text-fg">
          {STATUS_MSG[snap.status] ?? "Checking this host…"}
        </p>
        {guest}
      </>
    );
  } else if (view == "recover") {
    // Signed out, on an available host.
    body = rc("recover");
  } else {
    const create = view == "create";
    let hasRemembered = false;
    if (!create) try { hasRemembered = localStorage.getItem(profileStorageKey(snap.host)) !== null; } catch {}
    const input = (k: "displayName" | "login" | "pin" | "pinConfirm", label: string, extra: object) => (
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1 text-sm font-medium text-fg">
          {label}
          <input
            value={form[k]}
            onChange={(e) => set(k, e.target.value)}
            aria-invalid={errors[k] ? true : undefined}
            aria-describedby={errors[k] ? `profile-${k}-error` : undefined}
            className={FIELD}
            {...extra}
          />
        </label>
        {errors[k] ? <p id={`profile-${k}-error`} className="text-sm text-accent-ink">{errors[k]}</p> : null}
      </div>
    );
    const pin = { type: showPin ? "text" : "password", inputMode: "numeric", pattern: "[0-9]*", maxLength: 4, autoComplete: create ? "new-password" : "current-password" };
    const PinIcon = showPin ? EyeOff : Eye;
    const actionLabel = create ? "Create profile" : "Sign in";
    body = (
      <>
        {hasRemembered ? (
          <Button size="lg" variant="primary" className="w-full" disabled={busy} onClick={() => void send(() => c.resume())}>
            Continue with remembered profile
          </Button>
        ) : null}
        <form noValidate aria-label={actionLabel} className="flex flex-col gap-3" onSubmit={submit}>
          {create ? input("displayName", "Display name", { maxLength: 16, autoComplete: "nickname" }) : null}
          {input("login", "Login", { autoCapitalize: "none", autoCorrect: "off", spellCheck: false, maxLength: 24, autoComplete: "username" })}
          {input("pin", "PIN", pin)}
          {create ? input("pinConfirm", "Confirm PIN", pin) : null}
          <Button variant="ghost" className="self-start px-3" aria-pressed={showPin} onClick={() => setShowPin(!showPin)}>
            <PinIcon className="size-4" />
            {`${showPin ? "Hide" : "Show"} PIN`}
          </Button>
          {create ? null : rc("link")}
          {create ? (
            <div role="radiogroup" aria-label="Favourite colour" className="flex flex-wrap gap-2">
              {PLAYER_COLORS.map((col, i) => (
                <button
                  key={col}
                  type="button"
                  role="radio"
                  aria-checked={form.color == col}
                  aria-label={PLAYER_NAMES[i]}
                  title={PLAYER_NAMES[i]}
                  onClick={() => set("color", col)}
                  className="grid size-11 place-items-center rounded-control border-2 p-1"
                  style={{ borderColor: form.color == col ? "#1c1915" : "transparent" }}
                >
                  <SeatDot color={col} className="size-7" />
                </button>
              ))}
            </div>
          ) : null}
          <label className="flex min-h-11 items-center gap-3 text-sm text-fg">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="size-5 accent-[var(--ink)]" />
            Remember me
          </label>
          {formError}
          {actions(
            <Button size="lg" variant={hasRemembered ? "secondary" : "primary"} type="submit" className="w-full" disabled={busy}>
              {actionLabel}
            </Button>,
          )}
        </form>
        <Button variant="secondary" className="w-full" onClick={() => back(create ? "signin" : "create")}>
          {create ? "Sign in instead" : "Create profile"}
        </Button>
        {guest}
      </>
    );
  }

  return (
    <div className="absolute inset-0 z-30 flex items-end justify-center bg-white/45 p-safe sm:items-center" {...backdrop}>
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-title"
        data-testid="profile-sheet"
        className="flex max-h-[80dvh] w-full max-w-md flex-col rounded-sheet border border-white/50 bg-surface"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-1 pt-5">
          <div className="min-w-0">
            <h2 id="profile-title" className="font-display text-2xl">Profile</h2>
            {/* The host every credential goes to, shown before anything is sent (profiles.md, host-scoped credentials). */}
            <p data-testid="profile-host" className="break-all text-xs text-muted">Host: {snap.host}</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" back>
            <X className="size-4" />
          </Button>
        </div>
        {/* #2301, #2401: the focused control stays clear of the sticky action bar (clearBar). */}
        <div
          ref={scroller}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-5 pt-3"
          aria-busy={busy || snap.status == "connecting"}
          onFocus={() => clearBar(fitSheet(root.current!))}
        >
          {body}
        </div>
      </div>
    </div>
  );
}
