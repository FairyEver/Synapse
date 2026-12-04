import { sanitizeInertMailFragment } from "./inert-document"
import { MAIL_MAX_BODY_BYTES } from "../shared/limits"

// Reading defaults yield to sender styles within the frame.
const readingStyle = "@layer synapse-mail-defaults{html{color-scheme:var(--mail-color-scheme,light dark);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}body{color:var(--foreground,CanvasText);background:var(--background,Canvas);display:flow-root;margin:0;font-family:system-ui,sans-serif;font-size:14px;line-height:1.7;overflow-wrap:anywhere}body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}p{margin:0 0 1em}p,li{text-wrap:pretty}strong,b{font-weight:600}h1,h2,h3,h4{font-weight:600;line-height:1.4;text-wrap:balance}blockquote{margin:1em 0;padding-inline-start:1em;border-inline-start:1px solid GrayText}blockquote blockquote{margin-block:.75em;padding-inline-start:.75em}pre{white-space:pre-wrap}img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}td,th{overflow-wrap:anywhere}a[data-mail-link]{color:var(--link,CanvasText);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.18em;text-decoration-color:color-mix(in oklab,currentColor 40%,transparent)}a[data-mail-link]:hover,a[data-mail-link]:focus-visible{color:var(--link-hover,var(--link,CanvasText));text-decoration-color:currentColor}a[data-mail-link]:focus-visible{outline:2px solid currentColor;outline-offset:3px}}"
const styleNonce = "synapse-mail-typography"
// Author CSS can affect the isolated document, but has no network source in the CSP.
const csp = `default-src 'none'; img-src blob:; style-src 'nonce-${styleNonce}'; style-src-attr 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'`

function projectMailStyles(fragment: HTMLDivElement): string {
  const styles: string[] = []
  for (const source of fragment.querySelectorAll("style")) {
    source.remove()
    const type = source.getAttribute("type")?.trim().toLowerCase()
    if (type && type !== "text/css") continue
    const style = fragment.ownerDocument.createElement("style")
    style.nonce = styleNonce
    if (source.media) style.media = source.media
    // CSS text must stay inside the raw-text element when the iframe parses srcdoc.
    style.textContent = (source.textContent ?? "").replace(/<(?=\/style)/giu, "\\3c ")
    styles.push(style.outerHTML)
  }
  return styles.join("")
}

export interface ExternalLink { label: string; url: string }
export interface MailHtmlResources { cid: Readonly<Record<string, string>>; remote: Readonly<Record<string, string>> }
export function sanitizeMailHtml(source: string, resources: MailHtmlResources): { html: string; links: ExternalLink[]; blockedImages: number; remoteImages: string[] } {
  if (new TextEncoder().encode(source).length > MAIL_MAX_BODY_BYTES) throw new Error("邮件正文超过显示上限")
  const fragment = sanitizeInertMailFragment(source, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "br", "div", "span", "strong", "b", "em", "i", "u", "s", "blockquote", "pre", "code", "ul", "ol", "li", "a", "img", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd", "wbr", "article", "header", "footer", "main", "section", "aside", "figure", "figcaption", "style"],
    ALLOWED_ATTR: ["href", "src", "alt", "title", "colspan", "rowspan", "width", "height", "class", "id", "style", "media", "type"], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    // Resolve CID and remove ungranted image sources after sanitizing the tree.
    ADD_URI_SAFE_ATTR: ["src"],
  })
  const mailStyles = projectMailStyles(fragment)
  let blockedImages = 0
  const remoteImages: string[] = [], links: ExternalLink[] = []
  for (const image of fragment.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? ""
    const key = src.startsWith("cid:") ? src.slice(4) : src
    const entries = src.startsWith("cid:") ? resources.cid : resources.remote
    const granted = Object.hasOwn(entries, key) ? entries[key] : undefined
    if (typeof granted === "string" && granted.startsWith("blob:")) image.setAttribute("src", granted)
    else {
      if (/^https?:/iu.test(src)) remoteImages.push(src)
      image.removeAttribute("src"); blockedImages++
    }
    for (const dimension of ["width", "height"]) {
      const value = image.getAttribute(dimension)
      if (value && (!/^\d{1,4}$/u.test(value) || Number(value) > 2000)) image.removeAttribute(dimension)
    }
  }
  for (const anchor of fragment.querySelectorAll("a")) {
    const value = anchor.getAttribute("href")
    anchor.removeAttribute("href")
    if (value && URL.canParse(value)) {
      const url = new URL(value)
      if (["http:", "https:", "mailto:"].includes(url.protocol) && !url.username && !url.password) {
        const index = links.length
        links.push({ label: anchor.textContent?.trim() || url.hostname || value, url: url.toString() })
        // Only local fragments enter the frame; the parent handles approved URLs.
        anchor.setAttribute("href", `#mail-link-${index}`)
        anchor.setAttribute("data-mail-link", String(index))
      }
    }
  }
  return { html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style nonce="${styleNonce}">${readingStyle}</style>${mailStyles}</head><body>${fragment.innerHTML}</body></html>`, links, blockedImages, remoteImages: [...new Set(remoteImages)] }
}
