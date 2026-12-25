// Google Analytics (docs/analytics.md): nothing before Accept, one page_view per page, and only our own names sent.
// Google's script itself needs a real browser; docs/analytics.md has the steps to check it there.
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modules, tools, trackName } from '../src/registry/tools';

const ID = 'G-TEST123456';
const SITE = 'https://sandeeplokhande.com/projects/devtools/';
const DENIED = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };

// ---------- A made-up browser tab ----------

type Attributes = Record<string, string>;
type Handler = (event: object) => void;

function eventTarget() {
  const listeners: { type: string; fn: Handler }[] = [];
  return {
    addEventListener: (type: string, fn: Handler) => void listeners.push({ type, fn }),
    removeEventListener(type: string, fn: Handler) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    fire: (type: string, event: object = {}) => [...listeners].forEach((l) => l.type === type && l.fn({ type, ...event })),
  };
}

interface FakeElement {
  dataset: Attributes;
  getAttribute(name: string): string | null;
  matches(selectors: string): boolean;
  closest(selectors: string): FakeElement | null;
}

function element(tag: string, attributes: Attributes = {}, parent?: FakeElement): FakeElement {
  const self: FakeElement = {
    dataset: Object.fromEntries(
      Object.entries(attributes)
        .filter(([k]) => k.startsWith('data-'))
        .map(([k, v]) => [k.slice(5).replace(/-(.)/g, (_, c: string) => c.toUpperCase()), v]),
    ),
    getAttribute: (name) => attributes[name] ?? null,
    // Understands what src/analytics.ts uses: tag, [attribute] and tag[attribute]
    matches: (selectors) =>
      selectors.split(', ').some((s) => {
        const [, t, a] = /^([a-z]*)(?:\[([a-z-]+)\])?$/.exec(s)!;
        return (!t || t === tag) && (!a || a in attributes);
      }),
    closest: (selectors) => (self.matches(selectors) ? self : (parent?.closest(selectors) ?? null)),
  };
  return self;
}

const inSection = (name: string) => element('div', { 'data-section': name });

interface Visit {
  url?: string;
  id?: string;
  saved?: string;
  referrer?: string;
}

