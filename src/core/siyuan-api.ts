import { fetchPost } from "siyuan";
import {
    ConfigModule,
    hasKernelSettingRevisionSync,
    LOCAL_LAYOUTS_KEY,
    MODULE_API_MAP,
    setKernelSettingRevisionSync,
} from "./types";

/**
 * Wrapper around SiYuan kernel APIs used by the settings sync plugin.
 */

/** Fetch the full SiYuan configuration via /api/system/getConf */
export function getConf(): Promise<any> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/system/getConf", {}, (response: any) => {
            if (response.code === 0) {
                setKernelSettingRevisionSync(typeof response?.data?.revision === "number");
                resolve(response.data);
            } else {
                reject(new Error(response.msg || "Failed to get conf"));
            }
        });
    });
}

/** Get the workspace directory path from SiYuan's conf */
export async function getWorkspacePath(): Promise<string> {
    const data = await getConf();
    return data?.conf?.system?.workspaceDir || "";
}

/**
 * Apply a single configuration module using its corresponding set* API.
 *
 * After a successful update, also patch `window.siyuan.config[module]` with
 * the kernel's response (or the data we sent if the kernel returns nothing).
 * This mirrors what SiYuan's own settings UI does after each `setXxx` call
 * and is what allows changes to "feel" live for modules whose kernel handler
 * does not broadcast a UI update — reopening the SiYuan settings dialog
 * picks up the new values without requiring a restart.
 *
 * Special behaviour for the `appearance` module: the kernel's
 * `setAppearance` handler (`kernel/api/setting.go`) delegates to
 * `model.InitAppearance` (`kernel/model/appearance.go`), which silently
 * reverts `themeLight` / `themeDark` / `icon` to the built-in defaults
 * when the requested asset is not installed on the current device. We
 * compare the kernel's response against the request and reject the
 * promise with an explanatory error, otherwise users (especially on
 * mobile / HarmonyOS, where the kernel just reloads the page on
 * `setAppearance`) would see "apply succeeded" yet the theme would
 * still not match the saved profile — even after a restart.
 * `layout` module: saved layouts live in the workspace local storage
 * (`data/storage/local.json` under `local-layouts`), not in conf.json, so
 * there is no `setLayout` endpoint. Applying writes the saved list back via
 * /api/storage/setLocalStorageVal and patches `window.siyuan.storage` so the
 * layout menu picks the entries up without a restart.
 */
export function setConfModule(module: ConfigModule, data: any): Promise<void> {
    if (module === "layout") {
        const layouts = Array.isArray(data?.layouts) ? data.layouts : [];
        return setLocalStorageVal(LOCAL_LAYOUTS_KEY, layouts).then(() => {
            try {
                syncWindowConfig(module, { layouts });
            } catch (e) {
                console.debug("[settings-sync] Failed to patch window.siyuan.storage:", e);
            }
        });
    }

    const api = MODULE_API_MAP[module];
    // setKeymap expects the keymap wrapped in a "data" property
    const payload = module === "keymap" ? { data } : data;
    return new Promise((resolve, reject) => {
        fetchPost(api, payload, (response: any) => {
            if (response.code === 0) {
                // For appearance, detect when the kernel silently reverted the
                // requested theme/icon because it isn't installed on this
                // device — otherwise the apply appears to succeed but the
                // running config (and conf.json) keep the old/default values.
                // See kernel/model/appearance.go: InitAppearance() falls back
                // to "daylight" / "midnight" / "material" for missing assets.
                if (module === "appearance" && response.data) {
                    const reverted = detectAppearanceRevert(data, response.data);
                    if (reverted.length > 0) {
                        const msg = `Theme/icon not installed on this device: ${reverted.join(", ")}. ` +
                            "Please install it from SiYuan's marketplace before syncing the appearance module.";
                        console.warn(`[settings-sync] ${msg}`);
                        reject(new Error(msg));
                        return;
                    }
                }
                // On SiYuan ≤3.8 (no kernel `revision` / `settingChanged` sync),
                // patch `window.siyuan.config[module]` so reopening the settings
                // dialog reflects the saved values. On SiYuan ≥3.9, leave
                // `window.siyuan.config` untouched so the frontend's
                // `refreshSettingConfig` (`!objEquals(old, next)`) and
                // `createSectionRuntime` observe the true `old -> next` delta
                // and run live UI reactions (editor, keymap, appearance, AI, etc.).
                if (!hasKernelSettingRevisionSync()) {
                    try {
                        syncWindowConfig(module, response?.data ?? data);
                    } catch (e) {
                        // Patching window.siyuan.config is best-effort and must not
                        // break the apply flow if the runtime layout is unexpected.
                        console.debug(`[settings-sync] Failed to patch window.siyuan.config.${module}:`, e);
                    }
                }
                // SiYuan's /api/setting/setAppearance broadcasts "setAppearance",
                // whose frontend handler (`appearanceConfigApi.apply`) refreshes
                // themes, fonts and bars — NOT `entryVisibility` (top-bar items
                // such as `toolbarVIP` / `toolbarTitle`, dock icons, menus).
                // Calling /api/setting/setEntryVisibility triggers the
                // "setEntryVisibility" broadcast so those changes take effect
                // live without restarting SiYuan. Skip when the kernel response
                // omits `entryVisibility` (SiYuan ≤3.7).
                const shouldRefreshEntryVisibility =
                    module === "appearance" &&
                    data &&
                    typeof data === "object" &&
                    data.entryVisibility &&
                    typeof data.entryVisibility === "object" &&
                    (!response?.data || response.data.entryVisibility !== undefined);
                if (shouldRefreshEntryVisibility) {
                    setEntryVisibility(response?.data?.entryVisibility ?? data.entryVisibility)
                        .then(() => resolve())
                        .catch((err) => {
                            console.debug("[settings-sync] setEntryVisibility live refresh skipped:", err);
                            resolve();
                        });
                    return;
                }
                resolve();
            } else {
                console.error(`[settings-sync] Failed to set ${module}:`, response);
                reject(new Error(response.msg || `Failed to set ${module}`));
            }
        });
    });
}

