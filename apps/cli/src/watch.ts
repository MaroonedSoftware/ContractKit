/**
 * Wrap a build so that watch events cannot overlap it or end the process.
 *
 * Two builds at once would write the same outputs and cache, and the slower one, which may have read
 * the older sources, would win. A request that arrives during a build starts one more afterwards,
 * however many arrive: an editor saving a file often reports several changes.
 *
 * A build that throws is reported and the next request runs as usual. The callback of `fs.watch` has
 * no one to await it, so a rejection there would end the process.
 *
 * @returns A function that requests a build, resolving once no build is running or waiting.
 */
export function serializeBuilds(build: () => Promise<void>, onError: (error: unknown) => void): () => Promise<void> {
    let running: Promise<void> | undefined;
    let again = false;

    const drain = async () => {
        do {
            again = false;
            try {
                await build();
            } catch (error) {
                onError(error);
            }
        } while (again);
        running = undefined;
    };

    return () => {
        if (running) again = true;
        else running = drain();
        return running;
    };
}
