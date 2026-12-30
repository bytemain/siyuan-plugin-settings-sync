import { Dialog, showMessage } from "siyuan";
import { ConfigManager } from "../core/config-manager";
import { CONFIG_MODULES, ConfigModule, isModuleSupportedOnConf, ProfileMeta } from "../core/types";
import { stripKeymapDefaults } from "../utils/keymap";
import { getByPath, stripSkipKeys } from "../utils/skip-keys";
import { isModernAI, sanitizeModernAIForSync } from "../utils/ai-migrate";
import { extractAccountFromEntryVisibility, isLegacyAccount } from "../utils/account-migrate";
import { migrateModulePayloadForTarget, stripReadOnlyRuntimeFieldsForDiff } from "../utils/conf-migrate";
import { buildApplySuccessMessage } from "../utils/apply-message";
import { buildCompatWarnings } from "../utils/compat-warning";

/**
 * Compute a flat key-value diff between two objects.
 * Returns arrays of added, removed, and changed entries.
 */
interface DiffEntry {
    path: string;
    profileValue?: string;
    currentValue?: string;
}

interface DiffResult {
    added: DiffEntry[];
    removed: DiffEntry[];
    changed: DiffEntry[];
    unchanged: number;
}

function flattenObject(obj: any, prefix: string = ""): Record<string, string> {
    const result: Record<string, string> = {};
    if (obj === null || obj === undefined) return result;
    if (typeof obj !== "object") {
        result[prefix] = JSON.stringify(obj);
        return result;
    }
    if (Array.isArray(obj)) {
        // For arrays, stringify the whole thing as a leaf
        result[prefix] = JSON.stringify(obj);
        return result;
    }
    for (const key of Object.keys(obj)) {
        const newPrefix = prefix ? `${prefix}.${key}` : key;
        const val = obj[key];
        if (val !== null && typeof val === "object" && !Array.isArray(val)) {
            Object.assign(result, flattenObject(val, newPrefix));
        } else {
            result[newPrefix] = JSON.stringify(val);
        }
    }
    return result;
}

function computeDiff(profileObj: any, currentObj: any): DiffResult {
    const profileFlat = flattenObject(profileObj);
    const currentFlat = flattenObject(currentObj);

    const allKeys = new Set([...Object.keys(profileFlat), ...Object.keys(currentFlat)]);
    const added: DiffEntry[] = [];
    const removed: DiffEntry[] = [];
    const changed: DiffEntry[] = [];
    let unchanged = 0;

    for (const key of allKeys) {
        const inProfile = key in profileFlat;
        const inCurrent = key in currentFlat;

        if (inProfile && !inCurrent) {
            // Key exists in profile but not in current — will be added when applied
            added.push({ path: key, profileValue: profileFlat[key] });
        } else if (!inProfile && inCurrent) {
            // Key exists in current but not in profile — will not be overwritten, kept as-is
            removed.push({ path: key, currentValue: currentFlat[key] });
        } else if (profileFlat[key] !== currentFlat[key]) {
            changed.push({ path: key, profileValue: profileFlat[key], currentValue: currentFlat[key] });
        } else {
            unchanged++;
        }
    }

    return { added, removed, changed, unchanged };
}

