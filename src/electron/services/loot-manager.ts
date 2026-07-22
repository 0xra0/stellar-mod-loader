import type { AppProfile } from "../../app/models/app-profile";
import type { GameDetails } from "../../app/models/game-details";
import type { GamePluginProfileRef } from "../../app/models/game-plugin-profile-ref";
import type { LootInstallationInfo } from "../../app/models/loot-installation-info";

import * as log from "electron-log/main";

const path = require("path") as typeof import("path");
const fs = require("fs-extra") as typeof import("fs-extra");
const { execFile, spawn } = require("child_process") as typeof import("child_process");

import type { ElectronApp } from "../app";
import type { AppDataManager } from "./app-data-manager";
import { AppConstants } from "../constants";
import { PathUtils } from "../util/path-utils";
import { LootPluginEntry, LootUtils } from "../util/loot-utils";

export class LootManager {

    constructor(
        private readonly app: ElectronApp
    ) { }

    private get appDataManager(): AppDataManager {
        return this.app.appDataManager;
    }

    public resolveLootInstallation(): LootInstallationInfo {
        let configuredLootPath: string | undefined;

        try {
            configuredLootPath = this.appDataManager.loadSettings().lootInstallationPath;
        } catch (_err) {
            // App settings haven't been written yet, so fall back to auto-detection
        }

        const lootPath = LootUtils.resolveLootBinaryPath(configuredLootPath);

        return { found: !!lootPath, path: lootPath };
    }

    /**
     * Runs LOOT against the profile's deployed game directory and returns the profile's plugins
     * reordered to match the load order that LOOT applied.
     *
     * The profile must be deployed, since LOOT sorts the plugins that are present in the game's
     * data directory rather than the profile's staging directory.
     */
    public async sortProfilePlugins(profile: AppProfile): Promise<GamePluginProfileRef[]> {
        const gameDetails = this.appDataManager.getGameDetails(profile.gameId);

        if (!gameDetails?.lootGameId) {
            throw new Error(`LOOT does not support sorting plugins for "${gameDetails?.title ?? profile.gameId}".`);
        }

        if (!profile.deployed) {
            throw new Error("The profile must be deployed before its plugins can be sorted with LOOT.");
        }

        if (!profile.gameInstallation.pluginListPath) {
            throw new Error(`Unable to sort plugins: Plugin list path not defined in profile "${profile.name}".`);
        }

        const lootBinaryPath = this.resolveLootInstallation().path;

        if (!lootBinaryPath) {
            throw new Error("LOOT is not installed or could not be found. Set the LOOT path in app preferences.");
        }

        const lootArgs = [`--game=${gameDetails.lootGameId}`, "--auto-sort"];
        const gameRootDir = PathUtils.expandPath(profile.gameInstallation.rootDir);

        if (fs.existsSync(gameRootDir)) {
            // Make sure LOOT sorts the game installation that this profile is deployed to
            lootArgs.unshift(`--game-path=${gameRootDir}`);
        }

        log.info("Sorting plugins with LOOT: ", lootBinaryPath, ...lootArgs);

        await this.runLoot(lootBinaryPath, lootArgs);

        const appliedLoadOrder = this.readAppliedLoadOrder(profile, gameDetails);

        if (appliedLoadOrder.length === 0) {
            throw new Error("LOOT did not apply a load order. Check LOOT for any unresolved errors.");
        }

        return this.applyLoadOrder(profile.plugins, appliedLoadOrder);
    }

    /** Opens the LOOT UI for the profile's game. */
    public launchLoot(profile: AppProfile): void {
        const gameDetails = this.appDataManager.getGameDetails(profile.gameId);
        const lootBinaryPath = this.resolveLootInstallation().path;

        if (!lootBinaryPath) {
            throw new Error("LOOT is not installed or could not be found. Set the LOOT path in app preferences.");
        }

        const lootArgs: string[] = [];
        const gameRootDir = PathUtils.expandPath(profile.gameInstallation.rootDir);

        if (gameDetails?.lootGameId) {
            lootArgs.push(`--game=${gameDetails.lootGameId}`);

            if (fs.existsSync(gameRootDir)) {
                lootArgs.unshift(`--game-path=${gameRootDir}`);
            }
        }

        log.info("Launching LOOT: ", lootBinaryPath, ...lootArgs);

        // Detach LOOT so that it can outlive the app
        const lootProcess = spawn(lootBinaryPath, lootArgs, {
            cwd: path.dirname(lootBinaryPath),
            detached: true,
            stdio: "ignore"
        });

        lootProcess.on("error", err => log.error("Failed to launch LOOT: ", err));
        lootProcess.unref();
    }

