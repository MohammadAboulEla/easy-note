// Small inline SVG icons (stroke = currentColor so they inherit row color & theme).

export function FolderIcon() {
  return (
    <svg className="folder-ic" viewBox="0 0 16 16" width="15" height="15"
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 5.5C2 4.67 2.67 4 3.5 4H6l1.5 1.6h5C13.33 5.6 14 6.27 14 7.1v4.4c0 .83-.67 1.5-1.5 1.5h-9C2.67 13 2 12.33 2 11.5V5.5Z" />
    </svg>
  );
}

export function DownloadIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v7.5" />
      <path d="M5 7.5 8 10.5l3-3" />
      <path d="M2.5 12.5h11" />
    </svg>
  );
}

export function CheckCircleIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M5.5 8.2 7.2 10l3.5-3.8" />
    </svg>
  );
}

export function RefreshIcon({ size = 13 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5" />
      <path d="M13.2 3.2v2.4h-2.4" />
    </svg>
  );
}

export function ExternalLinkIcon({ size = 12 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 3.5H3.5v9h9v-3" />
      <path d="M9 2.5h4.5V7" />
      <path d="M7.5 8.5 13.5 2.5" />
    </svg>
  );
}