/** Opens the app with a fresh copy of the module, as Layout would. `saved` is the choice from an earlier visit. */
async function visit({ url = SITE, id = ID, saved, referrer = '' }: Visit = {}) {
  const storage = new Map(saved ? [['analytics-choice', saved]] : []);
  const cookies = new Map<string, string>();
  const scripts: { src: string; onerror: () => void }[] = [];
  const onPage = new Map(['search', 'module_pdf'].map((name) => [name, inSection(name)]));
  const watched = new Set<unknown>();
  let intersect: (entries: object[]) => void = () => {};
  let mutate = () => {};

  const main = { ...eventTarget(), scrollTop: 0, clientHeight: 800, scrollHeight: 4000, querySelectorAll: () => [...onPage.values()] };
  const window = {
    ...eventTarget(),
    location: new URL(url),
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) },
    dataLayer: undefined as unknown[][] | undefined,
  };
  const document = {
    ...eventTarget(),
    referrer,
    visibilityState: 'visible',
    head: { append: (script: (typeof scripts)[number]) => void scripts.push(script) },
    createElement: () => ({}),
    getElementById: () => main,
    get cookie() {
      return [...cookies].map((c) => c.join('=')).join('; ');
    },
    set cookie(text: string) {
      const [name, value] = text.split('; ')[0].split('=');
      if (text.includes('Max-Age=0')) cookies.delete(name);
      else cookies.set(name, value);
    },
  };
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof intersect) {
        intersect = callback;
      }
      observe = (el: unknown) => watched.add(el);
      disconnect = () => watched.clear();
    },
  );
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(callback: () => void) {
        mutate = callback;
      }
      observe() {}
      disconnect() {}
    },
  );

  vi.resetModules();
  const analytics = await import('../src/analytics');
  analytics.startAnalytics(id);

  const layer = () => (window.dataLayer ?? []).map((command) => [...command]);
  const tab = {
    ...analytics,
    window,
    document,
    storage,
    scripts,
    onPage,
    layer,
    /** Every event of one name, as its parameters. */
    sent: (name: string) => layer().flatMap(([command, n, params]) => (command === 'event' && n === name ? [params as Record<string, unknown>] : [])),
    /** Every page_view, as the address, title and referrer in force when it was sent. */
    pageViews() {
      let details: unknown;
      return layer().flatMap(([command, value]) => {
        if (command === 'set') details = value;
        return command === 'event' && value === 'page_view' ? [details as Attributes] : [];
      });
    },
    /** What the router and Layout do. */
    go(hash: string) {
      window.location = new URL(hash, window.location);
      analytics.trackPageView();
    },
    click(target: FakeElement, event: { type?: string; button?: number } = {}) {
      const stopImmediatePropagation = vi.fn();
      window.fire(event.type ?? 'click', { target, button: 0, stopImmediatePropagation, ...event });
      return { hiddenFromGoogle: stopImmediatePropagation.mock.calls.length > 0 };
    },
    /** Puts `share` of a section on screen, `height` pixels of it. */
    show(name: string, share: number, height = share * 600) {
      const target = onPage.get(name);
      if (watched.has(target)) intersect([{ target, isIntersecting: share > 0, intersectionRatio: share, intersectionRect: { height } }]);
    },
    /** The page's content changes: a tool finishes loading, or a search replaces the list. */
    change(names: string[]) {
      onPage.clear();
      names.forEach((name) => onPage.set(name, inSection(name)));
      mutate();
      vi.advanceTimersByTime(250);
    },
    scrollTo(y: number) {
      main.scrollTop = y;
      main.fire('scroll');
    },
    setTab(state: string) {
      document.visibilityState = state;
      document.fire('visibilitychange');
    },
  };
  return tab;
}

type Tab = Awaited<ReturnType<typeof visit>>;

/** Does everything that would be counted. */
function useTheApp(tab: Tab) {
  tab.click(element('button', { 'data-track': 'try_sample' }));
  tab.show('search', 1);
  vi.advanceTimersByTime(5000);
  tab.scrollTo(3200);
  tab.go('#/tool/json');
  tab.setTab('hidden');
  tab.window.fire('pagehide');
}

