# Changelog

## v0.3.7 (2026-12-30)

* Fix mobile preview dialog UI truncation when top compatibility warnings are shown (#46, #47)
  - Prevent top warning banners, wrapped module tabs, and bottom module selectors from flex-shrinking the diff table down to 0px inside `70vh` dialog containers
  - Use a single unified vertical touch scroller on mobile (`max-width: 768px` / `isMobile`), arrange module checkboxes in a compact multi-column grid, and wrap full setting keys instead of clipping them with ellipsis

## v0.3.6 (2026-12-29)

* Preserve SiYuan 3.9 live `settingChanged` reactions, cross-version `fileTree` / `editor` semantics, and diff purity (#44)
  - Avoid prematurely overwriting `window.siyuan.config[module]` inside HTTP callbacks on SiYuan ≥3.9 (detected via `/api/system/getConf` `revision`), preserving `old → next` diffs so SiYuan's frontend `refreshSettingConfig` applies `editor`, `keymap`, `appearance`, `ai`, `export`, and `fileTree` changes live without restart (and suppress false restart prompts)
  - Migrate legacy ≤3.8 `fileTree` click booleans (`docIconClickExpand` / `parentDocClickExpand`) ↔ ≥3.9 click modes (`docIconClickMode` / `parentDocTitleClickMode`), seed missing `docTreeBatchSize` from `maxListCount`, and preserve legacy explicit `editor.rtl` via `rtlFollowLang = false`
  - Exclude `editor.emoji` MRU emoji-picker history by default (`DEFAULT_SKIP_KEYS`) and strip read-only installed theme/icon inventories from Preview / Update diffs

## v0.3.5 (2026-12-29)

* Migrate top-bar VIP / title visibility across SiYuan 3.9 and refresh `entryVisibility` live (#42)
  - Migrate legacy `conf.account` (`displayVIP` / `displayTitle`) ↔ SiYuan ≥3.9 `appearance.entryVisibility` (`topBar.toolbarVIP` / `topBar.toolbarTitle`) bidirectionally during profile apply, preview diffing, and single-setting apply
  - Call `/api/setting/setEntryVisibility` after `/api/setting/setAppearance` so top-bar paid/VIP and community title badges, dock icons, and menu visibility update immediately without restarting SiYuan

## v0.3.4 (2026-12-29)

* Fix SiYuan 3.9 compatibility for removed `account` module and local AI / wallpaper bindings (#40)
  - Skip the `account` module on SiYuan ≥3.9 (where `conf.account` and `/api/setting/setAccount` were removed) instead of failing profile applies with HTTP 404, and hide dead `account` UI entries when neither kernel nor profile carries it
  - Strip machine- and workspace-bound SiYuan 3.9 `ai` runtime fields (ChatGPT OAuth `providers[].accountID` and workspace-pinned `builtinDefault` / built-in automatic memory scopes) on save/diff, and preserve local bindings on apply
  - Add `appearance.lockScreenWallpaper` to default skip keys since lock-screen wallpaper images are stored locally per workspace

## v0.3.3 (2026-08-25)

* Add layout module: sync SiYuan's saved UI layouts across devices (#34, #35)
  - Saved layouts are captured into profiles and applied back via local storage; SiYuan's layout menu picks them up without a restart
  - Switching layouts still uses SiYuan's own layout menu, which the mobile frontend does not provide
* Fix SiYuan 3.6 ↔ 3.8 compatibility for appearance icons and AI module (#36)
  - Fix appearance icon pre-flight on SiYuan ≤3.6.x (string-form icon lists were flagged as not installed, breaking appearance applies)
  - Migrate the ai module across the 3.6 openAI ↔ 3.8 providers shape boundary when applying profiles
  - Surface cross-version migrations and skips in the apply result message
  - Show platform / SiYuan-version mismatch warnings in the preview dialog and apply confirmation
* Document the release process in RELEASING.md (#38)

## v0.3.2 (2026-04-16)

* Hide keymap `default` field from preview/diff UI (#28)
* Fix keymap filter to handle nested subcategories (editor/plugin shortcuts) (#27)

## v0.3.1 (2026-04-14)

* Add ai.openAI.apiUserAgent to default skip keys (#24)
* Fix: show account tab in preview dialogs for all config modules (#23)

## v0.3.0 (2026-04-13)

* Added account config module for syncing displayTitle and displayVIP settings (#21)
* Merged Rename and Edit Description into a ⋯ More dropdown menu (#20)
* Show update preview dialog with diff before confirming profile update (#19)

## v0.2.0 (2026-04-10)

* Unified preview and apply into a single View dialog with module selection (#16)
* Added AI config sync support with automatic API key exclusion (#15)
* Mobile UI adaptation and dark mode fixes (#15)

## v0.1.3 (2026-04-09)

* Trigger SiYuan cloud sync after saving, updating, renaming, or deleting profiles and settings
  - Automatically calls `/api/sync/performSync` after file writes so changes are synced to other devices
  - Best-effort: gracefully handles older SiYuan versions that may not support this API

## v0.1.0

* Initial release of Settings Sync plugin
* Save current SiYuan configuration as named profiles
* Apply saved profiles to replicate settings across devices
* Platform-tagged profiles with cross-platform compatibility warnings
* Selective module sync (editor, keymap, appearance, fileTree, search, tag, export, flashcard)
* Automatic backup before applying profiles
* Rename, update, and delete profiles
* Filter profiles by platform
* Multi-language support (English, Chinese)
