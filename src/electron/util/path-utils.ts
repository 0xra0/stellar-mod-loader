const path = require("path") as typeof import("path");
const fs = require("fs-extra") as typeof import("fs-extra");
const os = require("os") as typeof import("os");

export type SymlinkType = "file" | "dir" | "junction";

export namespace PathUtils {

    const LINK_SUPPORT_TEST_FILE = ".sml_link_test";

    export function expandPath(_path: string): string {
    
        // Normalize separators for the current platform
        _path = _path.replace(/[\\/]/g, path.sep);

        // Expand home dir
        if (_path[0] === "~") {
            _path = _path.replace(/~/, os.homedir());
        }

        // Expand Windows env vars
        return resolveWindowsEnvironmentVariables(_path);
    }

    export function firstValidPath(
        paths: string[],
        pathCheckTransformer: ((path: string) => string) | undefined
    ): string | undefined {
        return paths
                .map(_path => expandPath(_path))
                .find(_path => fs.existsSync(pathCheckTransformer ? pathCheckTransformer(_path) : _path));
    }

    // Credit: https://stackoverflow.com/a/57253723
    /**
    * Replaces all environment variables with their actual value.
    * Keeps intact non-environment variables using '%'.
    * @param  filePath The input file path with percents
    * @return          The resolved file path
    */
    export function resolveWindowsEnvironmentVariables(filePath: string): string {
        if (!filePath || typeof (filePath) !== "string") {
            return "";
        }

        /**
         * @param withPercents    "%USERNAME%"
         * @param withoutPercents "USERNAME"
         */
        filePath = filePath.replace(/%([^%]+)%/g, (withPercents: string, withoutPercents: string): string => {
            return process.env[withoutPercents] || withPercents;
        });

        return filePath;
    }

    export function serializeEnvironmentVariables(envVars: [string, string][], platform = process.platform): string {
        switch (platform) {
            case "linux": {
                return envVars.reduce((serialized, [envVarKey, envVarVal]) => {
                    return `${serialized}${envVarKey}=${envVarVal} `;
                }, "");
            }
            case "win32": {
                return envVars.reduce((serialized, [envVarKey, envVarVal]) => {
                    return `${serialized} set ${envVarKey}=${envVarVal};`;
                }, "");
            }
            default: throw new Error("serializeEnvironmentVariables: Unknown platform");
        }
    }

