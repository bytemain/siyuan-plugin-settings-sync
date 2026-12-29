import { Constants } from "siyuan";
import {
    ApplyResult,
    ConfigModule,
    CONFIG_MODULES,
    DEFAULT_SKIP_KEYS,
    DeviceInfo,
    isModuleSupportedOnConf,
    LOCAL_LAYOUTS_KEY,
    PluginSettings,
    Profile,
    ProfileMeta,
    PROFILES_DIR,
    SaveProfileOptions,
    SETTINGS_FILE_PATH,
} from "./types";
import { findMissingAppearanceAssets, formatMissingAppearanceAssetsMessage, getConf, getFile, getLocalStorage, performSync, putFile, readDir, removeFile, setConfModule, setEntryVisibility } from "./siyuan-api";
import { detectPlatform, getDeviceName } from "../utils/platform";
import { generateUUID } from "../utils/uuid";
import { filterCustomKeymap, isSparseKeymap, mergeKeymap } from "../utils/keymap";
import { preserveLocalSkipKeys, setByPath, stripSkipKeys } from "../utils/skip-keys";
import {
    isLegacyAI,
    isModernAI,
    migrateLegacyAI,
    migrateModernAIToLegacy,
    preserveLocalModernAIBindings,
    sanitizeModernAIForSync,
} from "../utils/ai-migrate";
import {
    applyAccountToEntryVisibility,
    extractAccountFromEntryVisibility,
    is39EntryVisibility,
    isLegacyAccount,
} from "../utils/account-migrate";
import { migrateModulePayloadForTarget } from "../utils/conf-migrate";

/**
 * Read the saved UI layouts from the workspace local storage.
 * Returns `{ layouts: [...] }` when at least one layout is saved, or null when
 * the user has never saved a layout (so the module is simply omitted from
 * profiles instead of storing / applying an empty list that would wipe the
 * target device's layouts).
 */
async function captureLayouts(): Promise<{ layouts: any[] } | null> {
    const storage = await getLocalStorage();
    const layouts = storage[LOCAL_LAYOUTS_KEY];
    if (!Array.isArray(layouts) || layouts.length === 0) {
        return null;
    }
    return { layouts: JSON.parse(JSON.stringify(layouts)) };
}

/**
 * ConfigManager handles all CRUD operations for configuration profiles.
 * Profiles are stored as individual JSON files under data/storage/petal/siyuan-plugin-settings-sync/profiles/
 * and discovered by scanning the directory (no manifest index file).
 * This avoids sync conflicts when multiple devices modify profiles concurrently.
 */
export class ConfigManager {
    /** In-memory cache of profile metadata, populated by scanProfiles() */
    private profilesCache: ProfileMeta[] = [];

    /** Plugin settings (skip keys, etc.) */
    private settings: PluginSettings = { skipKeys: [...DEFAULT_SKIP_KEYS], sharedFolder: "", autoPushOnSave: false };

    /** Optional callback invoked with a profile id whenever a profile is saved or updated. */
    private onProfilePersisted?: (profileId: string) => void;

    /** Initialize the config manager by loading settings and scanning profiles directory */
    async init(): Promise<void> {
        await this.loadSettings();
        await this.scanProfiles();
    }

    /** Register a side-effect callback fired after a profile is saved or updated. */
    setOnProfilePersisted(cb: (profileId: string) => void): void {
        this.onProfilePersisted = cb;
    }

    // ── Settings persistence ──────────────────────────────────────

    /** Load plugin settings from disk (merges with defaults) */
    async loadSettings(): Promise<void> {
        try {
            const data = await getFile(SETTINGS_FILE_PATH);
            if (data && typeof data === "object") {
                if (Array.isArray(data.skipKeys)) {
                    this.settings.skipKeys = data.skipKeys;
                }
                if (typeof data.sharedFolder === "string") {
                    this.settings.sharedFolder = data.sharedFolder;
                }
                if (typeof data.autoPushOnSave === "boolean") {
                    this.settings.autoPushOnSave = data.autoPushOnSave;
                }
            }
        } catch {
            // Use defaults if settings file doesn't exist or can't be read
        }
    }

    /** Persist current plugin settings to disk */
    async saveSettings(): Promise<void> {
        await putFile(SETTINGS_FILE_PATH, this.settings);
        performSync();
    }

    /** Get the current skip keys list */
    getSkipKeys(): string[] {
        return [...this.settings.skipKeys];
    }

    /** Replace the skip keys list and persist */
    async setSkipKeys(keys: string[]): Promise<void> {
        this.settings.skipKeys = keys;
        await this.saveSettings();
    }

