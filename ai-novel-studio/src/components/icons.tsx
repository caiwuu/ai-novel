import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

const base = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const IconLogo = (p: IconProps) => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" {...p}>
    <path
      d="M12.7 2.4C14.7 4.6 17.6 8.3 17.3 12.1C17.1 14.4 15.6 16.1 15.1 17.3H8.9C8.4 16.1 6.9 14.4 6.7 12.1C6.4 8.3 9.3 4.6 11.3 2.4V9.9L10.8 10.6L8.7 11.4L10.8 12.2L12 14.4L13.2 12.2L15.3 11.4L13.2 10.6L12.7 9.9V2.4Z"
      fill="currentColor"
    />
    <rect x="8.2" y="18.8" width="7.6" height="2.2" rx="1.1" fill="currentColor" opacity="0.9" />
  </svg>
);

export const IconChevronDown = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
export const IconChevronRight = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);
export const IconCheck = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M20 6 9 17l-5-5" />
  </svg>
);
export const IconCheckCircle = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12 3 3 5-6" />
  </svg>
);
export const IconDot = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="3" fill="currentColor" />
  </svg>
);
export const IconPlus = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const IconMore = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="5" cy="12" r="1.4" fill="currentColor" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    <circle cx="19" cy="12" r="1.4" fill="currentColor" />
  </svg>
);
export const IconExport = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 3v12" />
    <path d="m7 8 5-5 5 5" />
    <path d="M5 21h14" />
  </svg>
);
export const IconSettings = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
  </svg>
);
export const IconHelp = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </svg>
);
export const IconBell = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10 21a2 2 0 0 0 4 0" />
  </svg>
);
export const IconEdit = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);
export const IconCompose = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M5 4h11l3 3v13H5z" />
    <path d="M9 12h6M9 16h4" />
  </svg>
);
export const IconAnalyze = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 3v18h18" />
    <path d="m7 15 3-4 3 3 5-7" />
  </svg>
);
export const IconBrain = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M9 4a3 3 0 0 0-3 3v1a3 3 0 0 0-1 6 3 3 0 0 0 4 3 3 3 0 0 0 3-3V4Z" />
    <path d="M15 4a3 3 0 0 1 3 3v1a3 3 0 0 1 1 6 3 3 0 0 1-4 3 3 3 0 0 1-3-3V4Z" />
  </svg>
);
export const IconTarget = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" />
  </svg>
);
export const IconBookmark = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z" />
  </svg>
);
export const IconGlobe = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </svg>
);
export const IconChart = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 3v18h18" />
    <path d="M7 14v4M11 9v9M15 12v6M19 6v12" />
  </svg>
);
export const IconTrash = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6" />
  </svg>
);
export const IconSort = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 6h13M3 12h9M3 18h6" />
    <path d="m18 9 3-3-3-3M21 6h-7" />
  </svg>
);
export const IconLightning = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M13 2 4 14h7l-1 8 9-12h-7Z" fill="currentColor" stroke="none" />
  </svg>
);
export const IconRefresh = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M21 12a9 9 0 1 1-3-6.7" />
    <path d="M21 4v5h-5" />
  </svg>
);
export const IconExpand = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
  </svg>
);
export const IconArrowRight = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M5 12h14M13 5l7 7-7 7" />
  </svg>
);
export const IconBold = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z" />
  </svg>
);
export const IconItalic = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M19 4h-9M14 20H5M15 4 9 20" />
  </svg>
);
export const IconUnderline = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M6 4v8a6 6 0 0 0 12 0V4M5 21h14" />
  </svg>
);
export const IconStrike = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 12h18" />
    <path d="M16 6a4 4 0 0 0-8 0c0 1 .5 2 2 3M8 18a4 4 0 0 0 8 0c0-1-.5-2-2-3" />
  </svg>
);
export const IconAlignLeft = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 6h18M3 12h12M3 18h15" />
  </svg>
);
export const IconList = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
  </svg>
);
export const IconListOl = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
  </svg>
);
export const IconQuote = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 21V13a4 4 0 0 1 4-4M13 21V13a4 4 0 0 1 4-4" />
  </svg>
);
export const IconCode = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 4l-4 16" />
  </svg>
);
export const IconImage = (p: IconProps) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="2" />
    <path d="m21 16-5-5-9 9" />
  </svg>
);
export const IconTable = (p: IconProps) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 10h18M3 16h18M9 4v16M15 4v16" />
  </svg>
);
export const IconColor = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16Z" />
    <path d="M14 6 18 10" />
  </svg>
);
export const IconPalette = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.5 1.5-1.3 0-.4-.2-.7-.5-1-.4-.4-.5-.8-.5-1.2 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5 9 9 0 0 0-9-9Z" />
    <circle cx="7" cy="11" r="1" fill="currentColor" />
    <circle cx="9" cy="7" r="1" fill="currentColor" />
    <circle cx="14" cy="6" r="1" fill="currentColor" />
    <circle cx="17" cy="9" r="1" fill="currentColor" />
  </svg>
);
export const IconStuck = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9 10h.01M15 10h.01M9 16c1-1.2 2-1.8 3-1.8s2 .6 3 1.8" />
  </svg>
);
export const IconOutline = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M5 5h14M5 10h14M5 15h10M5 20h6" />
  </svg>
);

