import { useId } from 'react'

/** The app icon, drawn the same as src-tauri/icons/icon.svg */
export default function AppLogo({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg viewBox="0 0 1024 1024" className={className} aria-hidden>
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3cc6dc" />
          <stop offset="1" stopColor="#0d7896" />
        </linearGradient>
        <linearGradient id={`${id}shine`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.22" />
          <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="1024" height="1024" rx="232" fill={`url(#${id}bg)`} />
      <rect width="1024" height="1024" rx="232" fill={`url(#${id}shine)`} />
      <g fill="none" stroke="#fff" strokeWidth="88" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="292,352 468,512 292,672" />
        <line x1="560" y1="672" x2="732" y2="672" strokeOpacity="0.8" />
      </g>
    </svg>
  )
}