    /** Get the configured shared-folder absolute path (empty string if unset) */
    getSharedFolder(): string {
        return this.settings.sharedFolder || "";
    }

    /** Get whether auto-push to other workspaces / shared folder is enabled */
    getAutoPushOnSave(): boolean {
        return !!this.settings.autoPushOnSave;
    }

    /** Update the workspace-sync related settings and persist */
    async setWorkspaceSyncSettings(sharedFolder: string, autoPushOnSave: boolean): Promise<void> {
        this.settings.sharedFolder = sharedFolder;
        this.settings.autoPushOnSave = autoPushOnSave;
        await this.saveSettings();
    }

    /**
     * Scan the profiles directory and read metadata from each profile file.
     * This replaces the manifest-based approach to avoid sync conflicts.
     */
    private async scanProfiles(): Promise<void> {
        const entries = await readDir(PROFILES_DIR);
        const profiles: ProfileMeta[] = [];

        for (const entry of entries) {
            if (entry.isDir || !entry.name.endsWith(".json")) {
                continue;
            }

            try {
                const path = `${PROFILES_DIR}/${entry.name}`;
                const data = await getFile(path);
                if (data && typeof data === "object" && data.id && data.meta) {
                    profiles.push(data.meta as ProfileMeta);
                }
            } catch {
                // Skip files that can't be read or parsed
                continue;
            }
        }

        this.profilesCache = profiles;
    }

    /** Get the list of all saved profile metadata */
    async listProfiles(): Promise<ProfileMeta[]> {
        return this.profilesCache;
    }

    /** Read a full profile (with config data) by ID */
    async getProfile(profileId: string): Promise<Profile | null> {
        const path = `${PROFILES_DIR}/${profileId}.json`;
        const data = await getFile(path);
        if (data && typeof data === "object" && data.id) {
            return data as Profile;
        }
        return null;
    }

    /** Get current device info */
    getDeviceInfo(): DeviceInfo {
        return {
            platform: detectPlatform(),
            frontend: "",
            backend: "",
            siyuanVersion: Constants.SIYUAN_VERSION || "unknown",
        };
    }

    /**
     * Get the current SiYuan configuration for the specified modules (public for preview/diff).
     * If filterKeymap is true (default), keymap data is filtered to only show customized bindings.
     */
    async getCurrentConf(modules: ConfigModule[], filterKeymap: boolean = true): Promise<Partial<Record<ConfigModule, any>>> {
        const confData = await getConf();
        const conf: Partial<Record<ConfigModule, any>> = {};
        for (const mod of modules) {
            if (mod === "layout") {
                // Layouts live in local storage, not conf.json
                const layoutData = await captureLayouts();
                if (layoutData) conf[mod] = layoutData;
                continue;
            }
            if (confData.conf && confData.conf[mod] != null) {
                let modData = JSON.parse(JSON.stringify(confData.conf[mod]));
                if (filterKeymap && mod === "keymap") {
                    modData = filterCustomKeymap(modData);
                }
                if (mod === "ai" && isModernAI(modData)) {
                    sanitizeModernAIForSync(modData);
                }
                // Strip skip keys so preview/diff doesn't show machine-specific values
                stripSkipKeys(modData, mod, this.settings.skipKeys);
                conf[mod] = modData;
            }
        }
        return conf;
    }

    /** Capture current SiYuan configuration for the specified modules */
    private async captureCurrentConf(modules: ConfigModule[]): Promise<Partial<Record<ConfigModule, any>>> {
        const confData = await getConf();
        const conf: Partial<Record<ConfigModule, any>> = {};
        for (const mod of modules) {
            if (mod === "layout") {
                // Layouts live in local storage, not conf.json
                const layoutData = await captureLayouts();
                if (layoutData) conf[mod] = layoutData;
                continue;
            }
            if (confData.conf && confData.conf[mod] != null) {
                let modData = JSON.parse(JSON.stringify(confData.conf[mod]));
                // For keymap, only save user-customized bindings (filter out defaults)
                if (mod === "keymap") {
                    modData = filterCustomKeymap(modData);
                }
                if (mod === "ai" && isModernAI(modData)) {
                    sanitizeModernAIForSync(modData);
                }
                // Remove machine-specific keys before saving
                stripSkipKeys(modData, mod, this.settings.skipKeys);
                conf[mod] = modData;
            }
        }
        return conf;
    }

