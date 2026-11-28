import type { CSSProperties } from 'react';

const paths = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  network:
    'M12 8v4M5 16l7-4 7 4M9 5a3 3 0 1 0 6 0 3 3 0 0 0-6 0M2 18a3 3 0 1 0 6 0 3 3 0 0 0-6 0M16 18a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87M5 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0',
  tasks: 'M8 4h12v16H4V8M3 4l2 2 4-4M8 11h8M8 15h5',
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 14h2M14 14h2M8 18h2',
  activity: 'M2 12h4l3-8 6 16 3-8h4',
  search: 'M21 21l-5-5M3 10a7 7 0 1 0 14 0 7 7 0 0 0-14 0',
  'chevron-right': 'M9 5l7 7-7 7',
  'chevron-down': 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M18 6 6 18',
  menu: 'M3 6h18M3 12h18M3 18h18',
  sun: 'M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5M7 12a5 5 0 1 0 10 0 5 5 0 0 0-10 0',
  moon: 'M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z',
  monitor: 'M4 3h16a1 1 0 0 1 1 1v13H3V4a1 1 0 0 1 1-1ZM12 17v4M8 21h8',
  'arrow-right': 'M4 12h16M14 6l6 6-6 6',
  check: 'M4 12l5 5L20 6',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2',
  info: 'M12 11v6M12 7h.01M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0',
  alert: 'M12 8v5M12 17h.01M10.3 3.9 1.8 18.5A1 1 0 0 0 3.5 20h17a1 1 0 0 0 1.7-1.5L13.7 3.9a2 2 0 0 0-3.4 0Z',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 1l1 5M4 12l1 5a8 8 0 0 0 13 1',
  pause: 'M7 4h3v16H7zM14 4h3v16h-3z',
  play: 'M7 3l14 9-14 9z',
  expand: 'M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M13 15h4',
  help: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0',
  settings:
    'M9.5 2h5l.6 3.1 1.7 1 3-1 2.5 4.3-2.4 2v1.2l2.4 2-2.5 4.3-3-1-1.7 1-.6 3.1h-5l-.6-3.1-1.7-1-3 1-2.5-4.3 2.4-2v-1.2l-2.4-2 2.5-4.3 3 1 1.7-1 .6-3.1ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  filter: 'M4 7h16M7 12h10M10 17h4',
  'arrow-up-right': 'M7 17 17 7M7 7h10v10',
  'check-circle': 'M22 11v1a10 10 0 1 1-6-9M8 11l4 4L22 5',
  clock: 'M12 6v6l4 2M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  channels: 'M9 3 7 21M17 3l-2 18M4 8h17M3 16h17',
  lock: 'M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4M12 14v3',
  inbox: 'M4 4h16l2 11v5H2v-5L4 4ZM2 15h6l2 3h4l2-3h6',
} satisfies Record<string, string>;

export type IconName = keyof typeof paths;
export function iconPath(name: IconName): string {
  return paths[name];
}
export function Icon({
  name,
  size = 18,
  className,
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function PoolMark() {
  return (
    <span aria-hidden="true">
      <img className="brand-symbol theme-art-light" src="/brand/logos/mark-light.svg" alt="" />
      <img className="brand-symbol theme-art-dark" src="/brand/logos/mark-dark.svg" alt="" />
    </span>
  );
}