export const IconHome = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 11 12 4l9 7v9a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" />
  </svg>
);
export const IconBooks = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M4 4h4v16H4zM10 4h4v16h-4zM16 4l3 .5 2 15-3 .5z" />
  </svg>
);
export const IconSparkle = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />
  </svg>
);
export const IconLayers = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m12 3 9 5-9 5-9-5 9-5Z" />
    <path d="m3 13 9 5 9-5M3 18l9 5 9-5" />
  </svg>
);
export const IconUsers = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
    <circle cx="17" cy="9" r="2.5" />
    <path d="M15 14c2.8 0 6 1.7 6 5" />
  </svg>
);
export const IconHistory = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v5h5M12 7v5l3 2" />
  </svg>
);
export const IconChartBar = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 21V3M3 21h18" />
    <rect x="6" y="13" width="3" height="6" />
    <rect x="11" y="9" width="3" height="10" />
    <rect x="16" y="5" width="3" height="14" />
  </svg>
);
export const IconSearch = (p: IconProps) => (
  <svg {...base} {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);
export const IconGrid = (p: IconProps) => (
  <svg {...base} {...p}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);
export const IconRows = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);
export const IconMail = (p: IconProps) => (
  <svg {...base} {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 7 9-7" />
  </svg>
);
export const IconLock = (p: IconProps) => (
  <svg {...base} {...p}>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 1 1 8 0v3" />
  </svg>
);
export const IconEye = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
export const IconEyeOff = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 3l18 18" />
    <path d="M10.6 6.2A11 11 0 0 1 12 6c6.5 0 10 6 10 6a18 18 0 0 1-3.5 4.4M6.4 7.6A18 18 0 0 0 2 12s3.5 6 10 6c1.4 0 2.7-.3 3.8-.7" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </svg>
);
export const IconArrowLeft = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M19 12H5M11 5 5 12l6 7" />
  </svg>
);
export const IconClose = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M6 6l12 12M6 18 18 6" />
  </svg>
);
export const IconFeather = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M20 4c-6 0-11 4-11 10v6h6c6 0 10-5 10-11" />
    <path d="M9 14 4 20M16 12H9" />
  </svg>
);
export const IconWand = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m3 21 11-11" />
    <path d="M14 6l1 2 2 1-2 1-1 2-1-2-2-1 2-1ZM18 14l.7 1.4L20 16l-1.3.6L18 18l-.7-1.4L16 16l1.3-.6Z" />
  </svg>
);
export const IconNotebook = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2Z" />
    <path d="M9 8h6M9 12h6M9 16h4" />
    <path d="M5 8h2M5 12h2M5 16h2" />
  </svg>
);
export const IconMagic = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m4 20 12-12" />
    <path d="M16 4l1.5 2.5L20 8l-2.5 1.5L16 12l-1.5-2.5L12 8l2.5-1.5Z" fill="currentColor" stroke="none" />
  </svg>
);
export const IconGoogle = (p: IconProps) => (
  <svg viewBox="0 0 24 24" width={16} height={16} {...p}>
    <path
      fill="#4285F4"
      d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.4c-.2 1.3-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4Z"
    />
    <path
      fill="#34A853"
      d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.8-1.7-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22Z"
    />
    <path
      fill="#FBBC05"
      d="M6.4 13.9a6 6 0 0 1 0-3.8V7.5H3.1a10 10 0 0 0 0 9Z"
    />
    <path
      fill="#EA4335"
      d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.8-2.8A10 10 0 0 0 3.1 7.5L6.4 10c.8-2.4 3-4.1 5.6-4.1Z"
    />
  </svg>
);
export const IconGithub = (p: IconProps) => (
  <svg viewBox="0 0 24 24" width={16} height={16} fill="currentColor" {...p}>
    <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.46-1.11-1.46-.91-.62.07-.6.07-.6 1 .07 1.53 1.04 1.53 1.04.9 1.53 2.36 1.09 2.94.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.5 9.5 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.84-2.34 4.69-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" />
  </svg>
);
// ---- 封面图标（线性，统一 currentColor 描边） ----
export const IconCoverMountain = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="m3 19 5-9 4 6 3-4 6 7Z" />
    <path d="m6 14 2-3 2 3" />
    <circle cx="17" cy="6" r="1.5" />
  </svg>
);
export const IconCoverVolcano = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="M5 19 9 9h6l4 10Z" />
    <path d="M10 9c0-2 1-4 2-4s2 2 2 4" />
    <path d="M11 4c0 .8.4 1.5 1 2M9 13c.5 1 1.5 1 2 0s1.5 1 2 0" />
  </svg>
);
export const IconCoverPagoda = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="M12 3v3M9 6h6l-1 3H10ZM8 9h8l-1 3H9ZM7 12h10l-1 3H8ZM6 15h12v4H6Z" />
  </svg>
);
export const IconCoverField = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="M3 18h18" />
    <path d="M6 18c0-3 1-6 2-6M10 18c0-3 1-6 2-6M14 18c0-3 1-6 2-6" />
    <circle cx="18" cy="7" r="2" />
  </svg>
);
export const IconCoverWave = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="M3 9c2 0 2 2 4 2s2-2 4-2 2 2 4 2 2-2 4-2" />
    <path d="M3 14c2 0 2 2 4 2s2-2 4-2 2 2 4 2 2-2 4-2" />
    <circle cx="18" cy="5" r="1.2" />
  </svg>
);
export const IconCoverFrame = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <rect x="4" y="4" width="16" height="16" rx="1.5" />
    <path d="M8 16c1-3 2-5 4-5s3 2 4 5" />
    <circle cx="10" cy="9" r="1.2" />
  </svg>
);
export const IconCoverSword = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="m4 20 7-7" />
    <path d="m13 11 7-7-3 0 0 3" />
    <path d="m6 18-2 2 2-2-2-2" />
  </svg>
);
export const IconCoverDraft = (p: IconProps) => (
  <svg {...base} strokeWidth={1.4} {...p}>
    <path d="M5 5h11l3 3v11H5z" />
    <path d="M9 11h6M9 15h4" />
  </svg>
);