/**
 * Describes a theme/icon that a profile is asking for but which is not
 * installed on the current device. `label` is the friendliest display name
 * we can find (preferring the source profile's own bilingual label like
 * "流畅 (Savor)"); falls back to the bare directory name when unknown.
 */
export interface MissingAppearanceAsset {
    field: "themeLight" | "themeDark" | "icon";
    name: string;
    label: string;
}

/**
 * Pre-flight check for the `appearance` module: returns the list of
 * theme/icon assets the profile is asking for but that are not installed
 * on the current device.
 *
 * The kernel matches purely on the on-disk **directory name** (the `name`
 * field of each entry in `lightThemes` / `darkThemes` / `icons`), regardless
 * of UI language — see `kernel/model/appearance.go` `containTheme`. So this
 * check compares `requested[field]` against `localAppearance[listKey][*].name`.
 *
 * Note the `icons` list changed shape in SiYuan 3.7.0: up to 3.6.x it is a
 * plain string array of directory names, from 3.7.0 on it is an array of
 * `{ name, label }` objects. Both forms are accepted here, for both the
 * installed list and the label lookup.
 *
 * Empty/missing requested fields are ignored — only meaningful overrides
 * are validated. When a missing entry is detected we attempt to look up a
 * friendlier label from the requested payload itself (which carries the
 * source device's `lightThemes` / `darkThemes` / `icons` arrays, including
 * their localized labels) so the resulting error tells the user exactly
 * what to install from the marketplace.
 */
export function findMissingAppearanceAssets(
    requested: any,
    localAppearance: any,
): MissingAppearanceAsset[] {
    if (!requested || typeof requested !== "object" || !localAppearance || typeof localAppearance !== "object") {
        return [];
    }
    const checks: { field: MissingAppearanceAsset["field"]; listKey: string }[] = [
        { field: "themeLight", listKey: "lightThemes" },
        { field: "themeDark", listKey: "darkThemes" },
        { field: "icon", listKey: "icons" },
    ];
    const out: MissingAppearanceAsset[] = [];
    for (const { field, listKey } of checks) {
        const want = requested[field];
        if (typeof want !== "string" || want === "") continue;
        const installed = Array.isArray(localAppearance[listKey]) ? localAppearance[listKey] : [];
        const found = installed.some((t: any) => entryName(t) === want);
        if (!found) {
            // Prefer the source profile's bilingual label (e.g. "流畅 (Savor)")
            // when available, otherwise fall back to the directory name.
            const profileList = Array.isArray(requested[listKey]) ? requested[listKey] : [];
            const entry = profileList.find((t: any) => entryName(t) === want);
            const label = entry && typeof entry.label === "string" && entry.label ? entry.label : want;
            out.push({ field, name: want, label });
        }
    }
    return out;
}

/**
 * Directory name of a theme/icon list entry. SiYuan ≤3.6.x serializes
 * `icons` as plain strings; ≥3.7.0 uses `{ name, label }` objects.
 */