    export function asFileName(text: string): string {
        return text.replace(/[*?"<>|:./\\]/g, "_");
    }

    export function currentDateTimeAsFileName(): string {
        return asFileName(new Date().toISOString());
    }

    export function checkLinkSupported(
        targetPath: string,
        destPaths: string[],
        symlink: boolean,
        symlinkType?: SymlinkType
    ): boolean {
        if (!targetPath || !destPaths || destPaths.length === 0) {
            return false;
        }
        
        let srcTestFile = "";
        let srcCreatedDir = "";

        try {
            if (!fs.existsSync(targetPath)) {
                srcCreatedDir = mkdirpSync(targetPath);
            }

            if (fs.lstatSync(targetPath).isFile()) {
                targetPath = path.dirname(targetPath);
            }

            srcTestFile = path.resolve(path.join(targetPath, LINK_SUPPORT_TEST_FILE));
        
            if (!fs.existsSync(srcTestFile)) {
                fs.writeFileSync(srcTestFile, "");
            }

            return destPaths.every((destPath) => {
                let destTestFile = "";
                let destCreatedDir = "";

                try {
                    if (!destPath) {
                        return false;
                    }

                    if (!fs.existsSync(destPath)) {
                        destCreatedDir = mkdirpSync(destPath);
                    }

                    if (fs.lstatSync(destPath).isFile()) {
                        destPath = path.dirname(destPath);
                    }

                    destTestFile = path.resolve(path.join(destPath, LINK_SUPPORT_TEST_FILE));

                    // Allow link tests to the same dir if symlink type is file
                    if (srcTestFile === destTestFile && (!symlinkType || symlinkType === "file")) {
                        destTestFile = `${destTestFile}.1`;
                    }
    
                    // Create a test link
                    if (symlink) {
                        fs.symlinkSync(srcTestFile, destTestFile, symlinkType ?? null);
                    } else {
                        fs.linkSync(srcTestFile, destTestFile);
                    }
    
                    return true;
                } catch (err) {
                    return false;
                } finally {
                    if (destTestFile) {
                        try {
                            fs.removeSync(destTestFile);
                        } catch (err) {}
                    }

                    if (destCreatedDir) {
                        try {
                            fs.removeSync(destCreatedDir);
                        } catch (err) {}
                    }
                }

                return false;
            });
        } catch(err) {
            return false;
        } finally {
            if (srcTestFile) {
                try {
                    fs.removeSync(srcTestFile);
                } catch (err) {}
            }

            if (srcCreatedDir) {
                try {
                    fs.removeSync(srcCreatedDir);
                } catch (err) {}
            }
        }

        return false;
    }

    /** @return The outermost directory that was created. */ 
    export function mkdirpSync(pathToCreate: string): string {
        const pathParts = pathToCreate.split(path.sep);

        for (let i = 0, curPath = ""; i < pathParts.length; ++i) {
            let pathPart = pathParts[i];
            if (pathPart.length === 0) {
                pathPart = path.sep;
            }

            curPath = curPath.length === 0 ? pathPart : path.join(curPath, pathPart);

            if (!fs.existsSync(curPath)) {
                fs.mkdirpSync(pathToCreate);
                return curPath;
            }
        }

        return "";
    }

    export function existsIgnoreCase(_path: string): string | undefined {
        if (fs.existsSync(_path)) {
            return _path;
        }
        
        let dirName: string | undefined = path.dirname(_path);

        // Resolve existing casing of dirName
        if (dirName && dirName !== _path) {
            dirName = existsIgnoreCase(dirName);
        }

        // Ensure dirName exists
        if (!dirName || !fs.existsSync(dirName)) {
            return undefined;
        }

        // Get all files in dirName
        const dirFiles = fs.readdirSync(dirName);
        const pathLower = _path.toLowerCase();

        // Find any files that match _path regardless of casing
        const existingFile = dirFiles.find((dirFile) => path.join(dirName, dirFile).toLowerCase() === pathLower);

        return existingFile ? path.join(dirName, existingFile) : undefined;
    }

    /**
     * Some mod archives wrap the game's mod directory (e.g. `Data`) inside one or
     * more parent folders (such as `<ArchiveName>/Data/...`). Given the recursive
     * list of files/folders in the extracted mod, this locates the shallowest path
     * whose trailing segment(s) match `modDirRelName` and returns the relative path
     * to it, so the wrapper folder(s) can be stripped during deployment. Matching is
     * case-insensitive so `data` is found on case-sensitive filesystems.
     *
     * @return The relative path to the nested mod dir, or `undefined` if none found.
     */
    export function findNestedModSubdirRoot(
        modImportPath: string,
        modFilePaths: string[],
        modDirRelName: string
    ): string | undefined {
        const targetSegments = modDirRelName
            .split(/[\\/]/)
            .filter(segment => segment.length > 0)
            .map(segment => segment.toLowerCase());

        if (targetSegments.length === 0) {
            return undefined;
        }

        let bestMatch: string | undefined;
        let bestDepth = Infinity;

        for (const rawPath of modFilePaths) {
            const segments = rawPath.split(/[\\/]/).filter(segment => segment.length > 0);

            // Look for `targetSegments` occurring as a sub-sequence within the path
            for (let i = 0; i + targetSegments.length <= segments.length; ++i) {
                const matches = targetSegments.every(
                    (target, j) => segments[i + j].toLowerCase() === target
                );

                if (!matches) {
                    continue;
                }

                // Candidate root is the path up to and including the mod dir
                const candidateSegments = segments.slice(0, i + targetSegments.length);
                const depth = candidateSegments.length;

                // Only consider nested matches (top-level is handled by the caller)
                // and prefer the shallowest one found
                if (depth > targetSegments.length && depth < bestDepth) {
                    const candidate = candidateSegments.join(path.sep);
                    const candidatePath = path.join(modImportPath, candidate);

                    if (fs.existsSync(candidatePath) && fs.lstatSync(candidatePath).isDirectory()) {
                        bestMatch = candidate;
                        bestDepth = depth;
                    }
                }

                break;
            }
        }

        return bestMatch;
    }

    export function normalizeModDirPath(dirPath: string): string {
        return dirPath
            .split(path.sep)
            .map((pathPart) => {
                const normalizedPart = pathPart.toLowerCase();
                return normalizedPart.length > 0
                    ? normalizedPart.charAt(0).toUpperCase() + normalizedPart.slice(1)
                    : normalizedPart;
            })
            .join(path.sep);
    }

    export function normalizeDeployedModFilePath(filePath: string, gamePluginFormats: string[]): string {
        if (!filePath.includes(path.sep)) {
            return filePath;
        }

        const normalizedDirPath = normalizeModDirPath(path.dirname(filePath));

        if (gamePluginFormats.some((pluginFormat) => filePath.endsWith(pluginFormat))) {
            return path.join(normalizedDirPath, path.basename(filePath));
        }

        return path.join(normalizedDirPath, path.basename(filePath).toLowerCase());
    }
}