    private runLoot(lootBinaryPath: string, lootArgs: string[]): Promise<void> {
        return new Promise((resolve, reject) => {
            execFile(lootBinaryPath, lootArgs, {
                cwd: path.dirname(lootBinaryPath),
                timeout: AppConstants.LOOT_SORT_TIMEOUT_MS,
                windowsHide: true
            }, (err, stdout, stderr) => {
                if (stdout) {
                    log.debug("LOOT output: ", stdout);
                }

                if (stderr) {
                    log.warn("LOOT error output: ", stderr);
                }

                if (err) {
                    log.error("LOOT failed: ", err);
                    reject(new Error(`LOOT failed to sort plugins: ${stderr?.trim() || err.message}`));
                } else {
                    resolve();
                }
            });
        });
    }

    /**
     * Reads the load order that LOOT applied to the game.
     *
     * Creation Engine games record the full load order in the game's plugin list file, whereas
     * older games either record it in a sibling `loadorder.txt` or encode it in the plugin files'
     * "last modified" timestamps.
     */
    private readAppliedLoadOrder(profile: AppProfile, gameDetails: GameDetails): LootPluginEntry[] {
        const pluginListPath = PathUtils.existsIgnoreCase(
            path.resolve(PathUtils.expandPath(profile.gameInstallation.pluginListPath!))
        );

        if (!pluginListPath) {
            log.warn("Unable to read LOOT-applied load order: plugin list file does not exist");
            return [];
        }

        const { entries, asteriskFormat } = LootUtils.parsePluginListFile(
            fs.readFileSync(pluginListPath, { encoding: "utf-8" })
        );

        if (asteriskFormat) {
            return entries;
        }

        // The plugin list only records which plugins are active, so the load order must be
        // resolved from `loadorder.txt` or the deployed plugin files' timestamps
        const activePlugins = new Set(entries.map(entry => entry.plugin.toLowerCase()));
        const loadOrderPath = PathUtils.existsIgnoreCase(
            path.join(path.dirname(pluginListPath), AppConstants.LOOT_LOAD_ORDER_FILE)
        );

        const orderedPlugins = loadOrderPath
            ? LootUtils.parsePluginListFile(
                fs.readFileSync(loadOrderPath, { encoding: "utf-8" })
            ).entries.map(entry => entry.plugin)
            : LootUtils.readTimestampedPluginOrder(
                this.resolveGamePluginDir(profile, gameDetails),
                gameDetails.pluginFormats
            );

        return orderedPlugins.map(plugin => ({
            plugin,
            enabled: activePlugins.has(plugin.toLowerCase())
        }));
    }

    private resolveGamePluginDir(profile: AppProfile, gameDetails: GameDetails): string {
        const gamePluginDir = PathUtils.expandPath(profile.gameInstallation.modDir);

        return gameDetails.pluginDataRoot
            ? path.join(gamePluginDir, gameDetails.pluginDataRoot)
            : gamePluginDir;
    }

    /**
     * Reorders `profilePlugins` to match `appliedLoadOrder`.
     *
     * Only plugins that LOOT reported on are reordered; any other plugins (such as plugins that
     * aren't currently deployed) are left at their existing position in the list. LOOT doesn't
     * change which plugins are active, so each plugin's enabled state is preserved.
     */
    private applyLoadOrder(
        profilePlugins: GamePluginProfileRef[],
        appliedLoadOrder: LootPluginEntry[]
    ): GamePluginProfileRef[] {
        const sortedPlugins = appliedLoadOrder.reduce((sortedPlugins, { plugin }) => {
            const pluginRef = profilePlugins.find((profilePlugin) => {
                return profilePlugin.plugin.toLowerCase() === plugin.toLowerCase();
            });

            if (pluginRef && !sortedPlugins.includes(pluginRef)) {
                sortedPlugins.push(pluginRef);
            }

            return sortedPlugins;
        }, [] as GamePluginProfileRef[]);

        // Redistribute the sorted plugins among the indices that they previously occupied, so
        // that any plugins LOOT didn't report on stay where the user put them
        const result = profilePlugins.slice(0);
        let sortedPluginIndex = 0;

        for (let i = 0; i < result.length; ++i) {
            if (sortedPlugins.includes(result[i])) {
                result[i] = sortedPlugins[sortedPluginIndex++];
            }
        }

        return result;
    }
}
