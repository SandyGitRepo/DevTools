import { useSyncExternalStore } from 'react';
import { modules, tools } from './registry/tools';

/**
 * Google Analytics 4, only for the copy at sandeeplokhande.com/projects/devtools (docs/analytics.md).
 *
 * This is the only file that talks to Google. Builds without a Measurement ID leave it out altogether, and here
 * nothing is loaded, stored or sent until the visitor accepts. After that it reports which page is open, plus
 * clicks and sections by the names in data-track and data-section attributes. It never reads what people type,
 * paste or load.
 */

const LIVE_HOST = 'sandeeplokhande.com';
const CHOICE_KEY = 'analytics-choice'; // the main site, on the same host, reads this too: visitors are asked once
const MEASUREMENT_ID = /^G-(?!X+$)[A-Z0-9]+$/; // but not the G-XXXXXXXXXX placeholder
const SAFE_VALUE = /^[a-z][a-z0-9_]{0,59}$/;
const SCROLL_STEPS = [25, 50, 75, 100];
const SECTION_VIEW_MS = 2000;
const RESCAN_MS = 250;

type Choice = 'granted' | 'denied';

interface Page {
  path: string;
  title: string;
  location: string;
  viewed: Set<string>;
  depths: Set<number>;
}

interface Section {
  el: HTMLElement;
  onScreen: boolean;
  counting: boolean;
  since: number;
  ms: number;
  timer?: ReturnType<typeof setTimeout>;
}

let measurementId = '';
let debug: { debug_mode?: true } = {}; // set with ?ga_debug in the address: shows this visit in GA4's DebugView
let tagLoaded = false;
let running = false;
let page: Page | null = null;

// ---------- The visitor's choice ----------

interface Consent {
  /** False everywhere except on the live site. */
  available: boolean;
  choice: Choice | null;
  asking: boolean;
}

let consent: Consent = { available: false, choice: null, asking: false };
const listeners = new Set<() => void>();

