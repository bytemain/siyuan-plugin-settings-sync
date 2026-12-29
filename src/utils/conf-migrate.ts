import { ConfigModule } from "../core/types";

/**
 * Kernel-enumerated read-only appearance fields that reflect what theme/icon
 * packages happen to be installed on a machine's local disk rather than user
 * preferences (stripped by SiYuan's own `/api/system/exportConf` and rebuilt
 * by `model.InitAppearance()`).
 *
 * They remain in saved profile JSON files so `findMissingAppearanceAssets` can
 * surface friendly localized marketplace names (e.g. "流畅 (Savor)"), but must
 * be excluded from Preview / Update diffs so devices with different installed
 * theme sets do not show permanent phantom diffs or no-op single-row apply
 * buttons.
 */
export const APPEARANCE_READONLY_DIFF_KEYS = [
    "lightThemes",
    "darkThemes",
    "icons",
    "themeVer",
    "iconVer",
] as const;

/**
 * Remove read-only runtime-enumerated fields from a cloned module snapshot
 * before computing user-facing Preview / Update diffs.
 */
export function stripReadOnlyRuntimeFieldsForDiff(mod: ConfigModule, data: any): void {
    if (!data || typeof data !== "object") {
        return;
    }
    if (mod === "appearance") {
        for (const key of APPEARANCE_READONLY_DIFF_KEYS) {
            delete data[key];
        }
    }
}

function isModern39FileTree(obj: any): boolean {
    return (
        !!obj &&
        typeof obj === "object" &&
        ("docIconClickMode" in obj || "parentDocTitleClickMode" in obj || "docTreeBatchSize" in obj)
    );
}

function isLegacy38FileTree(obj: any): boolean {
    return (
        !!obj &&
        typeof obj === "object" &&
        ("docIconClickExpand" in obj || "parentDocClickExpand" in obj) &&
        !("docIconClickMode" in obj) &&
        !("parentDocTitleClickMode" in obj)
    );
}

/**
 * Normalize cross-version field relocations and startup-migration defaults
 * that `/api/setting/set*` endpoints do not run automatically.
 *
 * Upstream reference (`siyuan-note/siyuan` v3.9.1):
 *  - `kernel/conf/filetree.go`: replaced boolean `docIconClickExpand` /
 *    `parentDocClickExpand` (≤3.8) with integer `docIconClickMode` (0/1) and
 *    `parentDocTitleClickMode` (0/1/2), dropping the legacy booleans silently
 *    on unmarshal.
 *  - `kernel/model/conf_migration.go` (`confMigrations[7]` "docTreeBatchSize"):
 *    seeds missing `fileTree.docTreeBatchSize` from `maxListCount` instead of
 *    resetting it to the new constructor default (512).
 *  - `kernel/model/conf_migration.go` (`ApplySavedConfMigrations`): sets
 *    missing `editor.rtlFollowLang = false` on ≤3.8 configs so an explicit
 *    legacy `rtl` choice is not overridden by `NewEditor()`'s `true` default.
 */
export function migrateModulePayloadForTarget(
    mod: ConfigModule,
    profileModData: any,
    localModData: any,
): { data: any; migratedDirection?: "toNewer" | "toOlder" } {
    if (!profileModData || typeof profileModData !== "object") {
        return { data: profileModData };
    }

    const data = JSON.parse(JSON.stringify(profileModData));
    let migratedDirection: "toNewer" | "toOlder" | undefined;

    if (mod === "fileTree") {
        if (isModern39FileTree(localModData)) {
            let convertedClickMode = false;
            if (data.docIconClickMode === undefined && typeof data.docIconClickExpand === "boolean") {
                data.docIconClickMode = data.docIconClickExpand ? 1 : 0;
                delete data.docIconClickExpand;
                convertedClickMode = true;
            }
            if (data.parentDocTitleClickMode === undefined && typeof data.parentDocClickExpand === "boolean") {
                data.parentDocTitleClickMode = data.parentDocClickExpand ? 1 : 0;
                delete data.parentDocClickExpand;
                convertedClickMode = true;
            }
            if (
                data.docTreeBatchSize === undefined &&
                typeof data.maxListCount === "number" &&
                data.maxListCount >= 1 &&
                "docTreeBatchSize" in localModData
            ) {
                data.docTreeBatchSize = data.maxListCount;
            }
            if (convertedClickMode) {
                migratedDirection = "toNewer";
            }
        } else if (isLegacy38FileTree(localModData)) {
            let convertedLegacyClick = false;
            if (data.docIconClickExpand === undefined && typeof data.docIconClickMode === "number") {
                data.docIconClickExpand = data.docIconClickMode === 1;
                delete data.docIconClickMode;
                convertedLegacyClick = true;
            }
            if (data.parentDocClickExpand === undefined && typeof data.parentDocTitleClickMode === "number") {
                data.parentDocClickExpand = data.parentDocTitleClickMode > 0;
                delete data.parentDocTitleClickMode;
                convertedLegacyClick = true;
            }
            if (convertedLegacyClick) {
                migratedDirection = "toOlder";
            }
        }
    } else if (mod === "editor") {
        if (
            localModData &&
            typeof localModData === "object" &&
            "rtlFollowLang" in localModData &&
            data.rtlFollowLang === undefined &&
            typeof data.rtl === "boolean"
        ) {
            data.rtlFollowLang = false;
        }
    }

    return { data, migratedDirection };
}
