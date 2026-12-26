import { ImageResponse } from 'next/og';

// Brand mark drawn into an image, not UI text.
const BRAND_MARK = 'RE';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

// iOS ignores SVG icons, so the home-screen icon is rendered as a PNG.
export default function AppleIcon() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#4338ca',
        color: '#ffffff',
        fontSize: 72,
        fontWeight: 700,
      }}
    >
      {BRAND_MARK}
    </div>,
    size,
  );
}
