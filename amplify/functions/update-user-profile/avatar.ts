import { decode, encode } from "jpeg-js";

export const maxAvatarBytes = 1_048_576;
const side = 128;
const invalid = "Please upload a valid 128 by 128 JPEG avatar.";

// Re-encode only the editor-sized pixels. Do not copy metadata,
// comments or unparsed trailing bytes from an untrusted staging object.
export function normalizeAvatar(bytes: Uint8Array, contentType?: string) {
  if (
    contentType !== "image/jpeg" ||
    bytes.length > maxAvatarBytes ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9
  ) {
    throw new Error(invalid);
  }
  try {
    const { width, height, data } = decode(bytes, {
      useTArray: true,
      tolerantDecoding: false,
      maxResolutionInMP: (side * side) / 1_000_000,
      maxMemoryUsageInMB: 8,
    });
    if (width === side && height === side) {
      return encode({ width, height, data }, 90).data;
    }
  } catch (error) {
    throw new Error(invalid, { cause: error });
  }
  throw new Error(invalid);
}