export const IconWechat = (p: IconProps) => (
  <svg viewBox="0 0 24 24" width={16} height={16} fill="#07C160" {...p}>
    <path d="M9.5 4C5.4 4 2 6.7 2 10c0 1.9 1.1 3.6 2.9 4.7l-.5 2 2.4-1.2c.7.2 1.5.3 2.3.3l.7-.1c-.2-.5-.3-1-.3-1.6 0-3 2.9-5.3 6.5-5.3l1 .1C16 6.5 13 4 9.5 4Zm-2 4.7c-.5 0-.9-.4-.9-.9s.4-.9.9-.9.9.4.9.9-.4.9-.9.9Zm5 0c-.5 0-.9-.4-.9-.9s.4-.9.9-.9.9.4.9.9-.4.9-.9.9Z" />
    <path d="M22 14c0-2.7-2.7-5-6-5s-6 2.3-6 5 2.7 5 6 5c.7 0 1.3-.1 1.9-.3l1.9.9-.4-1.6c1.6-.9 2.6-2.3 2.6-4Zm-8-1.5c-.4 0-.7-.3-.7-.7s.3-.7.7-.7.7.3.7.7-.3.7-.7.7Zm4 0c-.4 0-.7-.3-.7-.7s.3-.7.7-.7.7.3.7.7-.3.7-.7.7Z" />
  </svg>
);

// lucide:alert-triangle
export const IconAlertTriangle = (props: React.SVGProps<SVGSVGElement>) => (
  <svg {...props} xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="m21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4m0 4h.01"/></svg>
);

// lucide:info
export const IconInfo = (props: React.SVGProps<SVGSVGElement>) => (
  <svg {...props} xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></g></svg>
);

// lucide:package
export const IconPackage = (props: React.SVGProps<SVGSVGElement>) => (
  <svg {...props} xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73zm1 .27V12"/><path d="M3.29 7L12 12l8.71-5M7.5 4.27l9 5.15"/></g></svg>
);

// ---- AI 续写条：同一套线性图标（之前混着实心闪电、引号和一个汉字「心」） ----
export const IconPenLine = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);
export const IconChat = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2Z" />
    <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
  </svg>
);
export const IconZap = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />
  </svg>
);
export const IconThought = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M17.5 15H9a5 5 0 1 1 4.6-7h1.4a3.5 3.5 0 1 1 2.5 7Z" />
    <circle cx="6.5" cy="18.5" r="1.3" />
    <circle cx="3.5" cy="21.5" r="0.8" />
  </svg>
);
export const IconToEnd = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M12 3v13" />
    <path d="m6 10 6 6 6-6" />
    <path d="M5 21h14" />
  </svg>
);
