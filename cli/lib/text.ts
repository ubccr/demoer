export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The time since a performance.now() reading, such as "1.2s". */
export const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)}s`;

export const mib = (bytes: number) => Math.round(bytes / 2 ** 20);
