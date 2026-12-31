/** A pack holds a disk image as gzipped pieces: MAGIC, the piece size as a uint32, the image's size as a float64, each piece's length in the pack as a uint32, then the pieces. Numbers are little-endian, and a piece of only zeros has length 0. */
export const MAGIC = 0x314b5044;
export const HEADER = 16;
// unkernel's default chunkSize: the machine asks for whole chunks, so no piece is unpacked for only a part of it.
export const PIECE = 256 * 1024;

export const pieceCount = (size: number) => Math.ceil(size / PIECE);

// Browsers keep a pack for good and a build reuses one by its name, so a change to the format, PIECE included, needs a new number here.
const FORMAT = 1;

/** Named after the image's modification time in whole seconds, which is all that a Last-Modified header tells the service worker. */
export const packName = (mtimeMs: number) => `disk.${Math.floor(mtimeMs / 1000)}.v${FORMAT}.pack`;
