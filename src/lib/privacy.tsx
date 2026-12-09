import { createContext, Fragment, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

const STORAGE_KEY = 'hideIps'
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g
const IPV6 = /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi
const IP = new RegExp(`${IPV4.source}|${IPV6.source}`, 'gi')
/** Frosted-glass look for inputs: the glyphs become a soft blur, the caret stays visible */
const MASKED_INPUT = 'text-transparent caret-foreground [text-shadow:0_0_7px_var(--foreground)]'

const PrivacyContext = createContext<{ hideIps: boolean; setHideIps: (v: boolean) => void }>({
  hideIps: false,
  setHideIps: () => {},
})

export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [hideIps, setHideIps] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, hideIps ? '1' : '0')
    } catch {
      // storage unavailable; the choice just won't persist
    }
  }, [hideIps])

  return <PrivacyContext.Provider value={{ hideIps, setHideIps }}>{children}</PrivacyContext.Provider>
}

export const usePrivacy = () => useContext(PrivacyContext)

const maskText = (text: string) => text.replace(IPV4, '•••.•••.•••.•••').replace(IPV6, '••••:••••')

/**
 * Blurs each address in place. The blurred glyphs are a decoy with every digit/hex char swapped,
 * so a screenshot cannot be de-blurred back to the real address.
 */
function blurIps(text: string): ReactNode {
  const parts = text.split(IP)
  const ips = text.match(IP)
  if (!ips) return text
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < ips.length && (
        // The clipped box gives the blur crisp, highlighter-stroke edges
        <span
          className="bg-muted-foreground/15 inline-block overflow-hidden rounded-[2px] align-bottom select-none"
          aria-label="hidden address"
        >
          <span className="text-muted-foreground/50 inline-block blur-[3px]">{ips[i].replace(/[0-9a-f]/gi, '8')}</span>
        </span>
      )}
    </Fragment>
  ))
}

/**
 * While privacy mode is on: `mask` blurs IP addresses in display text, `maskText` swaps them for dots
 * (for plain-string spots like tooltips), and `maskInput` is a class that frosts an input's text.
 */
export function useIpMask() {
  const { hideIps } = usePrivacy()
  const mask = useCallback((text: string): ReactNode => (hideIps ? blurIps(text) : text), [hideIps])
  const maskPlain = useCallback((text: string) => (hideIps ? maskText(text) : text), [hideIps])
  return { hideIps, mask, maskText: maskPlain, maskInput: hideIps ? MASKED_INPUT : undefined }
}