    /** Save the current configuration as a new profile */
    async saveProfile(options: SaveProfileOptions): Promise<ProfileMeta> {
        const { name, platform, modules, description } = options;
        const id = generateUUID();
        const now = new Date().toISOString();
        const deviceInfo = this.getDeviceInfo();

        const conf = await this.captureCurrentConf(modules);

        const meta: ProfileMeta = {
            id,
            name,
            platform,
            createdAt: now,
            updatedAt: now,
            sourceDevice: getDeviceName(),
            siyuanVersion: deviceInfo.siyuanVersion,
            description: description || "",
        };

        const profile: Profile = { id, meta, conf };

        // Write the profile file (no manifest needed)
        await putFile(`${PROFILES_DIR}/${id}.json`, profile);
        performSync();

        // Update in-memory cache
        this.profilesCache.push(meta);

        // Notify external listeners (e.g. WorkspaceSync auto-push)
        this.onProfilePersisted?.(id);

        return meta;
    }

    /**
     * Apply a saved profile's configuration to the current device.
     * Returns an ApplyResult listing which modules were applied, which were
     * migrated across a SiYuan version boundary, and which were skipped, so
     * callers can show accurate restart / migration / skip hints (vs modules
     * silently absent because the profile didn't contain them).
     */
    async applyProfile(profileId: string, modules: ConfigModule[]): Promise<ApplyResult> {
        const profile = await this.getProfile(profileId);
        if (!profile) {
            throw new Error("Profile not found");
        }

        // Fetch current conf once so we can preserve local skip-key values
        const confData = await getConf();
        const errors: string[] = [];
        const applied: ConfigModule[] = [];
        const migrated: { module: ConfigModule; direction: "toNewer" | "toOlder" }[] = [];
        const skipped: ConfigModule[] = [];

        const kernelHasAccount = isModuleSupportedOnConf("account", confData?.conf);
        const appearanceIdx = modules.indexOf("appearance");
        const accountIdx = modules.indexOf("account");
        const foldAccountIntoAppearance =
            !kernelHasAccount &&
            appearanceIdx !== -1 &&
            accountIdx !== -1 &&
            appearanceIdx < accountIdx &&
            profile.conf.appearance !== undefined &&
            isLegacyAccount(profile.conf.account);

        for (const mod of modules) {
            if (profile.conf[mod] !== undefined) {
                // SiYuan ≥3.9 removed `conf.account` and `/api/setting/setAccount`,
                // moving `displayVIP` and `displayTitle` into
                // `appearance.entryVisibility` (`topBar.toolbarVIP` /
                // `topBar.toolbarTitle`). Migrate legacy `account` profiles into
                // `entryVisibility` instead of dropping them or hitting HTTP 404.
                if (mod === "account" && !kernelHasAccount) {
                    if (!isLegacyAccount(profile.conf.account)) {
                        console.info("[settings-sync] Skipping account module: no migratable flags");
                        skipped.push(mod);
                        continue;
                    }
                    if (foldAccountIntoAppearance && applied.includes("appearance")) {
                        applied.push("account");
                        migrated.push({ module: "account", direction: "toNewer" });
                        continue;
                    }
                    try {
                        const accountToMigrate = JSON.parse(JSON.stringify(profile.conf.account));
                        const localVirtualAccount = extractAccountFromEntryVisibility(
                            confData.conf?.appearance?.entryVisibility,
                        );
                        preserveLocalSkipKeys(accountToMigrate, localVirtualAccount, "account", this.settings.skipKeys);
                        const nextEV = applyAccountToEntryVisibility(
                            accountToMigrate,
                            confData.conf?.appearance?.entryVisibility,
                        );
                        await setEntryVisibility(nextEV);
                        applied.push("account");
                        migrated.push({ module: "account", direction: "toNewer" });
                    } catch (e: any) {
                        console.error("[settings-sync] Failed to migrate module \"account\":", e);
                        errors.push(`account: ${e.message}`);
                    }
                    continue;
                }
                if (!isModuleSupportedOnConf(mod, confData?.conf)) {
                    console.info(`[settings-sync] Skipping ${mod} module: unsupported on this SiYuan version`);
                    skipped.push(mod);
                    continue;
                }
                try {
                    let dataToApply = JSON.parse(JSON.stringify(profile.conf[mod]));

                    // For keymap: if the saved profile only contains customizations (sparse),
                    // merge them into the current full keymap instead of replacing everything
                    if (mod === "keymap" && isSparseKeymap(dataToApply)) {
                        if (confData.conf && confData.conf.keymap) {
                            dataToApply = mergeKeymap(confData.conf.keymap, dataToApply);
                        }
                    }

                    // For ai: SiYuan 3.8 restructured the module (ai.openAI →
                    // ai.providers[] + per-scene sections). Migrate across the
                    // boundary so a profile from the other shape doesn't get
                    // dropped by the kernel or wipe local settings. See
                    // utils/ai-migrate.ts for what is and isn't mappable.
                    if (mod === "ai") {
                        const localAI = confData.conf?.ai;
                        if (isLegacyAI(dataToApply) && isModernAI(localAI)) {
                            dataToApply = migrateLegacyAI(dataToApply, localAI);
                            migrated.push({ module: mod, direction: "toNewer" });
                        } else if (isModernAI(dataToApply) && isLegacyAI(localAI)) {
                            const migratedAI = migrateModernAIToLegacy(dataToApply);
                            if (!migratedAI) {
                                // No usable provider/model in the profile — skip the
                                // module instead of wiping the local AI settings.
                                console.info("[settings-sync] Skipping ai module: profile has no migratable provider/model");
                                skipped.push(mod);
                                continue;
                            }
                            dataToApply = migratedAI;
                            migrated.push({ module: mod, direction: "toOlder" });
                        }
                        if (isModernAI(dataToApply)) {
                            preserveLocalModernAIBindings(dataToApply, localAI);
                        }
                    }

                    // For fileTree / editor: migrate renamed fields and
                    // startup-migration defaults across the 3.8 ↔ 3.9 boundary
                    // that `/api/setting/set*` does not apply on its own.
                    if (mod === "fileTree" || mod === "editor") {
                        const mig = migrateModulePayloadForTarget(mod, dataToApply, confData.conf?.[mod]);
                        dataToApply = mig.data;
                        if (mig.migratedDirection) {
                            migrated.push({ module: mod, direction: mig.migratedDirection });
                        }
                    }

                    // Preserve local values for machine-specific keys
                    if (confData.conf && confData.conf[mod] != null) {
                        preserveLocalSkipKeys(dataToApply, confData.conf[mod], mod, this.settings.skipKeys);
                    }

                    // Pre-flight for appearance: the kernel silently reverts
                    // themeLight/themeDark/icon to built-in defaults when the
                    // requested asset isn't installed locally (see
                    // kernel/model/appearance.go → InitAppearance). On mobile
                    // / HarmonyOS the kernel just reloads the page on
                    // `setAppearance`, which can mask the post-hoc revert
                    // detection inside `setConfModule`. Catching it here —
                    // before POSTing — guarantees a clear, actionable error
                    // listing exactly which themes/icons need to be installed
                    // from the marketplace, with friendly bilingual labels
                    // when the source profile carries them.
                    if (mod === "appearance") {
                        const localAppearance = confData.conf?.appearance;
                        if (localAppearance) {
                            const missing = findMissingAppearanceAssets(dataToApply, localAppearance);
                            if (missing.length > 0) {
                                throw new Error(formatMissingAppearanceAssetsMessage(missing));
                            }
                        }
                        if (foldAccountIntoAppearance) {
                            const accountToMigrate = JSON.parse(JSON.stringify(profile.conf.account));
                            const localVirtualAccount = extractAccountFromEntryVisibility(
                                confData.conf?.appearance?.entryVisibility,
                            );
                            preserveLocalSkipKeys(accountToMigrate, localVirtualAccount, "account", this.settings.skipKeys);
                            dataToApply.entryVisibility = applyAccountToEntryVisibility(
                                accountToMigrate,
                                dataToApply.entryVisibility ?? confData.conf?.appearance?.entryVisibility,
                            );
                        }
                    }

                    await setConfModule(mod, dataToApply);
                    applied.push(mod);

                    // Reverse migration (SiYuan ≥3.9 profile → ≤3.8 device):
                    // 3.9 profiles omit `conf.account` and store VIP/title
                    // visibility inside `appearance.entryVisibility`.
                    if (
                        mod === "appearance" &&
                        kernelHasAccount &&
                        profile.conf.account === undefined &&
                        is39EntryVisibility(dataToApply?.entryVisibility)
                    ) {
                        const migratedAccount = extractAccountFromEntryVisibility(dataToApply.entryVisibility);
                        if (confData.conf?.account != null) {
                            preserveLocalSkipKeys(migratedAccount, confData.conf.account, "account", this.settings.skipKeys);
                        }
                        await setConfModule("account", migratedAccount);
                        if (!applied.includes("account")) {
                            applied.push("account");
                        }
                        migrated.push({ module: "account", direction: "toOlder" });
                    }
                } catch (e: any) {
                    console.error(`[settings-sync] Failed to apply module "${mod}":`, e);
                    errors.push(`${mod}: ${e.message}`);
                }
            }
        }

        if (errors.length > 0) {
            throw new Error(errors.join("; "));
        }

        return { applied, migrated, skipped };
    }

