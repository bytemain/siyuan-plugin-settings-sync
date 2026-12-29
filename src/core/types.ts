/**
 * Type definitions for Settings Sync Plugin
 */

/** Supported platform identifiers */
export type Platform = "all" | "windows" | "darwin" | "linux" | "android" | "ios" | "harmony" | "docker";

/** Configuration module keys that can be synced */
export type ConfigModule = "editor" | "keymap" | "appearance" | "fileTree" | "search" | "export" | "flashcard" | "ai" | "account" | "layout";

/** All available config modules */
export const CONFIG_MODULES: ConfigModule[] = [
    "editor", "keymap", "appearance", "fileTree", "search", "export", "flashcard", "ai", "account", "layout"
];

/**
 * Key in SiYuan's workspace local storage (`data/storage/local.json`) that
 * holds the list of saved UI layouts (`ISaveLayout[]`: name / time / layout /
 * filesPaths). The `layout` module syncs this list; applying a specific layout
 * from the list is still done through SiYuan's own layout menu.
 */
export const LOCAL_LAYOUTS_KEY = "local-layouts";

/**
 * Mapping from config module key to the SiYuan API endpoint for applying that module.
 * The `layout` module is intentionally absent: layouts live in local storage,
 * not conf.json, and are applied via /api/storage/setLocalStorageVal instead.
 */
export const MODULE_API_MAP: Record<Exclude<ConfigModule, "layout">, string> = {
    editor: "/api/setting/setEditor",
    keymap: "/api/setting/setKeymap",
    appearance: "/api/setting/setAppearance",
    fileTree: "/api/setting/setFiletree",
    search: "/api/setting/setSearch",
    export: "/api/setting/setExport",
    flashcard: "/api/setting/setFlashcard",
    ai: "/api/setting/setAI",
    account: "/api/setting/setAccount",
};

/**
 * Modules whose changes take effect immediately (no SiYuan restart required)
 * because the kernel handler broadcasts a UI update event.
 *
 * Reference: `kernel/api/setting.go` in siyuan-note/siyuan.
 *  - `setAppearance` / `setIcon` / `setTheme` broadcast `setAppearance`,
 *    causing theme, language and icon changes to apply live.
 *
 * Other `setXxx` handlers (editor, keymap, fileTree, search, export,
 * flashcard, ai, account) only persist to `conf.json` and update the
 * in-memory `model.Conf`; the running UI keeps the previously rendered
 * values until SiYuan is restarted. The plugin still patches
 * `window.siyuan.config[mod]` after a successful apply (mirroring what
 * SiYuan's own settings UI does), so reopening the SiYuan settings dialog
 * shows the new values without restart, but other UI surfaces (top bar,
 * shortcut bindings, etc.) require a restart to refresh.
 * `layout` is also live: the apply path patches
 * `window.siyuan.storage["local-layouts"]`, and SiYuan's layout menu reads
 * that list every time it opens, so newly synced layouts show up immediately.
 */
export const MODULE_LIVE_APPLY: ReadonlySet<ConfigModule> = new Set<ConfigModule>([
    "appearance",
    "layout",
]);

/**
 * Tracks whether the running SiYuan kernel exposes the ≥3.9 `settingChanged`
 * revision protocol (`typeof data.revision === "number"` on `/api/system/getConf`).
 *
 * When active:
 *  1. Every `/api/setting/set*` endpoint broadcasts `settingChanged` with an
 *     incrementing revision, and SiYuan's frontend (`app/src/config/setting/sync.ts`)
 *     fetches the updated section and runs live DOM reactions after checking
 *     `!objEquals(window.siyuan.config[mod], next[mod])`.
 *  2. The plugin MUST NOT prematurely overwrite `window.siyuan.config[mod]`
 *     in HTTP callbacks, otherwise `objEquals` sees no diff and skips live
 *     updates (editor styles/fonts, keymap rebinding, appearance bar/font
 *     diffs, AI picker refresh, file-tree locked-notebook refresh).
 */
let kernelSettingRevisionSync = false;

export function setKernelSettingRevisionSync(enabled: boolean): void {
    kernelSettingRevisionSync = enabled;
}

export function hasKernelSettingRevisionSync(): boolean {
    return kernelSettingRevisionSync;
}

/** Returns true if the given module's changes take effect without a SiYuan restart. */
export function isLiveApplyModule(mod: ConfigModule): boolean {
    if (kernelSettingRevisionSync) {
        return true;
    }
    if (mod === "account" && !isModuleSupportedOnRuntime("account")) {
        // On SiYuan ≥3.9 `account` is migrated into `appearance.entryVisibility`
        // via /api/setting/setEntryVisibility, which broadcasts live.
        return true;
    }
    return MODULE_LIVE_APPLY.has(mod);
}

