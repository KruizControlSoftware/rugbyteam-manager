import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { DEFAULT_AVATAR_128, resizeImageTo128Jpeg } from "../avatar";

describe("Avatar 128x128 Helper", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("provides a valid 128x128 SVG data URL placeholder when no avatar is uploaded", () => {
    expect(DEFAULT_AVATAR_128.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    const decoded = decodeURIComponent(DEFAULT_AVATAR_128.replace("data:image/svg+xml;utf8,", ""));
    expect(decoded).toContain('width="128"');
    expect(decoded).toContain('height="128"');
  });

  test("center-crops non-square images and encodes a 128x128 JPEG blob", async () => {
    const drawImageMock = vi.fn();
    const closeBitmapMock = vi.fn();
    const fakeJpegBlob = new Blob(["fake-jpeg-bytes"], { type: "image/jpeg" });

    // Mock 400x200 landscape ImageBitmap -> should center-crop at sx=100, sy=0, 200x200
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({
        width: 400,
        height: 200,
        close: closeBitmapMock,
      }),
    );

    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({
        drawImage: drawImageMock,
      }),
      toBlob: vi.fn((callback: (blob: Blob | null) => void, mimeType?: string) => {
        expect(mimeType).toBe("image/jpeg");
        callback(fakeJpegBlob);
      }),
    };

    vi.stubGlobal("document", {
      createElement: vi.fn().mockReturnValue(mockCanvas),
    });

    const inputFile = new File(["raw-png"], "photo.png", { type: "image/png" });
    const resultBlob = await resizeImageTo128Jpeg(inputFile);

    expect(mockCanvas.width).toBe(128);
    expect(mockCanvas.height).toBe(128);
    expect(drawImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ width: 400, height: 200 }),
      100, // sx = (400 - 200) / 2
      0, // sy = (200 - 200) / 2
      200, // sWidth
      200, // sHeight
      0, // dx
      0, // dy
      128, // dWidth
      128, // dHeight
    );
    expect(closeBitmapMock).toHaveBeenCalledOnce();
    expect(resultBlob.type).toBe("image/jpeg");
  });
});
