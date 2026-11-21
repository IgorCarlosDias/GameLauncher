import { HardDrive } from "lucide-react";

function SteamMark({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2a10 10 0 0 0-9.95 9.04l5.36 2.22a2.84 2.84 0 0 1 1.61-.5l2.4-3.48v-.05a3.78 3.78 0 1 1 3.78 3.78h-.09l-3.42 2.44a2.85 2.85 0 0 1-5.64.56L2.27 14.4A10 10 0 1 0 12 2Zm-3.13 15.2-1.22-.5a2.14 2.14 0 0 0 3.92.12 2.13 2.13 0 0 0-1.15-2.79l1.26.52a1.57 1.57 0 1 1-1.2 2.9l-1.61-.66Zm6.33-6.08a2.52 2.52 0 1 0-2.52-2.52 2.52 2.52 0 0 0 2.52 2.52Zm0-4.4a1.88 1.88 0 1 1-1.88 1.88 1.88 1.88 0 0 1 1.88-1.88Z" />
    </svg>
  );
}

const META = {
  steam: { label: "Steam", Icon: SteamMark },
  local: { label: "Local", Icon: HardDrive },
};

export default function PlatformBadge({ platform, compact = false, iconOnly = false }) {
  const key = platform === "steam" ? "steam" : "local";
  const { label, Icon } = META[key];

  if (iconOnly) {
    return (
      <span
        className={`platform-icon-badge platform-icon-badge--${key}`}
        title={label}
        aria-label={label}
      >
        <Icon size={13} />
      </span>
    );
  }

  return (
    <span className={`platform-badge platform-badge--${key}${compact ? " is-compact" : ""}`}>
      <Icon size={compact ? 11 : 12} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
