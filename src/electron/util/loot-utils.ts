import * as log from "electron-log/main";
import * as which from "which";

const path = require("path") as typeof import("path");
const fs = require("fs-extra") as typeof import("fs-extra");

import { AppConstants } from "../constants";
import { PathUtils } from "./path-utils";

export interface LootPluginEntry {
    plugin: string;
    enabled: boolean;
}

export namespace LootUtils {

    /**
     * Resolves the LOOT binary to run, preferring `configuredPath` if it was set by the user.
     *
     * @return The path to the LOOT binary, or `undefined` if LOOT could not be found.
     */
    export function resolveLootBinaryPath(configuredPath?: string): string | undefined {
        if (configuredPath) {
            const expandedPath = PathUtils.expandPath(configuredPath);

            if (fs.existsSync(expandedPath)) {
                return expandedPath;
            }

            log.warn("Configured LOOT path does not exist: ", expandedPath);
        }

        // Look for LOOT installed to a default location
        const defaultLootPath = PathUtils.firstValidPath(defaultLootBinaryPaths(), undefined);

        if (defaultLootPath) {
            log.debug("Found LOOT binary: ", defaultLootPath);
            return defaultLootPath;
        }

        // Fall back to looking for LOOT on PATH
        for (const lootBinaryName of AppConstants.LOOT_BINARY_NAMES) {
            try {
                const whichResult = which.sync(lootBinaryName);
                const lootPath = (Array.isArray(whichResult) ? whichResult[0] : whichResult) ?? undefined;

                if (lootPath) {
                    log.debug("Found LOOT binary on PATH: ", lootPath);
                    return lootPath;
                }
            } catch (_err) {}
        }

        return undefined;
    }

    function defaultLootBinaryPaths(): string[] {
        switch (process.platform) {
            case "linux": return AppConstants.LOOT_DEFAULT_INSTALL_PATHS_LINUX;
            case "win32": return AppConstants.LOOT_DEFAULT_INSTALL_PATHS_WINDOWS;
            default: return [];
        }
    }

    /**
     * Parses a game plugin list file (i.e. `plugins.txt`/`loadorder.txt`).
     *
     * Creation Engine games prefix active plugins with `*` and list every known plugin, whereas
     * older (text file-based) games list only active plugins in `plugins.txt` and store the full
     * load order in a sibling `loadorder.txt`.
     */
    export function parsePluginListFile(fileData: string): {
        entries: LootPluginEntry[];
        asteriskFormat: boolean;
    } {
        // Strip any BOM before parsing
        const lines = fileData.replace(/^﻿/, "").split(/\r?\n/);
        const entries: LootPluginEntry[] = [];
        let asteriskFormat = false;

        for (const rawLine of lines) {
            const line = rawLine.trim();

            if (line.length === 0 || line.startsWith("#")) {
                continue;
            }

            const enabled = line.startsWith("*");
            asteriskFormat ||= enabled;

            entries.push({
                plugin: enabled ? line.slice(1).trim() : line,
                enabled
            });
        }

        return { entries, asteriskFormat };
    }

    /** Reads the plugin files in `pluginDir` ordered by their "last modified" timestamp. */
    export function readTimestampedPluginOrder(pluginDir: string, pluginFormats: string[]): string[] {
        if (!fs.existsSync(pluginDir)) {
            return [];
        }

        return fs.readdirSync(pluginDir, { encoding: "utf-8", recursive: false })
            .filter(pluginFile => pluginFormats.some(pluginFormat => {
                return pluginFile.toLowerCase().endsWith(`.${pluginFormat.toLowerCase()}`);
            }))
            .map((pluginFile) => {
                const pluginPath = path.join(pluginDir, pluginFile);

                try {
                    const pluginStats = fs.lstatSync(pluginPath);
                    return pluginStats.isFile() ? { plugin: pluginFile, mtime: pluginStats.mtimeMs } : undefined;
                } catch (_err) {
                    return undefined;
                }
            })
            .filter((entry): entry is { plugin: string; mtime: number } => !!entry)
            .sort((a, b) => a.mtime - b.mtime)
            .map(entry => entry.plugin);
    }
}