function entryName(entry: any): string | undefined {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry === "object" && typeof entry.name === "string") return entry.name;
    return undefined;
}

/**
 * Build a single human-readable error message from a list of missing
 * appearance assets. Exposed so callers (pre-flight in `applyProfile`,
 * post-hoc detection in `setConfModule`) emit consistent wording.
 */
export function formatMissingAppearanceAssetsMessage(missing: MissingAppearanceAsset[]): string {
    const parts = missing.map((m) => (m.label === m.name ? `${m.field}=${m.name}` : `${m.field}=${m.label}`));
    return `Theme/icon not installed on this device: ${parts.join(", ")}. ` +
        "Please install it from SiYuan's marketplace before syncing the appearance module.";
}

/**
 * Compare requested vs returned appearance fields and return a list of
 * "field=requested" entries the kernel silently changed (because the asset
 * isn't installed on the current device). Empty/missing requested fields
 * are ignored — only meaningful overrides are checked.
 */
function detectAppearanceRevert(requested: any, returned: any): string[] {
    if (!requested || typeof requested !== "object" || !returned || typeof returned !== "object") {
        return [];
    }
    const fields = ["themeLight", "themeDark", "icon"] as const;
    const reverted: string[] = [];
    for (const f of fields) {
        const want = requested[f];
        const got = returned[f];
        if (typeof want === "string" && want !== "" && typeof got === "string" && got !== want) {
            reverted.push(`${f}=${want}`);
        }
    }
    return reverted;
}

/**
 * Patch `window.siyuan.config[module]` with the freshly-applied data so that
 * any subsequent reads from the in-memory config (e.g. when the user reopens
 * SiYuan's settings dialog) reflect the new values without a restart.
 *
 * Exported for use by other apply helpers (e.g. partial / single-setting apply).
 */
export function syncWindowConfig(module: ConfigModule, data: any): void {
    if (data == null) {
        return;
    }
    const win = (typeof window !== "undefined" ? window : undefined) as any;
    if (module === "layout") {
        const layouts = Array.isArray(data?.layouts) ? data.layouts : [];
        const storage = win?.siyuan?.storage;
        if (storage) {
            storage[LOCAL_LAYOUTS_KEY] = layouts;
        }
        return;
    }
    const cfg = win?.siyuan?.config;
    if (!cfg) {
        return;
    }
    if (module === "keymap") {
        // setKeymap accepts/returns a wrapped { data: keymap } shape in some
        // contexts; normalise to the bare keymap object.
        cfg.keymap = data?.data ?? data;
    } else {
        cfg[module] = data;
    }
}

/**
 * Update `appearance.entryVisibility` via `/api/setting/setEntryVisibility`.
 *
 * Unlike `/api/setting/setAppearance`, this endpoint broadcasts the
 * `"setEntryVisibility"` event so top-bar entries (`toolbarVIP`,
 * `toolbarTitle`, etc.), dock icons, and menus update immediately in the
 * running UI without requiring a SiYuan restart.
 */
export function setEntryVisibility(entryVisibility: any): Promise<any> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/setting/setEntryVisibility", entryVisibility, (response: any) => {
            if (response && response.code === 0) {
                const applied = response.data ?? entryVisibility;
                if (!hasKernelSettingRevisionSync()) {
                    try {
                        const win = (typeof window !== "undefined" ? window : undefined) as any;
                        if (win?.siyuan?.config?.appearance) {
                            win.siyuan.config.appearance.entryVisibility = applied;
                        }
                    } catch (e) {
                        console.debug("[settings-sync] Failed to patch window.siyuan.config.appearance.entryVisibility:", e);
                    }
                }
                resolve(applied);
            } else {
                reject(new Error(response?.msg || "Failed to set entryVisibility"));
            }
        });
    });
}

/** Read a JSON file from SiYuan's data directory. Returns parsed JSON on success, or null if not found. */
export function getFile(path: string): Promise<any> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/file/getFile", { path }, (response: any) => {
            // getFile returns the parsed file content on success,
            // or an object with { code: 404 } when the file doesn't exist,
            // or { code: <non-zero> } for other errors.
            if (response && response.code === 404) {
                resolve(null);
            } else if (response && response.code && response.code !== 0) {
                reject(new Error(response.msg || "Failed to get file"));
            } else {
                resolve(response);
            }
        });
    });
}