function expectSilence(tab: Tab) {
  expect(tab.scripts).toEqual([]);
  expect(tab.layer()).toEqual([]);
  expect(tab.document.cookie).toBe('');
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'], now: 0 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------- Tests ----------

describe('analytics consent', () => {
  it('asks, and loads, stores and sends nothing until Accept', async () => {
    const tab = await visit();
    expect(tab.consentStore.get()).toEqual({ available: true, choice: null, asking: true });
    useTheApp(tab);
    expectSilence(tab);
    expect(tab.storage.size).toBe(0);

    tab.choose('granted');
    expect(tab.scripts.map((s) => s.src)).toEqual([`https://www.googletagmanager.com/gtag/js?id=${ID}`]);
    expect(tab.pageViews().map((p) => p.page_location)).toEqual([`${SITE}tool/json`]);
    expect(tab.consentStore.get()).toEqual({ available: true, choice: 'granted', asking: false });
  });

  it('stays silent after Decline, on this visit and the next', async () => {
    const first = await visit();
    first.choose('denied');
    useTheApp(first);
    expectSilence(first);

    const next = await visit({ saved: first.storage.get('analytics-choice') });
    expect(next.consentStore.get().asking).toBe(false);
    useTheApp(next);
    expectSilence(next);
  });

  it('uses the choice already made on the main site', async () => {
    const tab = await visit({ saved: 'granted' });
    expect(tab.consentStore.get().asking).toBe(false);
    expect(tab.pageViews()).toHaveLength(1);
  });

  it('denies everything first, then grants analytics_storage only', async () => {
    const [first, second, third, fourth, fifth] = (await visit({ saved: 'granted' })).layer();
    const settings = { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false };
    expect(first).toEqual(['consent', 'default', DENIED]);
    expect(second).toEqual(['consent', 'update', { analytics_storage: 'granted' }]);
    expect(third).toEqual(['set', { ...settings, page_location: SITE, page_title: 'DevToolkit', page_referrer: '' }]);
    expect(fourth[0]).toBe('js');
    expect(fifth).toEqual(['config', ID, settings]);
  });

  it('stops and deletes Google’s cookies when the choice changes to Decline, and resumes on Accept', async () => {
    const tab = await visit({ saved: 'granted' });
    for (const name of ['_ga', '_ga_TEST123456', 'other']) tab.document.cookie = `${name}=1`;
    const before = tab.layer().length;

    tab.askAgain();
    tab.choose('denied');
    expect(tab.window).toHaveProperty(`ga-disable-${ID}`, true);
    useTheApp(tab);
    expect(tab.layer().slice(before)).toEqual([['consent', 'update', { analytics_storage: 'denied' }]]);
    expect(tab.document.cookie).toBe('other=1');

    tab.go('#/');
    tab.choose('granted');
    expect(tab.window).toHaveProperty(`ga-disable-${ID}`, false);
    expect(tab.scripts).toHaveLength(1);
    expect(tab.pageViews()).toHaveLength(1); // the same page is not counted twice
    tab.click(element('button', { 'data-track': 'try_sample' }));
    expect(tab.sent('select_content')).toHaveLength(1);
  });

  it('follows a choice made in another tab', async () => {
    const tab = await visit();
    const chooseElsewhere = (choice: string) => {
      tab.storage.set('analytics-choice', choice);
      tab.window.fire('storage', { key: 'analytics-choice' });
    };
    chooseElsewhere('granted');
    expect(tab.pageViews()).toHaveLength(1);
    chooseElsewhere('denied');
    expect(tab.window).toHaveProperty(`ga-disable-${ID}`, true);
  });

  it('works when the browser blocks storage, but asks each time', async () => {
    const tab = await visit();
    const blocked = () => {
      throw new Error('blocked');
    };
    tab.window.localStorage = { getItem: blocked, setItem: blocked };
    tab.choose('granted');
    expect(tab.pageViews()).toHaveLength(1);
    tab.window.fire('storage', { key: null });
    expect(tab.consentStore.get().asking).toBe(true);
  });
});

describe('where analytics is off', () => {
  it.each<[string, Visit]>([
    ['an empty ID', { id: '' }],
    ['the placeholder ID', { id: 'G-XXXXXXXXXX' }],
    ['something that is not an ID', { id: 'G-ABC"/><script>' }],
    ['localhost', { url: 'http://localhost:8080/' }],
    ['a copy on another host', { url: 'https://tools.example.org/devtoolkit/' }],
    ['a lookalike host', { url: 'https://sandeeplokhande.com.example.org/' }],
    ['/admin', { url: 'https://sandeeplokhande.com/admin/#/tool/json' }],
  ])('%s: no banner and nothing sent, even with Accept saved', async (_, options) => {
    const tab = await visit({ saved: 'granted', ...options });
    expect(tab.consentStore.get().available).toBe(false);
    useTheApp(tab);
    expectSilence(tab);
  });
});

describe('page_view', () => {
  it('fires once on load and once per route change, with the page’s own title and path', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.trackPageView();
    tab.go('#/tool/cheatsheets');
    tab.go('#/tool/cheatsheets?sheet=git&card=git-rebase'); // another card on the same page
    tab.go('#/module/pdf');
    tab.go('#/about');
    tab.go('#/');
    expect(tab.pageViews().map((p) => [p.page_location, p.page_title, p.page_referrer])).toEqual([
      [SITE, 'DevToolkit', ''],
      [`${SITE}tool/cheatsheets`, 'Cheat Sheet Library · DevToolkit', SITE],
      [`${SITE}module/pdf`, 'PDF Tools · DevToolkit', `${SITE}tool/cheatsheets`],
      [`${SITE}about`, 'About & Privacy · DevToolkit', `${SITE}module/pdf`],
      [SITE, 'DevToolkit', `${SITE}about`],
    ]);
  });

  // Older properties start at the page's 'config'. Google starts newer ones itself, at 'js', and then ignores 'config'.
  it.each(['config', 'js'])("fires once, with the cleaned address, on a property that starts at '%s'", async (start) => {
    const tab = await visit({ saved: 'granted', url: `${SITE}?email=a%40b.com&utm_source=linkedin#/tool/json` });
    let settings: Record<string, unknown> = {};
    const sent = tab.layer().flatMap(([command, value]) => {
      if (command === 'set') settings = { ...settings, ...(value as object) };
      const byGoogle = command === start && settings.send_page_view !== false;
      return byGoogle || (command === 'event' && value === 'page_view') ? [settings.page_location] : [];
    });
    expect(sent).toEqual([`${SITE}tool/json?utm_source=linkedin`]);
  });

  it('never sends an address that is not one of our pages', async () => {
    const tab = await visit({ saved: 'granted', url: `${SITE}#/tool/someone@example.com` });
    tab.go('#/module/4111111111111111');
    tab.go('#/tool/json/secret');
    expect(tab.pageViews().map((p) => [p.page_location, p.page_title])).toEqual([[`${SITE}not_found`, 'Not found · DevToolkit']]);
  });

  it('keeps campaign tags and drops the rest of the query string', async () => {
    const tab = await visit({
      saved: 'granted',
      url: `${SITE}?email=a%40b.com&utm_source=linkedin&utm_term=a%40b.com&gclid=Abc-1&token=x#/tool/jwt?text=secret`,
      referrer: 'https://www.example.com/search?q=private+words',
    });
    expect(tab.pageViews()).toEqual([
      {
        page_location: `${SITE}tool/jwt?utm_source=linkedin&gclid=Abc-1`,
        page_title: 'JWT Decoder · DevToolkit',
        page_referrer: 'https://www.example.com/search',
      },
    ]);
  });

  it('turns on DebugView only when asked, for every event, and without sending the switch', async () => {
    const tab = await visit({ saved: 'granted', url: `${SITE}?ga_debug#/` });
    tab.trackEvent('scroll_depth', { percent_scrolled: 25 });
    const marked = tab
      .layer()
      .flatMap(([command, name, params]) => (['config', 'event'].includes(command as string) ? [[name, (params as Attributes).debug_mode]] : []));
    expect(marked).toEqual([
      [ID, true],
      ['page_view', true],
      ['scroll_depth', true],
    ]);
    expect(tab.pageViews()[0].page_location).toBe(SITE);
  });
});

