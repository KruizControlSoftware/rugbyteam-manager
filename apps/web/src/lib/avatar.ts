import { useCallback } from "react";
export const DEFAULT_AVATAR_128 = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="16" fill="#1e293b"/>
    <ellipse cx="64" cy="64" rx="34" ry="20" transform="rotate(-35 64 64)" fill="none" stroke="#38bdf8" stroke-width="5"/>
    <line x1="52" y1="72" x2="76" y2="56" stroke="#38bdf8" stroke-width="4" stroke-linecap="round"/>
  </svg>`,
)}`;

export async function resizeImageTo128Jpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;

  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }

    // Center-crop to a square before scaling to 128x128
    const minSide = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - minSide) / 2;
    const sy = (bitmap.height - minSide) / 2;

    ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, 128, 128);
  } finally {
    bitmap.close();
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Failed to encode 128x128 JPEG"));
        }
      },
      "image/jpeg",
      0.88,
    );
  });
}

// Create URLs only for mounted previews, even if an upload finishes after navigation.
export function useAvatarPreview(image: Blob | null, fallback: string) {
  return useCallback(
    (element: HTMLImageElement | null) => {
      if (!element) {
        return;
      }
      if (!image) {
        element.src = fallback;
        return;
      }
      const current = URL.createObjectURL(image);
      element.src = current;
      return () => URL.revokeObjectURL(current);
    },
    [image, fallback],
  );
}
