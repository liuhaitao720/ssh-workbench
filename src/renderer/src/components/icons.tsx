import type { ReactElement, SVGProps } from 'react'

/**
 * v2.3.0 内联 SVG 图标集（零依赖；确认单 6.1 / 6.2：结构性图标不用 emoji、不引图标库）。
 * 统一 16×16 视口、描边取 currentColor（随主题与禁用态变色）、不携带语义（aria-hidden）——
 * 可访问名称由调用方的文案 / aria-label 提供。
 */

export type IconName =
  | 'alert'
  | 'terminal'
  | 'git-branch'
  | 'folder'
  | 'server'
  | 'settings'
  | 'keyboard'
  | 'search'
  | 'x'
  | 'stop'
  | 'resume'
  | 'pencil'
  | 'copy'
  | 'trash'
  | 'cpu'
  | 'warn'
  | 'chevron-down'
  | 'plus'
  | 'check'
  | 'refresh'
  | 'inbox'
  | 'shield'
  | 'lock'
  | 'eye'
  | 'eye-off'
  | 'minus'
  | 'sliders'
  | 'bell'
  | 'globe'
  | 'info'
  | 'package'
  | 'upload'
  | 'download'
  | 'home'
  | 'arrow-up'
  | 'arrow-left'

const PATHS: Record<IconName, string> = {
  alert: 'M8 2.2 14.4 13.2H1.6L8 2.2Z M8 6.4v3.6 M8 11.9v.1',
  terminal: 'M1.8 3.5h12.4v9H1.8z M4.2 6.4l2.6 2.1-2.6 2.1 M8.6 10.6h3.2',
  'git-branch':
    'M5 3.2v9.6 M5 5.2h4.6a2 2 0 0 1 2 2v1.6 M5 3.2a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z M5 14.8a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z M11.6 11.6a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z',
  folder:
    'M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z',
  server: 'M2 3h12v4.2H2z M2 8.8h12V13H2z M4 5.1v.1 M4 10.9v.1',
  settings:
    'M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z M8 1.6v1.8 M8 12.6v1.8 M1.6 8h1.8 M12.6 8h1.8 M3.5 3.5l1.3 1.3 M11.2 11.2l1.3 1.3 M3.5 12.5l1.3-1.3 M11.2 4.8l1.3-1.3',
  keyboard:
    'M1.5 4.5h13v7h-13z M3.5 6.5v.1 M5.8 6.5v.1 M8 6.5v.1 M10.2 6.5v.1 M12.5 6.5v.1 M3.5 8.6v.1 M12.5 8.6v.1 M5 9.4h6',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z M10.4 10.4l4 4',
  x: 'M3.5 3.5l9 9 M12.5 3.5l-9 9',
  stop: 'M4 4h8v8H4z',
  resume: 'M5 3.2v9.6l7-4.8z',
  pencil: 'M2.5 13.5l.8-3.2 7.6-7.6a1.2 1.2 0 0 1 1.7 0l.7.7a1.2 1.2 0 0 1 0 1.7l-7.6 7.6z M10 3.6l2.4 2.4',
  copy: 'M2.5 2.5h7v7h-7z M5.5 5.5h8v8h-8z',
  trash:
    'M2.5 4h11 M6 4V2.5h4V4 M4 4l.6 9.5h6.8L12 4 M6.6 6.5v5 M9.4 6.5v5',
  cpu: 'M4.5 4.5h7v7h-7z M6.5 6.5h3v3h-3z M6 1.8v2.7 M10 1.8v2.7 M6 11.5v2.7 M10 11.5v2.7 M1.8 6h2.7 M1.8 10h2.7 M11.5 6h2.7 M11.5 10h2.7',
  warn: 'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z M8 5v3.6 M8 11.2v.1',
  'chevron-down': 'M3.5 6l4.5 4.5L12.5 6',
  plus: 'M8 3v10 M3 8h10',
  check: 'M3 8.5l3.2 3.2L13 5',
  refresh: 'M12.8 5.2A5 5 0 1 0 13 8.6 M12.8 2.4v2.8H10',
  inbox:
    'M1.8 8.5 4 3h8l2.2 5.5v4H1.8z M1.8 8.5h3.7l.8 1.6h3.4l.8-1.6h3.7',
  shield:
    'M8 1.8 13 3.6v4.2c0 3.2-2.1 5.4-5 6.4-2.9-1-5-3.2-5-6.4V3.6z M5.6 8l1.7 1.7 3.1-3.2',
  lock: 'M3.5 7.5h9v6h-9z M5.2 7.5V5.2a2.8 2.8 0 0 1 5.6 0v2.3',
  eye: 'M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4Z M8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z',
  'eye-off':
    'M2.2 2.2l11.6 11.6 M6.6 4.2A6.6 6.6 0 0 1 8 4c4 0 6.4 4 6.4 4a11 11 0 0 1-2.1 2.6 M9.6 11.7A6.6 6.6 0 0 1 8 12c-4 0-6.4-4-6.4-4a11 11 0 0 1 2.4-2.8',
  minus: 'M3 8h10',
  sliders: 'M2.5 4.5h11 M2.5 11.5h11 M5.5 2.5v4 M10.5 9.5v4',
  bell: 'M4.2 6.8a3.8 3.8 0 1 1 7.6 0c0 3.2 1.4 4.2 1.4 4.2H2.8s1.4-1 1.4-4.2Z M6.6 12.8a1.5 1.5 0 0 0 2.8 0',
  globe:
    'M8 1.8a6.2 6.2 0 1 0 0 12.4 6.2 6.2 0 0 0 0-12.4Z M2 8h12 M8 1.8c1.9 1.7 2.8 3.9 2.8 6.2S9.9 12.5 8 14.2C6.1 12.5 5.2 10.3 5.2 8S6.1 3.5 8 1.8Z',
  info: 'M8 1.8a6.2 6.2 0 1 0 0 12.4 6.2 6.2 0 0 0 0-12.4Z M8 7.2v4 M8 4.8v.1',
  package: 'M8 1.8 13.4 4.8v6.4L8 14.2 2.6 11.2V4.8Z M2.6 4.8 8 7.8l5.4-3 M8 7.8v6.4',
  upload: 'M8 10.6V2.8 M5 5.6 8 2.6l3 3 M2.8 11v2.2h10.4V11',
  download: 'M8 2.6v7.8 M5 7.6 8 10.6l3-3 M2.8 11v2.2h10.4V11',
  home: 'M2.4 7.5 8 2.8l5.6 4.7 M4 6.5v6.7h8V6.5',
  'arrow-up': 'M8 13V3.2 M4.2 7 8 3.2 11.8 7',
  'arrow-left': 'M12.8 8H3.2 M7 4.2 3.2 8 7 11.8'
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  /** 方形边长（px），缺省 16 */
  size?: number
}

export function Icon({ name, size = 16, ...rest }: IconProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