describe('clicks', () => {
  it('names the control, its kind and its section', async () => {
    const tab = await visit({ saved: 'granted' });
    const nav = element('nav', { 'data-section': 'nav' });
    tab.click(element('span', {}, element('a', { href: '#/about', 'data-track': 'nav_about' }, nav))); // the text inside it
    tab.click(element('button', { 'data-track': 'nav_collapse' }, nav));
    tab.click(element('a', { href: '#/tool/json', 'data-track': 'tool_json', 'data-track-type': 'card' }, inSection('recent')));
    tab.click(element('li', { 'data-track': 'palette_json' }, inSection('search_palette')));
    tab.click(element('p', {}, inSection('about'))); // not a control
    expect(tab.sent('select_content')).toEqual([
      { content_type: 'nav_link', content_id: 'nav_about', section_name: 'nav' },
      { content_type: 'button', content_id: 'nav_collapse', section_name: 'nav' },
      { content_type: 'card', content_id: 'tool_json', section_name: 'recent' },
      { content_type: 'link', content_id: 'palette_json', section_name: 'search_palette' },
    ]);
  });

  it('counts a tool’s other buttons under one shared name, whatever is written on them', async () => {
    const tab = await visit({ saved: 'granted' });
    const tool = element('div', { 'data-section': 'tool_qr', 'data-track-buttons': 'tool_action' });
    tab.click(element('span', {}, element('button', { 'aria-label': 'Delete someone@example.com' }, tool)));
    tab.click(element('a', { href: 'data:image/png;base64,AAAA', download: 'qr-code.png' }, tool));
    tab.click(element('button', { 'data-track': 'try_sample' }, tool));
    tab.click(element('div', {}, tool));
    expect(tab.sent('select_content')).toEqual([
      { content_type: 'button', content_id: 'tool_action', section_name: 'tool_qr' },
      { content_type: 'button', content_id: 'tool_action', section_name: 'tool_qr' },
      { content_type: 'button', content_id: 'try_sample', section_name: 'tool_qr' },
    ]);
  });

  it('counts a middle click on a link, but not a right click', async () => {
    const tab = await visit({ saved: 'granted' });
    const link = element('a', { href: '#/tool/json', 'data-track': 'tool_json' });
    tab.click(link, { type: 'auxclick', button: 1 });
    tab.click(link, { type: 'auxclick', button: 2 });
    expect(tab.sent('select_content')).toHaveLength(1);
  });

  // Google's script records clicks on outside links and downloads by itself, address included
  it.each([
    ['a link in the Markdown preview', 'https://intranet.example.net/?token=secret'],
    ['a file link in the Markdown preview', 'https://files.example.net/secret.pdf'],
    ['a QR code download', 'data:image/png;base64,AAAA'],
    ['a saved file', 'blob:https://sandeeplokhande.com/1234'],
    ['an email address', 'mailto:someone@example.com'],
  ])('hides %s from Google’s own click tracking', async (_, href) => {
    const tab = await visit({ saved: 'granted' });
    const link = element('a', { href });
    expect(tab.click(link).hiddenFromGoogle).toBe(true);
    expect(tab.click(link, { type: 'auxclick', button: 1 }).hiddenFromGoogle).toBe(true);
    expect(tab.click(element('a', { href: '#/tool/json' })).hiddenFromGoogle).toBe(false);
    expect(tab.sent('select_content')).toEqual([]);
  });

  it('drops any value that is not one of our names', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.trackEvent('select_content', {
      content_id: 'someone@example.com',
      content_type: 'Some Name',
      section_name: '9876543210',
      ok: 'fine',
      count: 3,
      odd: NaN,
    });
    expect(tab.sent('select_content')).toEqual([{ ok: 'fine', count: 3 }]);
  });
});

