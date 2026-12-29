import { generateUUID } from "./uuid";

/**
 * Cross-version migration between SiYuan ≤3.8's `account` module
 * (`conf.account`: `displayVIP` / `displayTitle`) and SiYuan ≥3.9's
 * `appearance.entryVisibility` (`topBar.toolbarVIP` / `topBar.toolbarTitle`).
 *
 * In SiYuan 3.9, `conf.account` and `/api/setting/setAccount` were removed and
 * the two top-bar switches moved into `appearance.entryVisibility` (schema
 * version 8). Without migrating across that boundary, applying an older
 * profile on SiYuan 3.9 leaves the paid/VIP indicator and community title
 * visible in the top bar (and applying a 3.9 profile on ≤3.8 leaves
 * `conf.account` unchanged).
 */

export const TOPBAR_VIP_ENTRY = "topBar.toolbarVIP";
export const TOPBAR_TITLE_ENTRY = "topBar.toolbarTitle";
export const ENTRY_VISIBILITY_VERSION_39 = 8;

/** True when `data` carries at least one legacy `conf.account` boolean flag. */
export function isLegacyAccount(data: any): boolean {
    return (
        !!data &&
        typeof data === "object" &&
        (typeof data.displayVIP === "boolean" || typeof data.displayTitle === "boolean")
    );
}

/**
 * True when an `appearance.entryVisibility` object comes from SiYuan ≥3.9
 * (version ≥ 8 or explicitly references the 3.9 top-bar account entries).
 */
export function is39EntryVisibility(ev: any): boolean {
    if (!ev || typeof ev !== "object") {
        return false;
    }
    if (typeof ev.version === "number" && ev.version >= ENTRY_VISIBILITY_VERSION_39) {
        return true;
    }
    if (Array.isArray(ev.profiles)) {
        return ev.profiles.some(
            (p: any) =>
                p &&
                typeof p.entries === "object" &&
                p.entries !== null &&
                (TOPBAR_VIP_ENTRY in p.entries || TOPBAR_TITLE_ENTRY in p.entries),
        );
    }
    return false;
}

/**
 * Resolve the effective `{ displayVIP, displayTitle }` flags from a SiYuan ≥3.9
 * `appearance.entryVisibility` structure.
 *
 * In SiYuan 3.9's entry catalog (`app/src/config/entryVisibility/catalog.ts`),
 * both `topBar.toolbarVIP` and `topBar.toolbarTitle` default to `true` under
 * `"full"`, `"simple"`, and custom profiles that haven't overridden them.
 */
export function extractAccountFromEntryVisibility(ev: any): { displayVIP: boolean; displayTitle: boolean } {
    if (!ev || typeof ev !== "object" || ev.active === "full" || ev.active === "simple") {
        return { displayVIP: true, displayTitle: true };
    }
    const profiles = Array.isArray(ev.profiles) ? ev.profiles : [];
    const activeProfile = profiles.find((p: any) => p && typeof p === "object" && p.id === ev.active);
    if (!activeProfile || !activeProfile.entries || typeof activeProfile.entries !== "object") {
        return { displayVIP: true, displayTitle: true };
    }
    const displayVIP =
        typeof activeProfile.entries[TOPBAR_VIP_ENTRY] === "boolean"
            ? activeProfile.entries[TOPBAR_VIP_ENTRY]
            : true;
    const displayTitle =
        typeof activeProfile.entries[TOPBAR_TITLE_ENTRY] === "boolean"
            ? activeProfile.entries[TOPBAR_TITLE_ENTRY]
            : true;
    return { displayVIP, displayTitle };
}

function uniqueEntryProfileName(baseName: string, profiles: any[]): string {
    const names = new Set(
        profiles
            .filter((p) => p && typeof p.name === "string")
            .map((p) => p.name as string),
    );
    if (!names.has(baseName)) {
        return baseName;
    }
    let idx = 2;
    while (names.has(`${baseName} (${idx})`)) {
        idx++;
    }
    return `${baseName} (${idx})`;
}

/**
 * Apply legacy `account` flags (`displayVIP` / `displayTitle`) onto a SiYuan
 * `appearance.entryVisibility` object, returning a new `entryVisibility` clone.
 *
 * Mirrors SiYuan 3.9's `getWritableEntryProfile` (`entryVisibility/runtime.ts`):
 *  - When `active` already selects a custom profile in `profiles`, updates
 *    `topBar.toolbarVIP` / `topBar.toolbarTitle` on that profile in place.
 *  - When `active` is `"full"` or `"simple"` and both flags remain `true`,
 *    keeps the built-in preset untouched (both already default to visible).
 *  - When `active` is `"full"` or `"simple"` and either flag is `false`,
 *    creates and activates a custom profile with `defaults` set to that preset
 *    (`"full"` or `"simple"`) and `version >= 8` so all other entries keep
 *    following the preset.
 */
export function applyAccountToEntryVisibility(accountData: any, baseEntryVisibility: any): any {
    const ev =
        baseEntryVisibility && typeof baseEntryVisibility === "object"
            ? JSON.parse(JSON.stringify(baseEntryVisibility))
            : { version: ENTRY_VISIBILITY_VERSION_39, active: "full", profiles: [] };

    if (!Array.isArray(ev.profiles)) {
        ev.profiles = [];
    }
    if (typeof ev.active !== "string" || ev.active === "") {
        ev.active = "full";
    }

    const wantVIP = typeof accountData?.displayVIP === "boolean" ? accountData.displayVIP : undefined;
    const wantTitle = typeof accountData?.displayTitle === "boolean" ? accountData.displayTitle : undefined;
    if (wantVIP === undefined && wantTitle === undefined) {
        return ev;
    }

    let activeProfile = ev.profiles.find((p: any) => p && typeof p === "object" && p.id === ev.active);
    if (!activeProfile) {
        // Under built-in "full" and "simple" presets both entries are already visible.
        if ((wantVIP === undefined || wantVIP === true) && (wantTitle === undefined || wantTitle === true)) {
            return ev;
        }
        const template = ev.active === "simple" ? "simple" : "full";
        const win = (typeof window !== "undefined" ? window : undefined) as any;
        const baseName = win?.siyuan?.languages?.entryCustomProfile || "Custom profile";
        activeProfile = {
            id: generateUUID(),
            name: uniqueEntryProfileName(baseName, ev.profiles),
            defaults: template,
            entries: {},
            orders: {},
        };
        ev.profiles.push(activeProfile);
        ev.active = activeProfile.id;
        ev.version = Math.max(typeof ev.version === "number" ? ev.version : 0, ENTRY_VISIBILITY_VERSION_39);
    }

    if (!activeProfile.entries || typeof activeProfile.entries !== "object") {
        activeProfile.entries = {};
    }
    if (!activeProfile.orders || typeof activeProfile.orders !== "object") {
        activeProfile.orders = {};
    }
    if (wantVIP !== undefined) {
        activeProfile.entries[TOPBAR_VIP_ENTRY] = wantVIP;
    }
    if (wantTitle !== undefined) {
        activeProfile.entries[TOPBAR_TITLE_ENTRY] = wantTitle;
    }

    return ev;
}
