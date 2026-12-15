import { createContext, Fragment, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g
const IPV6 = /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi
/** The user part of `user@host` */
const USER_AT = /[\w.-]+(?=@)/g
/** The value of an ssh config `User` line, e.g. `  User root` or `User=root` */
const USER_DIRECTIVE = /(?<=^\s*User(?:\s+|\s*=\s*))\S+/gi
/** Frosted-glass look for inputs: the glyphs become a soft blur, the caret stays visible */
const MASKED_INPUT = 'text-transparent caret-foreground [text-shadow:0_0_7px_var(--foreground)]'

interface Privacy {
  hideIps: boolean
  setHideIps: (v: boolean) => void
  hideUsers: boolean
  setHideUsers: (v: boolean) => void
}

const PrivacyContext = createContext<Privacy>({ hideIps: false, setHideIps: () => {}, hideUsers: false, setHideUsers: () => {} })

/** A privacy switch kept in localStorage */
function useStoredSwitch(key: string) {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(key, on ? '1' : '0')
    } catch {
      // storage unavailable; the choice just won't persist
    }
  }, [key, on])

  return [on, setOn] as const
}

export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [hideIps, setHideIps] = useStoredSwitch('hideIps')
  const [hideUsers, setHideUsers] = useStoredSwitch('hideUsers')
  return <PrivacyContext.Provider value={{ hideIps, setHideIps, hideUsers, setHideUsers }}>{children}</PrivacyContext.Provider>
}

export const usePrivacy = () => useContext(PrivacyContext)

/** What to hide in free text: addresses, the user of `user@host` and of ssh config `User` lines */
function hiddenPattern(hideIps: boolean, hideUsers: boolean) {
  const sources = [...(hideIps ? [IPV4.source, IPV6.source] : []), ...(hideUsers ? [USER_AT.source, USER_DIRECTIVE.source] : [])]
  return sources.length ? new RegExp(sources.join('|'), 'gi') : null
}

/**
 * A blurred stand-in for `secret`. The blurred glyphs are a decoy with every letter and digit swapped,
 * so a screenshot cannot be de-blurred back to the real text. The real text stays as an invisible
 * spacer, so hiding and showing never changes the layout.
 */
function Blurred({ secret }: { secret: string }) {
  return (
    // The clipped box gives the blur crisp, highlighter-stroke edges
    <span className="bg-muted-foreground/15 relative inline-block overflow-hidden rounded-[2px] align-bottom select-none" aria-label="hidden">
      <span className="invisible">{secret}</span>
      <span className="text-muted-foreground/50 absolute inset-0 whitespace-nowrap blur-[3px]">
        {secret.replace(/[0-9]/g, '8').replace(/[a-z]/gi, 'x')}
      </span>
    </span>
  )
}

/** Blurs each match of `pattern` in place */
function blurMatches(text: string, pattern: RegExp): ReactNode {
  const hidden = text.match(pattern)
  if (!hidden) return text
  return text.split(pattern).map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < hidden.length && <Blurred secret={hidden[i]} />}
    </Fragment>
  ))
}

/**
 * Privacy masking, following the Hide IPs and Hide users switches: `mask` blurs addresses and the
 * user of `user@host` in display text, `maskText` swaps them for dots (for plain-string spots like
 * tooltips), `maskUser` blurs a bare user name, and `maskInput` / `maskUserInput` are classes that
 * frost an address or user input's text.
 */
export function useIpMask() {
  const { hideIps, hideUsers } = usePrivacy()
  const mask = useCallback(
    (text: string): ReactNode => {
      const pattern = hiddenPattern(hideIps, hideUsers)
      return pattern ? blurMatches(text, pattern) : text
    },
    [hideIps, hideUsers],
  )
  const maskPlain = useCallback(
    (text: string) => {
      let plain = text
      if (hideIps) plain = plain.replace(IPV4, '•••.•••.•••.•••').replace(IPV6, '••••:••••')
      if (hideUsers) plain = plain.replace(USER_AT, '•••').replace(USER_DIRECTIVE, '•••')
      return plain
    },
    [hideIps, hideUsers],
  )
  const maskUser = useCallback((user: string): ReactNode => (hideUsers && user ? <Blurred secret={user} /> : user), [hideUsers])
  return {
    hideIps,
    mask,
    maskText: maskPlain,
    maskUser,
    maskInput: hideIps ? MASKED_INPUT : undefined,
    maskUserInput: hideUsers ? MASKED_INPUT : undefined,
  }
}