describe('sections', () => {
  it('counts a view after two seconds at half visible, once per page', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.show('search', 0.49);
    vi.advanceTimersByTime(5000);
    tab.show('search', 0.5);
    vi.advanceTimersByTime(1999);
    tab.show('search', 0.2);
    vi.advanceTimersByTime(5000);
    expect(tab.sent('section_view')).toEqual([]);

    tab.show('search', 0.5);
    vi.advanceTimersByTime(2000);
    tab.show('search', 0);
    tab.show('search', 1);
    vi.advanceTimersByTime(5000);
    expect(tab.sent('section_view')).toEqual([{ section_name: 'search' }]);

    tab.go('#/about');
    tab.show('search', 1);
    vi.advanceTimersByTime(2000);
    expect(tab.sent('section_view')).toHaveLength(2);
  });

  it('counts a section too tall to be half visible once it fills half the screen', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.show('module_pdf', 0.2, 399);
    vi.advanceTimersByTime(3000);
    expect(tab.sent('section_view')).toEqual([]);
    tab.show('module_pdf', 0.2, 400);
    vi.advanceTimersByTime(2000);
    expect(tab.sent('section_view')).toEqual([{ section_name: 'module_pdf' }]);
  });

  it('adds up the seconds a section is visible while the tab is active', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.show('search', 1);
    vi.advanceTimersByTime(3000);
    tab.setTab('hidden');
    expect(tab.sent('section_time')).toEqual([{ section_name: 'search', seconds_visible: 3 }]);

    vi.advanceTimersByTime(60_000); // in another tab
    tab.setTab('visible');
    vi.advanceTimersByTime(1000);
    tab.show('search', 0);
    tab.show('module_pdf', 1);
    vi.advanceTimersByTime(4000);
    tab.window.fire('pagehide');
    tab.setTab('hidden'); // closing a page fires both
    expect(tab.sent('section_time').slice(1)).toEqual([
      { section_name: 'search', seconds_visible: 1 },
      { section_name: 'module_pdf', seconds_visible: 4 },
    ]);
  });

  it('sends the seconds before the next page_view, so they belong to the page they came from', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.show('search', 1);
    vi.advanceTimersByTime(5000);
    tab.go('#/about');
    const events = tab.layer().flatMap(([command, name]) => (command === 'event' ? [name] : []));
    expect(events).toEqual(['page_view', 'section_view', 'section_time', 'page_view']);
  });

  it('finds a tool that loads after its page has opened', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.change([]);
    tab.go('#/tool/json');
    tab.change(['tool_json']);
    tab.show('tool_json', 1);
    vi.advanceTimersByTime(3000);
    tab.go('#/');
    expect(tab.sent('section_view')).toEqual([{ section_name: 'tool_json' }]);
    expect(tab.sent('section_time')).toEqual([{ section_name: 'tool_json', seconds_visible: 3 }]);
  });

  it('keeps one total for a section that a search removes and brings back', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.show('module_pdf', 1);
    vi.advanceTimersByTime(3000);
    tab.show('module_pdf', 0); // the browser reports a removed element as off screen
    tab.change(['search', 'search_results']);
    tab.show('search_results', 1);
    vi.advanceTimersByTime(1000);
    tab.show('search_results', 0);
    tab.change(['search', 'module_pdf']);
    tab.show('module_pdf', 1);
    vi.advanceTimersByTime(2000);
    tab.window.fire('pagehide');
    expect(tab.sent('section_time')).toEqual([
      { section_name: 'module_pdf', seconds_visible: 5 },
      { section_name: 'search_results', seconds_visible: 1 },
    ]);
  });
});

