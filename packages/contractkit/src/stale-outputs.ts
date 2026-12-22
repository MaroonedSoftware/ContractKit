import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** True when `target` is somewhere below `dir`, not `dir` itself. */
function isBelow(dir: string, target: string): boolean {
    const rel = relative(dir, target);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Delete the outputs a previous run tracked and this one no longer produces, then remove each
 * directory that leaves empty, up to `outDir`.
 *
 * The paths come from a manifest on disk, which anything able to write the cache directory can edit.
 * One that resolves outside `rootDir` is reported and left alone, as the CLI does for its own
 * orphans. A path that cannot be deleted is skipped: a stale file should not fail the build.
 *
 * @param paths Absolute, or relative to `outDir`.
 */
export function deleteStaleOutputs(options: { rootDir: string; outDir: string; paths: readonly string[]; warn?: (message: string) => void }): void {
    const rootDir = resolve(options.rootDir);
    const outDir = resolve(options.outDir);
    const emptied = new Set<string>();
    for (const path of options.paths) {
        const target = resolve(outDir, path);
        if (!isBelow(rootDir, target)) {
            options.warn?.(`refusing to delete path outside project root: ${target}`);
            continue;
        }
        if (!existsSync(target)) continue;
        try {
            rmSync(target, { force: true });
            emptied.add(dirname(target));
        } catch {
            // best-effort: a directory in the file's place, or a permission problem
        }
    }
    for (const dir of emptied) {
        for (let current = dir; isBelow(outDir, current) && isBelow(rootDir, current); current = dirname(current)) {
            try {
                if (readdirSync(current).length > 0) break;
                rmdirSync(current);
            } catch {
                break;
            }
        }
    }
}
