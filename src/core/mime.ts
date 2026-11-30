// Builds an email as raw MIME text, for Gmail's send endpoint (convex/lib/google.ts). Every part
// is base64, so any text and any file go through unchanged.

import { emailDocument } from './emailHtml.js'

export interface MimeAttachment {
  filename: string
  contentType: string
  data: Uint8Array
}

/**
 * A bulk email's unsubscribe links, for the List-Unsubscribe header (RFC 2369) and Gmail's and
 * Yahoo's one-click unsubscribe (RFC 8058): `url` must take a POST of "List-Unsubscribe=One-Click"
 * and unsubscribe the recipient without asking anything more.
 */
export interface ListUnsubscribe {
  /** An https address, unique to the recipient. */
  url: string
  /** An address that unsubscribes whoever writes to it, as well. */
  mailto?: string
}

export interface MimeMail {
  from: { email: string; name?: string }
  to: string[]
  cc?: string[]
  replyTo?: string
  subject: string
  html: string
  text?: string
  attachments?: MimeAttachment[]
  listUnsubscribe?: ListUnsubscribe
}

const encoder = new TextEncoder()

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** Base64 in lines of 76 characters, as MIME wants. */
const wrapped = (bytes: Uint8Array) => bytesToBase64(bytes).replace(/.{76}(?=.)/g, '$&\r\n')

/** A header value: as is when plain ASCII, else an RFC 2047 encoded word. */
export function headerText(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ')
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${bytesToBase64(encoder.encode(clean))}?=`
}

/** "Name" <email>, or just the email. */
export function formatAddress(email: string, name?: string): string {
  const clean = email.replace(/[\r\n<>"]/g, '').trim()
  if (!name?.trim()) return clean
  const n = name.replace(/[\r\n]+/g, ' ').trim()
  return /^[\x20-\x7e]*$/.test(n) ? `"${n.replace(/["\\]/g, '\\$&')}" <${clean}>` : `${headerText(n)} <${clean}>`
}

/**
 * Why these unsubscribe links can't go in a header, or null when they can. Header text is checked
 * here, not cleaned, so a link can't add a header of its own (no line breaks, no angle brackets).
 */
export function listUnsubscribeProblem(lu: ListUnsubscribe): string | null {
  const plain = (s: string) => /^[\x21-\x7e]+$/.test(s) && !/[<>,]/.test(s)
  if (!lu.url.startsWith('https://') || !URL.canParse(lu.url) || !plain(lu.url)) return `The unsubscribe link must be an https address with no spaces, commas or angle brackets (it was “${lu.url}”).`
  if (lu.url.length > 2000) return 'The unsubscribe link is too long.'
  if (lu.mailto !== undefined && !(plain(lu.mailto) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lu.mailto))) return `The unsubscribe address must be an email address (it was “${lu.mailto}”).`
  return null
}

/** The List-Unsubscribe headers, or none when the links aren't safe to put in a header. */
function unsubscribeHeaders(lu: ListUnsubscribe | undefined): string[] {
  if (!lu || listUnsubscribeProblem(lu)) return []
  const links = [`<${lu.url}>`, ...(lu.mailto ? [`<mailto:${lu.mailto}>`] : [])]
  return [`List-Unsubscribe: ${links.join(', ')}`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click']
}

const cleanList = (addresses: readonly string[]) => addresses.map((a) => a.replace(/[\r\n,<>"]/g, '').trim()).filter(Boolean)

/** The whole message, with CRLF line ends. `boundary` is fixed only by tests. */
export function buildMime(mail: MimeMail, boundary = crypto.randomUUID().replace(/-/g, '')): string {
  const alt = `alt_${boundary}`
  const mixed = `mixed_${boundary}`
  const headers = [
    `From: ${formatAddress(mail.from.email, mail.from.name)}`,
    `To: ${cleanList(mail.to).join(', ')}`,
    ...(mail.cc?.length ? [`Cc: ${cleanList(mail.cc).join(', ')}`] : []),
    ...(mail.replyTo ? [`Reply-To: ${cleanList([mail.replyTo]).join('')}`] : []),
    `Subject: ${headerText(mail.subject)}`,
    ...unsubscribeHeaders(mail.listUnsubscribe),
    'MIME-Version: 1.0',
  ]
  const part = (contentType: string, data: Uint8Array, extra: string[] = []) => [`Content-Type: ${contentType}`, 'Content-Transfer-Encoding: base64', ...extra, '', wrapped(data)].join('\r\n')
  const body = [
    `--${alt}`,
    part('text/plain; charset=UTF-8', encoder.encode(mail.text ?? '')),
    `--${alt}`,
    part('text/html; charset=UTF-8', encoder.encode(emailDocument(mail.html))),
    `--${alt}--`,
  ].join('\r\n')
  if (!mail.attachments?.length) return [...headers, `Content-Type: multipart/alternative; boundary="${alt}"`, '', body, ''].join('\r\n')
  const files = mail.attachments.map((a) => {
    const name = headerText(a.filename.replace(/["\\]/g, ''))
    return [`--${mixed}`, part(`${a.contentType}; name="${name}"`, a.data, [`Content-Disposition: attachment; filename="${name}"`])].join('\r\n')
  })
  return [...headers, `Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '', body, ...files, `--${mixed}--`, ''].join(
    '\r\n',
  )
}
