# Analytics

DevToolkit has no analytics, with one exception: the public copy at <https://sandeeplokhande.com/projects/devtools/> can use Google Analytics 4, if a visitor accepts, to see which tools people use.

| Copy                                         | Analytics code                         | Outside addresses the server allows | Cookies                    |
| -------------------------------------------- | -------------------------------------- | ----------------------------------- | -------------------------- |
| Release zip, Docker image, `npm run build`   | Not in the build                       | None                                | None                       |
| `npm run build:live`, on sandeeplokhande.com | In the build, starts only after Accept | Google Analytics                    | Google's `_ga…`, on Accept |
| `npm run build:live`, on any other address   | In the build, never starts             | Google Analytics                    | None                       |

What people type, paste or load is never sent, in any copy.

## How it works

- `src/analytics.ts` is the only file that talks to Google. Components only carry `data-track` and `data-section` names.
- The Measurement ID comes from `.env.live`. Without one, the bundler leaves out the analytics code, the cookie banner and the matching text on the About page.
- A build with an ID has a `<meta name="analytics">` tag. `server/server.mjs` looks for it when it starts, and only then adds Google's addresses to the Content Security Policy. `server/serve.py` never does.
- The choice is kept in the browser as `analytics-choice`. The main site reads the same entry, so visitors are asked once for both.

## Build the live copy

1. Put the Measurement ID in `.env.live`. It is not a secret.
2. Run `npm run build:live`, then `npm run package`. The zip is named `devtoolkit-<version>-live.zip`; do not publish it as a release.
3. Install it like any other version ([runbook](runbook.md)). Restart the server so that it applies the new policy.
4. Run `npm run build` again before a release or `npm run test:security`: both expect a build without analytics.

The GA4 settings (custom dimensions, key events, leaving out your own visits, reports) are those of the main site. There is nothing to add for DevToolkit.

## Events

| Event            | When                                                         | Parameters                                                                  |
| ---------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `page_view`      | Once when the app opens, and once per page after that        | Page address, title, referrer                                               |
| `select_content` | A click on anything with `data-track`, or a button in a tool | `content_type` (button, link, nav_link, card), `content_id`, `section_name` |
| `section_view`   | A section has been visible for 2 seconds, once per page view | `section_name`                                                              |
| `section_time`   | On leaving a page or switching to another tab                | `section_name`, `seconds_visible`                                           |
| `scroll_depth`   | Scrolling to 25, 50, 75 and 100%, once each per page view    | `percent_scrolled`                                                          |

- The part of the address after `#` is reported as a path, so that each tool has its own line in the reports: `#/tool/json` becomes `/projects/devtools/tool/json`. These paths do not open in a browser. An address that is not one of our pages is reported as `not_found`, because it could hold anything.
- A section is visible when half of it is on screen, or when it fills half the screen.
- GA4 also records clicks on outside links and downloads by itself, address included. In a tool these can hold what someone typed (a link in the Markdown preview, a QR code, a saved file), so the app hides them from Google's script.
- Values that are not snake_case names are dropped.

## Names

`<tool>` and `<module>` are the ids in `src/registry/tools.ts`, with `_` instead of `-`: for example `tool_csv_json`.

| Section                                                     | Names                                                                                                                                                                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nav`                                                       | `nav_brand`, `nav_home`, `nav_<module>`, `nav_about`, `nav_collapse`                                                                                                                                             |
| `top_bar`                                                   | `open_search`, `toggle_motion`, `toggle_theme`                                                                                                                                                                   |
| `search_palette` (Ctrl+K)                                   | `palette_<tool>`                                                                                                                                                                                                 |
| `search`, the top of the home page                          | None                                                                                                                                                                                                             |
| `search_results`, `favourites`, `recent`, `module_<module>` | `tool_<tool>`, `favourite_<tool>`, `view_module_<module>`                                                                                                                                                        |
| `tool_<tool>`                                               | `try_sample`, `clear_all`, `tool_help`, `toggle_favourite`, `open_file`, `choose_file`, `copy_text`, `save_file`, `save_all`, `open_suggested_tool`, `sheet_<sheet>`; every other button counts as `tool_action` |
| `about`                                                     | None                                                                                                                                                                                                             |
| `not_found`                                                 | `back_home`                                                                                                                                                                                                      |
| No section                                                  | `reload_tool`, shown if a tool crashes                                                                                                                                                                           |

`nav`, `top_bar` and `search_palette` only name clicks; time is measured for the sections of the page itself. The cookie banner and Cookie settings are not tracked. New tools need nothing: `ToolShell` names them after their id.

## Check it in DebugView

In GA4, open Admin → Data display → DebugView. Then open <https://sandeeplokhande.com/projects/devtools/?ga_debug#/> in another window. If this browser has used DevToolkit before, close all its tabs first, or use a private window: until then it keeps showing the version from before the installation.

| Do this                                         | Expect                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Wait without choosing                           | Nothing                                                                                                |
| Choose Accept                                   | One `page_view`                                                                                        |
| Choose the JSON Formatter card                  | `select_content` with `tool_json`, `card`, `module_formatters`; then one `page_view` for `…/tool/json` |
| Wait 2 seconds                                  | `section_view` with `tool_json`                                                                        |
| Choose Try sample, then Format                  | `select_content` with `try_sample`, then `tool_action`                                                 |
| Press Ctrl+K, type `base64`, press Enter        | `select_content` with `palette_base64`; then one `page_view` for `…/tool/base64`                       |
| Go to Mission Control, scroll slowly to the end | `scroll_depth` with 25, 50, 75 and 100                                                                 |
| Switch to another tab for 10 seconds            | `section_time` for each section you looked at, with its seconds                                        |
| Cookie settings → Decline, then click around    | Nothing new, apart from events of the last 5 seconds before Decline                                    |