function escapeHtml(str: string): string {
    if (!str) return "";
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/**
 * Prepare profile and current module data for diffing.
 * Deep-clones inputs, strips skip keys and read-only runtime-enumerated fields
 * (such as installed theme/icon inventories), optionally normalizes cross-version
 * field relocations when previewing an apply onto the current device, and strips
 * keymap `default` fields so only user-set `custom` bindings appear in the diff.
 */
export function prepareDiffData(
    profileRaw: any | undefined,
    currentRaw: any | undefined,
    mod: ConfigModule,
    skipKeys: string[],
    migrateForTarget: boolean = false,
): { profileData: any; currentData: any } {
    let profileData = profileRaw != null
        ? JSON.parse(JSON.stringify(profileRaw))
        : undefined;
    let currentData = currentRaw != null
        ? JSON.parse(JSON.stringify(currentRaw))
        : currentRaw;
    if (migrateForTarget && profileData != null && (mod === "fileTree" || mod === "editor")) {
        profileData = migrateModulePayloadForTarget(mod, profileData, currentData).data;
    }
    if (profileData != null) {
        if (mod === "ai" && isModernAI(profileData)) {
            sanitizeModernAIForSync(profileData);
        }
        stripSkipKeys(profileData, mod, skipKeys);
        stripReadOnlyRuntimeFieldsForDiff(mod, profileData);
    }
    if (currentData != null) {
        if (mod === "ai" && isModernAI(currentData)) {
            sanitizeModernAIForSync(currentData);
        }
        stripSkipKeys(currentData, mod, skipKeys);
        stripReadOnlyRuntimeFieldsForDiff(mod, currentData);
    }
    // Strip keymap `default` fields — only `custom` bindings are meaningful for users
    if (mod === "keymap") {
        if (profileData != null) profileData = stripKeymapDefaults(profileData);
        if (currentData != null) currentData = stripKeymapDefaults(currentData);
    }
    return { profileData, currentData };
}

/** Maximum characters to display for a value before truncating */
const MAX_DISPLAY_LENGTH = 120;

function truncateValue(str: string, max: number = MAX_DISPLAY_LENGTH): string {
    if (str.length <= max) return str;
    return str.slice(0, max) + "…";
}

function renderDiffTable(diff: DiffResult, i18n: any, moduleName: string, canApplyItems: boolean = true): string {
    const rows: string[] = [];
    const applyTooltip = i18n.applyItemTooltip || "Apply this setting";

    for (const entry of diff.changed) {
        const actionCell = canApplyItems
            ? `<button class="settings-sync__diff-apply-btn b3-button b3-button--small b3-button--outline" data-apply-module="${escapeHtml(moduleName)}" data-apply-path="${escapeHtml(entry.path)}" title="${applyTooltip}">✓</button>`
            : "";
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--changed" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old" title="${escapeHtml(entry.currentValue || "")}">${escapeHtml(truncateValue(entry.currentValue || ""))}</td>
            <td class="settings-sync__diff-arrow">→</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new" title="${escapeHtml(entry.profileValue || "")}">${escapeHtml(truncateValue(entry.profileValue || ""))}</td>
            <td class="settings-sync__diff-action">${actionCell}</td>
        </tr>`);
    }

    for (const entry of diff.added) {
        const actionCell = canApplyItems
            ? `<button class="settings-sync__diff-apply-btn b3-button b3-button--small b3-button--outline" data-apply-module="${escapeHtml(moduleName)}" data-apply-path="${escapeHtml(entry.path)}" title="${applyTooltip}">✓</button>`
            : "";
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--added" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old">—</td>
            <td class="settings-sync__diff-arrow">+</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new" title="${escapeHtml(entry.profileValue || "")}">${escapeHtml(truncateValue(entry.profileValue || ""))}</td>
            <td class="settings-sync__diff-action">${actionCell}</td>
        </tr>`);
    }

    for (const entry of diff.removed) {
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--removed" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old" title="${escapeHtml(entry.currentValue || "")}">${escapeHtml(truncateValue(entry.currentValue || ""))}</td>
            <td class="settings-sync__diff-arrow">−</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new">—</td>
            <td class="settings-sync__diff-action"></td>
        </tr>`);
    }

    if (rows.length === 0) {
        return `<div class="settings-sync__diff-identical">${i18n.noDifferences || "No differences — profile matches current settings."}</div>`;
    }

    return `<table class="settings-sync__diff-table">
        <thead>
            <tr>
                <th>${i18n.diffKey || "Setting"}</th>
                <th>${i18n.diffCurrent || "Current"}</th>
                <th></th>
                <th>${i18n.diffProfile || "Profile"}</th>
                <th></th>
            </tr>
        </thead>
        <tbody>${rows.join("")}</tbody>
    </table>
    <div class="settings-sync__diff-summary">
        ${diff.changed.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--changed">${diff.changed.length} ${i18n.diffChanged || "changed"}</span>` : ""}
        ${diff.added.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--added">${diff.added.length} ${i18n.diffAdded || "added"}</span>` : ""}
        ${diff.removed.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--removed">${diff.removed.length} ${i18n.diffRemoved || "removed"}</span>` : ""}
        ${diff.unchanged > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--unchanged">${diff.unchanged} ${i18n.diffUnchanged || "unchanged"}</span>` : ""}
    </div>`;
}

/**
 * Render a diff table for the update preview.
 * Shows what will change in the saved profile: "Saved (Old)" → "Current (New)".
 * No individual apply buttons since the action is to overwrite the whole profile.
 *
 * Expects diff computed as computeDiff(savedProfileData, currentDeviceConf):
 *  - changed: profileValue = saved (old), currentValue = current (new)
 *  - added:   in saved but not current → keys being removed; has profileValue
 *  - removed: in current but not saved → keys being added; has currentValue
 */
function renderUpdateDiffTable(diff: DiffResult, i18n: any): string {
    const rows: string[] = [];

    for (const entry of diff.changed) {
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--changed" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old" title="${escapeHtml(entry.profileValue || "")}">${escapeHtml(truncateValue(entry.profileValue || ""))}</td>
            <td class="settings-sync__diff-arrow">→</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new" title="${escapeHtml(entry.currentValue || "")}">${escapeHtml(truncateValue(entry.currentValue || ""))}</td>
        </tr>`);
    }

    // "removed" from computeDiff = in current but not saved → new keys being added to the profile
    for (const entry of diff.removed) {
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--added" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old">—</td>
            <td class="settings-sync__diff-arrow">+</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new" title="${escapeHtml(entry.currentValue || "")}">${escapeHtml(truncateValue(entry.currentValue || ""))}</td>
        </tr>`);
    }

    // "added" from computeDiff = in saved but not current → keys being removed from the profile
    for (const entry of diff.added) {
        rows.push(`<tr class="settings-sync__diff-row settings-sync__diff-row--removed" data-diff-path="${escapeHtml(entry.path)}">
            <td class="settings-sync__diff-key" title="${escapeHtml(entry.path)}">${escapeHtml(entry.path)}</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--old" title="${escapeHtml(entry.profileValue || "")}">${escapeHtml(truncateValue(entry.profileValue || ""))}</td>
            <td class="settings-sync__diff-arrow">−</td>
            <td class="settings-sync__diff-val settings-sync__diff-val--new">—</td>
        </tr>`);
    }

    if (rows.length === 0) {
        return "";
    }

    return `<table class="settings-sync__diff-table">
        <thead>
            <tr>
                <th>${i18n.diffKey || "Setting"}</th>
                <th>${i18n.diffProfile || "Profile"}</th>
                <th></th>
                <th>${i18n.diffCurrent || "Current"}</th>
            </tr>
        </thead>
        <tbody>${rows.join("")}</tbody>
    </table>
    <div class="settings-sync__diff-summary">
        ${diff.changed.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--changed">${diff.changed.length} ${i18n.diffChanged || "changed"}</span>` : ""}
        ${diff.removed.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--added">${diff.removed.length} ${i18n.diffAdded || "added"}</span>` : ""}
        ${diff.added.length > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--removed">${diff.added.length} ${i18n.diffRemoved || "removed"}</span>` : ""}
        ${diff.unchanged > 0 ? `<span class="settings-sync__diff-badge settings-sync__diff-badge--unchanged">${diff.unchanged} ${i18n.diffUnchanged || "unchanged"}</span>` : ""}
    </div>`;
}

/**
 * Open a dialog that previews what will change when updating a profile with current device settings.
 * Shows the diff between saved profile (old) and current config (new), then confirms the update.
 *
 * @param onUpdated  Callback invoked after a successful update (e.g. to refresh the profile list).
 */
export function openUpdatePreviewDialog(
    configManager: ConfigManager,
    profile: ProfileMeta,
    i18n: any,
    onUpdated: () => void,
    isMobile: boolean = false,
): void {
    const mobileClass = isMobile ? " settings-sync--mobile" : "";
    const dialog = new Dialog({
        title: `📝 ${i18n.updatePreviewTitle || "Update Preview"} — ${profile.name}`,
        content: `<div class="settings-sync__preview-dialog${mobileClass} b3-dialog__content">
            <div class="settings-sync__preview-loading">${i18n.loading || "Loading..."}</div>
        </div>`,
        width: isMobile ? "100%" : "800px",
    });

    const container = dialog.element.querySelector(".settings-sync__preview-dialog") as HTMLElement;

    (async () => {
        try {
            const fullProfile = await configManager.getProfile(profile.id);
            if (!fullProfile) {
                container.innerHTML = `<div class="settings-sync__error">${i18n.profileNotFound || "Profile not found"}</div>`;
                return;
            }

            const currentConf = await configManager.getCurrentConf(CONFIG_MODULES);

            // Hide modules removed from the current SiYuan version (e.g.
            // `account` on ≥3.9) unless the saved profile still carries them.
            const allModules = CONFIG_MODULES.filter(
                (mod) => isModuleSupportedOnConf(mod, currentConf) || fullProfile.conf[mod] !== undefined,
            );

            const skipKeys = configManager.getSkipKeys();

            // Compute diffs: saved profile (old) vs current device config (new)
            const diffs: Record<string, DiffResult> = {};
            for (const mod of allModules) {
                const { profileData, currentData } = prepareDiffData(
                    fullProfile.conf[mod], currentConf[mod], mod, skipKeys,
                );
                // profileValue = saved value (old), currentValue = device value (new)
                diffs[mod] = computeDiff(profileData, currentData);
            }

            // Count total changes per module for tab badges
            const tabBadges = allModules.map((mod) => {
                const d = diffs[mod];
                return d.changed.length + d.added.length + d.removed.length;
            });

            const totalChanges = tabBadges.reduce((sum, b) => sum + b, 0);

            const tabsHtml = allModules.map((mod, idx) => {
                const label = i18n[mod] || mod;
                const active = idx === 0 ? "settings-sync__preview-tab--active" : "";
                const badge = tabBadges[idx] > 0
                    ? `<span class="settings-sync__preview-tab-badge">${tabBadges[idx]}</span>`
                    : "<span class=\"settings-sync__preview-tab-badge settings-sync__preview-tab-badge--ok\">✓</span>";
                return `<button class="settings-sync__preview-tab ${active}" data-module="${mod}">${label} ${badge}</button>`;
            }).join("");

            if (totalChanges === 0) {
                container.innerHTML = `
                    <div class="settings-sync__preview-tabs">${tabsHtml}</div>
                    <div class="settings-sync__diff-identical">${i18n.noUpdateChanges || "No differences — current settings match the saved profile."}</div>
                `;
                return;
            }

            container.innerHTML = `
                <div class="settings-sync__preview-desc">${i18n.updatePreviewDesc || "The following changes will be saved to the profile. Current device settings will overwrite the saved values."}</div>
                <div class="settings-sync__preview-tabs">${tabsHtml}</div>
                <div class="settings-sync__preview-content" data-container="diff-content">
                    ${renderUpdateDiffTable(diffs[allModules[0]], i18n)}
                </div>
                <div class="settings-sync__form-actions">
                    <button class="b3-button b3-button--outline" data-action="confirm-update">${i18n.confirmUpdateBtn || "Confirm Update"}</button>
                </div>
            `;

            // Tab switching
            const diffContent = container.querySelector("[data-container=\"diff-content\"]") as HTMLElement;
            container.querySelectorAll(".settings-sync__preview-tab").forEach((tab) => {
                tab.addEventListener("click", () => {
                    container.querySelectorAll(".settings-sync__preview-tab").forEach((t) =>
                        t.classList.remove("settings-sync__preview-tab--active")
                    );
                    tab.classList.add("settings-sync__preview-tab--active");
                    const mod = tab.getAttribute("data-module") as ConfigModule;
                    if (mod && diffs[mod]) {
                        diffContent.innerHTML = renderUpdateDiffTable(diffs[mod], i18n);
                    }
                });
            });

            // Confirm Update
            container.querySelector("[data-action=\"confirm-update\"]")?.addEventListener("click", async () => {
                try {
                    await configManager.updateProfile(profile.id);
                    showMessage(i18n.updateSuccess || "Configuration updated");
                    dialog.destroy();
                    onUpdated();
                } catch (e: any) {
                    showMessage(`${i18n.updateFailed || "Update failed"}: ${e.message}`);
                }
            });
        } catch (e: any) {
            container.innerHTML = `<div class="settings-sync__error">${i18n.previewFailed || "Failed to load preview"}: ${escapeHtml(e.message)}</div>`;
        }
    })();
}

/**
 * Open a dialog that previews profile content with a diff against current settings.
 */
export function openPreviewDialog(
    configManager: ConfigManager,
    profile: ProfileMeta,
    i18n: any,
    isMobile: boolean = false,
): void {
    const mobileClass = isMobile ? " settings-sync--mobile" : "";
    const dialog = new Dialog({
        title: `🔍 ${i18n.previewTitle || "Preview & Compare"} — ${profile.name}`,
        content: `<div class="settings-sync__preview-dialog${mobileClass} b3-dialog__content">
            <div class="settings-sync__preview-loading">${i18n.loading || "Loading..."}</div>
        </div>`,
        width: isMobile ? "100%" : "800px",
    });

    const container = dialog.element.querySelector(".settings-sync__preview-dialog") as HTMLElement;

    // Load data and render
    (async () => {
        try {
            const fullProfile = await configManager.getProfile(profile.id);
            if (!fullProfile) {
                container.innerHTML = `<div class="settings-sync__error">${i18n.profileNotFound || "Profile not found"}</div>`;
                return;
            }

            const currentConf = await configManager.getCurrentConf(CONFIG_MODULES);

            // Hide modules removed from the current SiYuan version (e.g.
            // `account` on ≥3.9) unless the saved profile still carries them.
            const allModules = CONFIG_MODULES.filter(
                (mod) => isModuleSupportedOnConf(mod, currentConf) || fullProfile.conf[mod] !== undefined,
            );

            // Strip skip keys from profile data so old saved keys don't appear in diff
            const skipKeys = configManager.getSkipKeys();

            // Pre-compute diffs. On SiYuan ≥3.9 `conf.account` moved into
            // `appearance.entryVisibility`, so legacy `account` profiles are
            // diffed against the effective top-bar VIP/title visibility.
            const diffs: Record<string, DiffResult> = {};
            for (const mod of allModules) {
                const effectiveCurrent =
                    mod === "account" &&
                    !isModuleSupportedOnConf("account", currentConf) &&
                    isLegacyAccount(fullProfile.conf.account)
                        ? extractAccountFromEntryVisibility(currentConf.appearance?.entryVisibility)
                        : currentConf[mod];
                const { profileData, currentData } = prepareDiffData(
                    fullProfile.conf[mod], effectiveCurrent, mod, skipKeys, true,
                );
                diffs[mod] = computeDiff(profileData, currentData);
            }

            const canApplyModuleOnCurrent = (mod: ConfigModule) =>
                isModuleSupportedOnConf(mod, currentConf) ||
                (mod === "account" && isLegacyAccount(fullProfile.conf.account));

            // Count total changes per module for tab badges
            const tabBadges = allModules.map((mod) => {
                const d = diffs[mod];
                const total = d.changed.length + d.added.length + d.removed.length;
                return total;
            });

            const tabsWithBadges = allModules.map((mod, idx) => {
                const label = i18n[mod] || mod;
                const active = idx === 0 ? "settings-sync__preview-tab--active" : "";
                const badge = tabBadges[idx] > 0
                    ? `<span class="settings-sync__preview-tab-badge">${tabBadges[idx]}</span>`
                    : "<span class=\"settings-sync__preview-tab-badge settings-sync__preview-tab-badge--ok\">✓</span>";
                return `<button class="settings-sync__preview-tab ${active}" data-module="${mod}">${label} ${badge}</button>`;
            }).join("");

            const moduleCheckboxes = allModules.map((mod, idx) => {
                const label = i18n[mod] || mod;
                const supported = canApplyModuleOnCurrent(mod);
                const hasDiff = tabBadges[idx] > 0;
                const checked = supported && hasDiff ? "checked" : "";
                const unsupportedAttr = supported ? "" : "data-unsupported=\"true\"";
                return `<label class="settings-sync__checkbox">
                    <input type="checkbox" name="preview-module" value="${mod}" ${checked} ${unsupportedAttr} />
                    <span>${label}</span>
                </label>`;
            }).join("\n");

            // Platform / SiYuan-version mismatch warnings (shown before the
            // user decides which modules to apply)
            const warnings = buildCompatWarnings(profile, configManager.getDeviceInfo(), i18n);
            const warningsHtml = warnings.length > 0
                ? `<div class="settings-sync__warning">⚠️ ${warnings.map(escapeHtml).join("<br>")}</div>`
                : "";

            container.innerHTML = `
                ${warningsHtml}
                <div class="settings-sync__preview-tabs">${tabsWithBadges}</div>
                <div class="settings-sync__preview-content" data-container="diff-content">
                    ${renderDiffTable(diffs[allModules[0]], i18n, allModules[0], canApplyModuleOnCurrent(allModules[0]))}
                </div>
                <div class="settings-sync__preview-modules">
                    <div class="settings-sync__preview-modules-header">
                        <label class="settings-sync__label">${i18n.selectModules || "Select modules to apply"}:</label>
                        <div class="settings-sync__preview-modules-toggle">
                            <button class="b3-button b3-button--small b3-button--outline" data-action="select-all">${i18n.selectAll || "Select All"}</button>
                            <button class="b3-button b3-button--small b3-button--outline" data-action="deselect-all">${i18n.deselectAll || "Deselect All"}</button>
                        </div>
                    </div>
                    <div class="settings-sync__modules">${moduleCheckboxes}</div>
                </div>
                <div class="settings-sync__form-actions">
                    <button class="b3-button b3-button--outline" data-action="backup-apply-selected">${i18n.backupAndApplySelected || "Backup & Apply Selected"}</button>
                    <button class="b3-button b3-button--text" data-action="apply-selected">${i18n.applySelected || "Apply Selected"}</button>
                </div>
            `;

            // Get stripped profile module data for retrieving raw values when applying
            const strippedProfileData: Record<string, any> = {};
            for (const mod of allModules) {
                if (fullProfile.conf[mod] != null) {
                    let data = JSON.parse(JSON.stringify(fullProfile.conf[mod]));
                    if (mod === "fileTree" || mod === "editor") {
                        data = migrateModulePayloadForTarget(mod, data, currentConf[mod]).data;
                    }
                    if (mod === "ai" && isModernAI(data)) {
                        sanitizeModernAIForSync(data);
                    }
                    stripSkipKeys(data, mod, skipKeys);
                    stripReadOnlyRuntimeFieldsForDiff(mod, data);
                    strippedProfileData[mod] = data;
                }
            }

            /** Bind apply-button click handlers for the currently visible diff tab */
            const bindApplyButtons = (parentEl: HTMLElement) => {
                parentEl.querySelectorAll(".settings-sync__diff-apply-btn").forEach((btn) => {
                    btn.addEventListener("click", async (e) => {
                        const target = e.currentTarget as HTMLButtonElement;
                        const mod = target.getAttribute("data-apply-module");
                        const path = target.getAttribute("data-apply-path");
                        if (!mod || !path || !CONFIG_MODULES.includes(mod as ConfigModule)) return;

                        const pathParts = path.split(".");
                        const rawValue = getByPath(strippedProfileData[mod], pathParts);
                        if (rawValue === undefined) return;

                        target.disabled = true;
                        try {
                            await configManager.applySingleSetting(mod as ConfigModule, path, rawValue);

                            // Mark the row as applied
                            const row = target.closest("tr");
                            if (row) {
                                row.classList.add("settings-sync__diff-row--applied");
                            }
                            target.classList.add("settings-sync__diff-apply-btn--done");

                            showMessage(i18n.applyItemSuccess || "Setting applied");
                        } catch (err: any) {
                            target.disabled = false;
                            showMessage(`${i18n.applyItemFailed || "Failed to apply setting"}: ${err.message}`);
                        }
                    });
                });
            };

            // Bind for the initially visible tab
            const diffContent = container.querySelector("[data-container=\"diff-content\"]") as HTMLElement;
            bindApplyButtons(diffContent);

            // Tab switching
            container.querySelectorAll(".settings-sync__preview-tab").forEach((tab) => {
                tab.addEventListener("click", () => {
                    container.querySelectorAll(".settings-sync__preview-tab").forEach((t) =>
                        t.classList.remove("settings-sync__preview-tab--active")
                    );
                    tab.classList.add("settings-sync__preview-tab--active");
                    const mod = tab.getAttribute("data-module") as ConfigModule;
                    if (mod && diffs[mod]) {
                        diffContent.innerHTML = renderDiffTable(
                            diffs[mod],
                            i18n,
                            mod,
                            canApplyModuleOnCurrent(mod),
                        );
                        bindApplyButtons(diffContent);
                    }
                });
            });

            // Select All / Deselect All
            container.querySelector("[data-action=\"select-all\"]")?.addEventListener("click", () => {
                container.querySelectorAll<HTMLInputElement>("input[name=\"preview-module\"]").forEach((el) => {
                    el.checked = el.getAttribute("data-unsupported") !== "true";
                });
            });
            container.querySelector("[data-action=\"deselect-all\"]")?.addEventListener("click", () => {
                container.querySelectorAll<HTMLInputElement>("input[name=\"preview-module\"]").forEach((el) => {
                    el.checked = false;
                });
            });

            // Apply Selected modules
            const doApplySelected = async (withBackup: boolean) => {
                const moduleChecks = container.querySelectorAll<HTMLInputElement>("input[name=\"preview-module\"]:checked");
                const modules: ConfigModule[] = [];
                moduleChecks.forEach((el) => {
                    modules.push(el.value as ConfigModule);
                });

                if (modules.length === 0) {
                    showMessage(i18n.modulesRequired || "Please select at least one module");
                    return;
                }

                try {
                    if (withBackup) {
                        await configManager.createAutoBackup(i18n.autoBackupPrefix || "Auto backup before apply");
                    }
                    const result = await configManager.applyProfile(profile.id, modules);
                    showMessage(buildApplySuccessMessage(result, i18n));
                    dialog.destroy();
                } catch (e: any) {
                    showMessage(`${i18n.applyFailed || "Apply failed"}: ${e.message}`);
                }
            };

            container.querySelector("[data-action=\"apply-selected\"]")?.addEventListener("click", () => doApplySelected(false));
            container.querySelector("[data-action=\"backup-apply-selected\"]")?.addEventListener("click", () => doApplySelected(true));
        } catch (e: any) {
            container.innerHTML = `<div class="settings-sync__error">${i18n.previewFailed || "Failed to load preview"}: ${escapeHtml(e.message)}</div>`;
        }
    })();
}