    /** Update an existing profile with the current device's configuration */
    async updateProfile(profileId: string): Promise<void> {
        const profile = await this.getProfile(profileId);
        if (!profile) {
            throw new Error("Profile not found");
        }

        // Always capture ALL config modules so newly added modules (e.g. account)
        // are included when updating old profiles.
        const conf = await this.captureCurrentConf(CONFIG_MODULES);
        const now = new Date().toISOString();
        const deviceInfo = this.getDeviceInfo();

        profile.conf = conf;
        profile.meta.updatedAt = now;
        profile.meta.sourceDevice = getDeviceName();
        profile.meta.siyuanVersion = deviceInfo.siyuanVersion;

        await putFile(`${PROFILES_DIR}/${profileId}.json`, profile);
        performSync();

        // Update in-memory cache
        const idx = this.profilesCache.findIndex((p) => p.id === profileId);
        if (idx >= 0) {
            this.profilesCache[idx] = { ...profile.meta };
        }

        // Notify external listeners (e.g. WorkspaceSync auto-push)
        this.onProfilePersisted?.(profileId);
    }

    /** Rename a profile */
    async renameProfile(profileId: string, newName: string): Promise<void> {
        const profile = await this.getProfile(profileId);
        if (!profile) {
            throw new Error("Profile not found");
        }

        profile.meta.name = newName;
        await putFile(`${PROFILES_DIR}/${profileId}.json`, profile);
        performSync();

        // Update in-memory cache
        const idx = this.profilesCache.findIndex((p) => p.id === profileId);
        if (idx >= 0) {
            this.profilesCache[idx].name = newName;
        }
    }