export const consentStore = {
  get: () => consent,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export const useConsent = () => useSyncExternalStore(consentStore.subscribe, consentStore.get);

function setConsent(patch: Partial<Consent>) {
  consent = { ...consent, ...patch };
  listeners.forEach((l) => l());
}

function savedChoice(): Choice | null {
  try {
    const value = window.localStorage.getItem(CHOICE_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null; // storage is blocked, so the choice can't be remembered: ask on every visit
  }
}

function applyChoice(choice: Choice | null) {
  setConsent({ choice, asking: choice === null });
  if (choice === 'granted') begin();
  else end();
}

export function choose(choice: Choice) {
  try {
    window.localStorage.setItem(CHOICE_KEY, choice);
  } catch {
    /* applied, but not remembered */
  }
  applyChoice(choice);
}

export const askAgain = () => setConsent({ asking: true });

/** Call once, when the app is on screen. Does nothing without a real ID, off the live site, or under /admin. */
export function startAnalytics(id: string) {
  const { hostname, pathname } = window.location;
  if (measurementId || !MEASUREMENT_ID.test(id) || hostname !== LIVE_HOST || /^\/admin(\/|$)/.test(pathname)) return;
  measurementId = id;
  if (new URLSearchParams(window.location.search).has('ga_debug')) debug = { debug_mode: true };
  setConsent({ available: true });
  // A choice made in one tab applies to the other open ones
  window.addEventListener('storage', (e) => {
    if (e.key === CHOICE_KEY || e.key === null) applyChoice(savedChoice());
  });
  applyChoice(savedChoice());
}

// ---------- Google's tag ----------

function gtag(..._command: unknown[]) {
  try {
    // eslint-disable-next-line prefer-rest-params -- Google's script ignores commands that are plain arrays
    window.dataLayer!.push(arguments);
  } catch {
    /* analytics must never break the app */
  }
}

/** Google's own off switch: while it is on, its script records and stores nothing. */
const switchOff = (off: boolean) => Object.assign(window, { [`ga-disable-${measurementId}`]: off });

function loadTag() {
  tagLoaded = true;
  window.dataLayer ??= [];
  gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' });
  gtag('consent', 'update', { analytics_storage: 'granted' });
  const settings = {
    send_page_view: false, // trackPageView() sends it
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  };
  // Google starts newer properties itself at 'js' and then ignores 'config'. Without this first, it would send a
  // page_view of its own, with the full address. Older properties are started by 'config'.
  gtag('set', { ...settings, ...pageDetails(currentPage()) });
  gtag('js', new Date());
  gtag('config', measurementId, { ...settings, ...debug });
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
  script.onerror = () => {
    // Blocked or offline: carry on without it
    tagLoaded = false;
    stop();
  };
  document.head.append(script);
}

function begin() {
  if (running) return;
  running = true;
  switchOff(false);
  if (tagLoaded) gtag('consent', 'update', { analytics_storage: 'granted' });
  else loadTag();
  trackPageView();
  watchSections();
  main?.addEventListener('scroll', onScroll, { passive: true });
  // Capture phase on window: runs before React's handlers and Google's own click listener
  window.addEventListener('click', onClick, true);
  window.addEventListener('auxclick', onClick, true);
  window.addEventListener('pagehide', sendSectionTimes);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function stop() {
  running = false;
  forgetSections();
  main?.removeEventListener('scroll', onScroll);
  window.removeEventListener('click', onClick, true);
  window.removeEventListener('auxclick', onClick, true);
  window.removeEventListener('pagehide', sendSectionTimes);
  document.removeEventListener('visibilitychange', onVisibilityChange);
}

function end() {
  // First, so that withdrawing consent sends nothing itself. Events Google's script has already queued (up to
  // five seconds' worth, from before the choice) still go out; there is no way to recall them.
  switchOff(true);
  if (running) {
    stop();
    gtag('consent', 'update', { analytics_storage: 'denied' });
  }
  for (const name of document.cookie.split('; ').map((c) => c.split('=')[0])) {
    if (/^_ga(_|$)/.test(name)) document.cookie = `${name}=; Max-Age=0; path=/; domain=.${LIVE_HOST}`;
  }
}

// ---------- Events ----------

/**
 * Sends one event. Text values must be snake_case names of ours; anything else is dropped, because it could be
 * something a visitor typed.
 */
export function trackEvent(name: string, params: Record<string, string | number | undefined> = {}) {
  if (!running) return;
  const safe = Object.entries(params).filter(([, v]) => Number.isFinite(v) || (typeof v === 'string' && SAFE_VALUE.test(v)));
  gtag('event', name, { ...Object.fromEntries(safe), ...debug });
}

/** An address without its # part and query string, apart from campaign tags (utm_* and gclid). */
export function cleanUrl(href: string) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return '';
  }
  const campaign = [...url.searchParams].filter(([k, v]) => /^(utm_[a-z_]+|gclid)$/.test(k) && !v.includes('@'));
  const query = new URLSearchParams(campaign).toString();
  return `${url.protocol}//${url.host}${url.pathname}${query && `?${query}`}`;
}

function pageTitle(route: string) {
  if (route === '') return 'DevToolkit';
  if (route === 'about') return 'About & Privacy · DevToolkit';
  const item = modules.find((m) => `module/${m.id}` === route) ?? tools.find((t) => `tool/${t.id}` === route);
  return item && `${item.name} · DevToolkit`;
}

/**
 * The page on screen, as GA4 should see it: the route after the # becomes a path, so each tool has its own line in
 * the reports. An address that is not one of our pages could hold anything, so it is reported as not_found.
 */
function currentPage() {
  const { href, hash, search } = window.location;
  const route = hash.replace(/^#\/?/, '').split('?')[0].replace(/\/$/, '');
  const title = pageTitle(route);
  const path = title ? route : 'not_found';
  return { path, title: title ?? 'Not found · DevToolkit', location: cleanUrl(new URL(`./${path}${search}`, href).href) };
}

/** What Google may know about a page. */
const pageDetails = ({ location, title }: { location: string; title: string }, referrer = cleanUrl(document.referrer)) => ({
  page_location: location,
  page_title: title,
  page_referrer: referrer,
});

/** Sends page_view once per page. Layout calls it on every route change. */
export function trackPageView() {
  if (!running) return;
  const next = currentPage();
  if (page?.path === next.path) return;
  const previous = page;
  if (previous) sendSectionTimes();
  page = { ...next, viewed: new Set(), depths: new Set() };
  // `set` also applies to the events GA4 collects by itself, so those carry the cleaned address too
  gtag('set', pageDetails(page, previous?.location));
  gtag('event', 'page_view', { ...debug });
  if (previous) watchSections();
}

function onClick(event: MouseEvent) {
  const find = (selector: string) => (event.target as Element | null)?.closest?.<HTMLElement>(selector);
  const link = find('a[href]');
  // GA4 records clicks on downloads and links to other sites by itself, address included. In a tool, those can hold
  // what the visitor typed (Markdown preview, QR code, saved file), so Google's listener gets to see our own links only.
  if (link && !link.getAttribute('href')!.startsWith('#/')) event.stopImmediatePropagation();
  if (event.type === 'auxclick' && !(link && event.button === 1)) return; // a middle click opens a link; a right click doesn't

  const tagged = find('[data-track]');
  // Buttons inside a tool that have no name of their own share the one given by data-track-buttons
  const name = tagged ? tagged.dataset.track : find('button, a[download]') && find('[data-track-buttons]')?.dataset.trackButtons;
  if (!name) return;
  const isLink = tagged && !tagged.matches('button, input');
  trackEvent('select_content', {
    content_type: tagged?.dataset.trackType ?? (isLink ? (tagged.closest('nav') ? 'nav_link' : 'link') : 'button'),
    content_id: name,
    section_name: find('[data-section]')?.dataset.section,
  });
}

function onScroll() {
  const { scrollTop, clientHeight, scrollHeight } = main!;
  if (!scrollTop) return; // back to the top, as when another page opens
  const percent = ((scrollTop + clientHeight) / scrollHeight) * 100;
  for (const step of SCROLL_STEPS) {
    if (percent < step - 0.1 || page!.depths.has(step)) continue; // the end of a page can be a pixel short of 100%
    page!.depths.add(step);
    trackEvent('scroll_depth', { percent_scrolled: step });
  }
}

// ---------- Sections: section_view and section_time ----------

let main: HTMLElement | null = null; // the part of the app that scrolls
let onScreen: IntersectionObserver | null = null;
let changes: MutationObserver | null = null;
let rescan: ReturnType<typeof setTimeout> | undefined;
const sections = new Map<string, Section>(); // by name

/** Only sections inside <main> are timed. The nav, top bar and search palette carry data-section just to name clicks. */
function watchSections() {
  forgetSections();
  main = document.getElementById('main');
  if (!main) return;
  onScreen = new IntersectionObserver(onIntersect, { root: main, threshold: Array.from({ length: 101 }, (_, i) => i / 100) });
  findSections();
  // Tools load after their page opens, and a search on the home page replaces its sections
  changes = new MutationObserver(() => {
    rescan ??= setTimeout(() => {
      rescan = undefined;
      findSections();
    }, RESCAN_MS);
  });
  changes.observe(main, { childList: true, subtree: true });
}

function findSections() {
  for (const el of main!.querySelectorAll<HTMLElement>('[data-section]')) {
    const name = el.dataset.section!;
    const known = sections.get(name);
    if (known?.el === el) continue;
    if (known) known.el = el;
    else sections.set(name, { el, onScreen: false, counting: false, since: 0, ms: 0 });
    onScreen!.observe(el);
  }
}

function forgetSections() {
  onScreen?.disconnect();
  changes?.disconnect();
  clearTimeout(rescan);
  rescan = undefined;
  sections.forEach((s) => clearTimeout(s.timer));
  sections.clear();
}

function onIntersect(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) {
    const name = (entry.target as HTMLElement).dataset.section!;
    const section = sections.get(name);
    if (section?.el !== entry.target) continue;
    // Half of it is visible, or it fills half the screen: a section taller than two screens can't do the first
    const halfScreen = main!.clientHeight / 2;
    section.onScreen = entry.isIntersecting && (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= halfScreen);
    updateClock(name, section);
  }
}

/** Runs a section's clock only while it is on screen and the tab is active. */
function updateClock(name: string, section: Section) {
  const counting = section.onScreen && document.visibilityState === 'visible';
  if (counting === section.counting) return;
  section.counting = counting;
  if (!counting) {
    section.ms += performance.now() - section.since;
    clearTimeout(section.timer);
    return;
  }
  section.since = performance.now();
  if (page!.viewed.has(name)) return;
  section.timer = setTimeout(() => {
    page!.viewed.add(name);
    trackEvent('section_view', { section_name: name });
  }, SECTION_VIEW_MS);
}

function sendSectionTimes() {
  const now = performance.now();
  for (const [name, section] of sections) {
    if (section.counting) {
      section.ms += now - section.since;
      section.since = now;
    }
    const seconds = Math.round(section.ms / 1000);
    if (!seconds) continue; // under half a second: scrolled past
    section.ms = 0;
    trackEvent('section_time', { section_name: name, seconds_visible: seconds });
  }
}

function onVisibilityChange() {
  sections.forEach((section, name) => updateClock(name, section));
  if (document.visibilityState === 'hidden') sendSectionTimes();
}
