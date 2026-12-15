import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { clsx, type ClassValue } from 'clsx'
import { toast } from 'sonner'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Copy `text` to the clipboard and toast "<what> copied" */
export const copyText = (text: string, what: string) =>
  writeText(text).then(
    () => toast.success(`${what} copied`),
    (e) => toast.error(errorText(e)),
  )
