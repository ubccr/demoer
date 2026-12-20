import kernelFile from "unkernel/unkernel.wasm" with { type: "file" };

/** The kernel's path: on disk from the source, or inside the binary when demoer is compiled. The types declare a wasm module, but Bun gives a file import's path. */
export const kernelPath = kernelFile as unknown as string;