/** Write a JSON file to SiYuan's data directory */
export function putFile(path: string, content: any): Promise<void> {
    const formData = new FormData();
    formData.append("path", path);
    formData.append("isDir", "false");
    const blob = new Blob([JSON.stringify(content, null, 2)], { type: "application/json" });
    formData.append("file", blob);

    return new Promise((resolve, reject) => {
        fetch("/api/file/putFile", {
            method: "POST",
            body: formData,
        }).then(resp => resp.json()).then(response => {
            if (response.code === 0) {
                resolve();
            } else {
                reject(new Error(response.msg || "Failed to put file"));
            }
        }).catch(reject);
    });
}

/** Directory entry returned by /api/file/readDir */
export interface DirEntry {
    name: string;
    isDir: boolean;
}

/** List files in a directory. Returns an array of entries, or empty array if dir doesn't exist. */
export function readDir(path: string): Promise<DirEntry[]> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/file/readDir", { path }, (response: any) => {
            if (response && response.code === 404) {
                resolve([]);
            } else if (response && response.code && response.code !== 0) {
                reject(new Error(response.msg || "Failed to read directory"));
            } else if (response && response.data) {
                resolve(response.data as DirEntry[]);
            } else {
                resolve([]);
            }
        });
    });
}

/** Remove a file from SiYuan's data directory */
export function removeFile(path: string): Promise<void> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/file/removeFile", { path }, (response: any) => {
            if (response.code === 0) {
                resolve();
            } else {
                reject(new Error(response.msg || "Failed to remove file"));
            }
        });
    });
}

/** Read the workspace local storage map (data/storage/local.json) via /api/storage/getLocalStorage */
export function getLocalStorage(): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/storage/getLocalStorage", {}, (response: any) => {
            if (response && response.code === 0 && response.data && typeof response.data === "object") {
                resolve(response.data as Record<string, any>);
            } else if (response && response.code === 0) {
                resolve({});
            } else {
                reject(new Error(response?.msg || "Failed to get local storage"));
            }
        });
    });
}

/** Write a single key into the workspace local storage via /api/storage/setLocalStorageVal */
export function setLocalStorageVal(key: string, val: any): Promise<void> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/storage/setLocalStorageVal", { key, val }, (response: any) => {
            if (response && response.code === 0) {
                resolve();
            } else {
                reject(new Error(response?.msg || `Failed to set local storage key "${key}"`));
            }
        });
    });
}

/** A SiYuan workspace as reported by /api/system/getWorkspaces */
export interface WorkspaceInfo {
    /** Absolute filesystem path to the workspace root */
    path: string;
    /** True when the workspace is recorded but not currently open in any kernel */
    closed: boolean;
}

/**
 * List all SiYuan workspaces known to the running kernel.
 * Returns an empty array if the endpoint is unavailable (older versions / sandboxed builds).
 */
export function getWorkspaces(): Promise<WorkspaceInfo[]> {
    return new Promise((resolve) => {
        fetchPost("/api/system/getWorkspaces", {}, (response: any) => {
            if (response && response.code === 0 && Array.isArray(response.data)) {
                const list = response.data
                    .filter((w: any) => w && typeof w.path === "string")
                    .map((w: any) => ({ path: w.path as string, closed: !!w.closed }));
                resolve(list);
            } else {
                resolve([]);
            }
        });
    });
}

/**
 * Copy files / directories at absolute filesystem paths into another absolute directory.
 * Wraps /api/file/globalCopyFiles. The destination directory is created if needed.
 * Each entry in `srcs` is copied into `destDir` using its basename (directories are copied recursively).
 */
export function globalCopyFiles(srcs: string[], destDir: string): Promise<void> {
    return new Promise((resolve, reject) => {
        fetchPost("/api/file/globalCopyFiles", { srcs, destDir }, (response: any) => {
            if (response && response.code === 0) {
                resolve();
            } else {
                reject(new Error(response?.msg || "Failed to globalCopyFiles"));
            }
        });
    });
}

/**
 * Trigger SiYuan cloud sync.
 * Calls /api/sync/performSync to request the kernel to sync data.
 * This is a best-effort operation – errors are logged but not thrown,
 * because older SiYuan versions may not expose this endpoint.
 */
export async function performSync(): Promise<void> {
    try {
        const response = await fetch("/api/sync/performSync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
        });
        if (response.ok) {
            console.log("[settings-sync] Triggered SiYuan cloud sync");
        } else {
            console.debug("[settings-sync] performSync returned status:", response.status);
        }
    } catch (e) {
        console.debug("[settings-sync] Failed to trigger cloud sync:", e);
    }
}
