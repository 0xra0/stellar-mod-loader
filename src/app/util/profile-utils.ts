import { AppProfile } from "../models/app-profile";
import { GameAction } from "../models/game-action";
import { GamePluginProfileRef } from "../models/game-plugin-profile-ref";

export namespace ProfileUtils {

    export function getDefaultPluginType(pluginRef: GamePluginProfileRef): string | undefined {
        const [[, result]] = pluginRef.plugin.matchAll(/\.([^.]+)$/g) ?? [[undefined, undefined]];
        return result;
    }

    export function getPluginType(pluginRef: GamePluginProfileRef): string | undefined {
        if (pluginRef.promotedType) {
            return pluginRef.promotedType;
        } else {
            return getDefaultPluginType(pluginRef);
        }
    }

    export function getPluginTypeIndex(
        pluginRef: GamePluginProfileRef,
        pluginTypeOrder: string[]
    ): number | undefined {
        const refType = getPluginType(pluginRef);

        return refType ? pluginTypeOrder.indexOf(refType.toLowerCase()) : undefined;
    }

    /** Stably sorts `plugins` so that they respect the game's implicit plugin type order. */
    export function sortPluginsByType(
        plugins: GamePluginProfileRef[],
        pluginTypeOrder?: string[]
    ): GamePluginProfileRef[] {
        if (!pluginTypeOrder) {
            return plugins;
        }

        return plugins.slice(0).sort((aRef, bRef) => {
            const aIndex = getPluginTypeIndex(aRef, pluginTypeOrder),
                  bIndex = getPluginTypeIndex(bRef, pluginTypeOrder);

            if (aIndex !== undefined && bIndex !== undefined) {
                return aIndex - bIndex;
            } else {
                return 0;
            }
        });
    }

    export function isRelevantDefaultGameAction(profile: AppProfile, action: GameAction): boolean {
        // Hide default actions with same name as custom actions
        return !profile.customGameActions?.some(customAction => customAction.name === action.name);
    }

    export function getRelevantDefaultGameActions(profile: AppProfile): GameAction[] {
        return profile.defaultGameActions?.filter((defaultAction) => {
            return isRelevantDefaultGameAction(profile, defaultAction);
        });
    }

    export function findBestDefaultGameAction(profile: AppProfile): GameAction | undefined {
        return getRelevantDefaultGameActions(profile)[0];
    }
}