    /** Update a profile's description */
    async updateDescription(profileId: string, newDescription: string): Promise<void> {
        const profile = await this.getProfile(profileId);
        if (!profile) {
            throw new Error("Profile not found");
        }

        profile.meta.description = newDescription;
        await putFile(`${PROFILES_DIR}/${profileId}.json`, profile);
        performSync();

        // Update in-memory cache
        const idx = this.profilesCache.findIndex((p) => p.id === profileId);
        if (idx >= 0) {
            this.profilesCache[idx].description = newDescription;
        }
    }

    /** Delete a profile */
    async deleteProfile(profileId: string): Promise<void> {
        await removeFile(`${PROFILES_DIR}/${profileId}.json`);
        performSync();

        // Update in-memory cache
        this.profilesCache = this.profilesCache.filter((p) => p.id !== profileId);
    }

    /**
     * Create an automatic backup of the current configuration.
     * Used before applying another profile's settings.
     */
    async createAutoBackup(backupNamePrefix: string): Promise<ProfileMeta> {
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        return this.saveProfile({
            name: `${backupNamePrefix} - ${timestamp}`,
            platform: detectPlatform(),
            modules: CONFIG_MODULES,
            description: "Auto backup before applying another profile",
        });
    }

    /**
     * Apply a single setting value from a profile to the current configuration.
     *
     * Fetches the latest full module config, sets the specific path to the
     * given value, and sends the complete module config back to SiYuan.
     *
     * @param mod          The config module (e.g. "editor")
     * @param settingPath  Dot-separated key path within the module (e.g. "fontSize")
     * @param value        The value to set
     */
    async applySingleSetting(mod: ConfigModule, settingPath: string, value: any): Promise<void> {
        if (mod === "layout") {
            const currentModData = (await captureLayouts()) ?? { layouts: [] };
            const updated = JSON.parse(JSON.stringify(currentModData));
            setByPath(updated, settingPath.split("."), value);
            await setConfModule(mod, updated);
            return;
        }

        const confData = await getConf();
        if (mod === "account" && !isModuleSupportedOnConf("account", confData?.conf)) {
            const currentEV = confData?.conf?.appearance?.entryVisibility;
            const currentAccount = extractAccountFromEntryVisibility(currentEV);
            setByPath(currentAccount, settingPath.split("."), value);
            const nextEV = applyAccountToEntryVisibility(currentAccount, currentEV);
            await setEntryVisibility(nextEV);
            return;
        }

        const currentModData = confData?.conf?.[mod];
        if (currentModData == null) {
            throw new Error(`Module "${mod}" not found in current config`);
        }

        const updated = JSON.parse(JSON.stringify(currentModData));
        setByPath(updated, settingPath.split("."), value);
        if (mod === "ai" && isModernAI(updated)) {
            preserveLocalModernAIBindings(updated, currentModData);
        }
        await setConfModule(mod, updated);
    }

    /** Force re-scan profiles from disk */
    async refresh(): Promise<void> {
        await this.scanProfiles();
    }
}