describe('scroll_depth', () => {
  it('reports each step once per page, and nothing for the jump to the top of a new page', async () => {
    const tab = await visit({ saved: 'granted' }); // 4000px long, 800px on screen
    for (const y of [199, 200, 1200, 0, 1200, 2200, 3199.5, 3200]) tab.scrollTo(y);
    expect(tab.sent('scroll_depth').map((p) => p.percent_scrolled)).toEqual([25, 50, 75, 100]);
    tab.go('#/about');
    tab.document.getElementById().scrollHeight = 800; // a page that fits on the screen
    tab.scrollTo(0);
    expect(tab.sent('scroll_depth')).toHaveLength(4);
  });
});

describe('when Google’s script is blocked', () => {
  it('stops quietly', async () => {
    const tab = await visit({ saved: 'granted' });
    tab.scripts[0].onerror();
    const before = tab.layer().length;
    useTheApp(tab);
    expect(tab.layer()).toHaveLength(before);
  });
});

describe('names in the source', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => ({ f: f.replaceAll('\\', '/'), text: readFileSync(`src/${f}`, 'utf8') }));

  it('are snake_case, as trackEvent() requires', () => {
    const written = files.flatMap(({ text }) => [...text.matchAll(/ data-(?:track|track-type|track-buttons|section)="([^"]*)"/g)].map((m) => m[1]));
    const built = [...tools, ...modules].flatMap(({ id }) => ['favourite', 'palette', 'view_module'].map((prefix) => `${prefix}_${trackName(id)}`));
    expect(written.length).toBeGreaterThan(25);
    for (const name of [...written, ...built]) expect(name).toMatch(/^[a-z][a-z0-9_]{0,59}$/);
  });

  it('are the only thing components deal in: nothing but analytics.ts talks to Google', () => {
    expect(files.filter(({ text }) => /gtag|dataLayer\W*push|googletagmanager/i.test(text)).map(({ f }) => f)).toEqual(['analytics.ts']);
  });
});