/** Outcome of applying a profile via ConfigManager.applyProfile */
export interface ApplyResult {
    /** Modules whose settings were successfully applied */
    applied: ConfigModule[];
    /**
     * Modules applied after migrating the payload across a SiYuan
     * version boundary (`ai`: 3.6 openAI ↔ 3.8 providers; `account`:
     * ≤3.8 conf.account ↔ ≥3.9 appearance.entryVisibility).
     * `toNewer` = profile from an older SiYuan applied on a newer one,
     * `toOlder` = the reverse. Surfaced so the data reshaping is visible
     * to the user in direction-appropriate wording.
     */
    migrated: { module: ConfigModule; direction: "toNewer" | "toOlder" }[];
    /**
     * Modules intentionally skipped because the profile payload could not
     * be applied safely on this SiYuan version (e.g. the `account` module
     * removed in SiYuan 3.9, or an `ai` profile without any migratable
     * provider on a ≤3.6 kernel).
     */
    skipped: ConfigModule[];
}

/**
 * Returns true when `mod` is supported by the given SiYuan `conf` object
 * (as returned under `data.conf` from `/api/system/getConf` or exposed at
 * `window.siyuan.config`).
 *
 * SiYuan 3.9 removed `conf.account` (`displayTitle` / `displayVIP`) and the
 * `/api/setting/setAccount` endpoint; keeping `"account"` in `ConfigModule`
 * preserves compatibility with SiYuan ≤3.8 while skipping it cleanly on ≥3.9.
 */
export function isModuleSupportedOnConf(mod: ConfigModule, confObj: any): boolean {
    if (mod === "account") {
        return !!confObj && typeof confObj === "object" && confObj.account !== undefined;
    }
    return true;
}

/**
 * Synchronous check against the in-memory `window.siyuan.config` when
 * running inside SiYuan's frontend; defaults to true when unavailable
 * (e.g. unit tests or early boot).
 */
export function isModuleSupportedOnRuntime(mod: ConfigModule): boolean {
    const win = (typeof window !== "undefined" ? window : undefined) as any;
    const cfg = win?.siyuan?.config;
    if (!cfg || typeof cfg !== "object") {
        return true;
    }
    return isModuleSupportedOnConf(mod, cfg);
}

/** Platform display labels */
export const PLATFORM_LABELS: Record<Platform, string> = {
    all: "All",
    windows: "Windows",
    darwin: "macOS",
    linux: "Linux",
    android: "Android",
    ios: "iOS",
    harmony: "HarmonyOS",
    docker: "Docker",
};

/** Metadata for a saved profile (embedded in each profile JSON file) */
export interface ProfileMeta {
    id: string;
    name: string;
    platform: Platform;
    createdAt: string;
    updatedAt: string;
    sourceDevice: string;
    siyuanVersion: string;
    description: string;
}

/** A complete profile with configuration data */
export interface Profile {
    id: string;
    meta: ProfileMeta;
    conf: Partial<Record<ConfigModule, any>>;
}

/** Device information for the current client */
export interface DeviceInfo {
    platform: Platform;
    frontend: string;
    backend: string;
    siyuanVersion: string;
}

/** Options for saving a new profile */
export interface SaveProfileOptions {
    name: string;
    platform: Platform;
    modules: ConfigModule[];
    description?: string;
}

/** Base path for settings sync data in SiYuan's data directory */
export const SYNC_BASE_PATH = "/data/storage/petal/siyuan-plugin-settings-sync";
export const PROFILES_DIR = `${SYNC_BASE_PATH}/profiles`;
export const SETTINGS_FILE_PATH = `${SYNC_BASE_PATH}/settings.json`;

/** Workspace-relative cache directory for remote workspace profiles */
export const REMOTE_CACHE_DIR = `${SYNC_BASE_PATH}/.remote-cache`;

/**
 * Trailing path segment (relative to a workspace root) where each workspace's
 * profiles live on disk. Used together with `globalCopyFiles` to address
 * other workspaces' profile directories.
 */
export const PROFILES_SUBPATH = "data/storage/petal/siyuan-plugin-settings-sync/profiles";

/**
 * Default keys to skip during sync.
 * These are machine-specific settings whose values (e.g. absolute paths)
 * differ between devices and would cause errors if synced.
 * Format: "module.property" (dot-separated path within module data).
 */
export const DEFAULT_SKIP_KEYS: string[] = [
    "export.pandocBin",
    "export.pandocParams",
    "ai.openAI.apiKey",
    "ai.openAI.apiUserAgent",
    "appearance.lockScreenWallpaper",
    "editor.emoji",
];

/** Plugin settings persisted to settings.json */
export interface PluginSettings {
    /** Keys to exclude when saving / applying profiles */
    skipKeys: string[];
    /**
     * Optional absolute path to a shared folder that acts as a hub between workspaces.
     * When set, this folder is offered alongside other workspaces in the manager UI.
     */
    sharedFolder?: string;
    /**
     * If true, newly saved or updated profiles are also pushed to the shared folder
     * (when configured) and to all other known SiYuan workspaces. Off by default.
     */
    autoPushOnSave?: boolean;
}

/** Identifier for the special shared-folder target in workspace-sync UI */
export const SHARED_FOLDER_TARGET_ID = "__shared__";

/** Identifier for the current workspace (default selection) */
export const CURRENT_WORKSPACE_TARGET_ID = "__current__";
