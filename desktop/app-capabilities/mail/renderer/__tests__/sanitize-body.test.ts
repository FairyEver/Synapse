// @vitest-environment jsdom
import { expect, it, vi } from "vitest"
import { sanitizeMailHtml } from "../sanitize-body"
it("removes active HTML and all ungranted image sources, retaining only scoped blob resources", () => {
  const result = sanitizeMailHtml(`<script>alert(1)</script><svg onload="alert(1)"></svg><p onclick="alert(1)">正文</p><img src="https://tracker.invalid/x"><img src="cid:ok"><img src="file:///secret"><a href="javascript:alert(1)">bad</a><a href="https://example.com/path">open</a><iframe src="http://private"></iframe>`, { cid: { ok: "blob:https://synapse.invalid/scoped" }, remote: {} })
  expect(result.html).not.toMatch(/<script|<svg|onclick|file:|javascript:|tracker\.invalid|<iframe src/iu)
  expect(result.html).toContain("blob:https://synapse.invalid/scoped")
  expect(result.html).toContain("default-src 'none'")
  expect(result.blockedImages).toBe(2); expect(result.links).toEqual([{ label: "open", url: "https://example.com/path" }])
})
it("treats prototype names as ungranted external image identifiers", () => {
  const result = sanitizeMailHtml('<img src="cid:__proto__"><img src="constructor">', { cid: {}, remote: {} })
  expect(result.blockedImages).toBe(2)
})
it("does not pass armed remote images or frames to a document parser", () => {
  const inputs: string[] = [], original = DOMParser.prototype.parseFromString
  const spy = vi.spyOn(DOMParser.prototype, "parseFromString").mockImplementation(function (this: DOMParser, ...args: Parameters<DOMParser["parseFromString"]>) { inputs.push(String(args[0])); return original.apply(this, args) })
  try {
    const safe = sanitizeMailHtml('<p>body</p><img src="https://tracker.invalid/pixel"><iframe src="https://tracker.invalid/frame"></iframe>', { cid: {}, remote: {} })
    expect(inputs.some(input => input.includes("tracker.invalid"))).toBe(false)
    expect(safe.html).not.toContain('src="https://tracker.invalid')
  } finally { spy.mockRestore() }
})

it("keeps stylesheet selectors, responsive rules and inline styles for HTML mail", () => {
  const result = sanitizeMailHtml(`<!doctype html><html><head>
    <style>.review-mail{max-width:38rem;border:1px solid gray}.mail-success h1{color:green}.action{display:inline-block;padding:.625rem}</style>
    <style media="(width < 32rem)">.review-mail{border:0}</style>
    </head><body><article class="review-mail"><header class="mail-success"><h1>审核通过</h1></header>
    <a class="action" id="review-link" style="font-weight:600" href="https://example.com/review">查看审核详情</a></article></body></html>`, { cid: {}, remote: {} })
  const doc = new DOMParser().parseFromString(result.html, "text/html")
  const [defaults, sender, responsive] = doc.head.querySelectorAll("style")
  expect(defaults.textContent).toContain("@layer")
  expect(sender.textContent).toContain(".mail-success h1{color:green}")
  expect(sender.textContent).toContain(".action{display:inline-block;padding:.625rem}")
  expect(responsive.media).toBe("(width < 32rem)")
  expect(doc.querySelector("article.review-mail header.mail-success h1")?.textContent).toBe("审核通过")
  expect(doc.querySelector('a.action#review-link[data-mail-link="0"]')?.getAttribute("style")).toBe("font-weight:600")
})

it("limits sender CSS to the frame with a resource-blocking CSP before every stylesheet", () => {
  const result = sanitizeMailHtml(`<link rel="stylesheet" href="https://tracker.invalid/stylesheet">
    <meta http-equiv="refresh" content="0;url=https://tracker.invalid/redirect">
    <style nonce="sender" onload="alert(1)">@import "https://tracker.invalid/import"; p{background:url(https://tracker.invalid/pixel)}</style>
    <p style="background:url(https://tracker.invalid/inline)">Text</p><form action="https://tracker.invalid/submit"></form>`, { cid: {}, remote: {} })
  const doc = new DOMParser().parseFromString(result.html, "text/html")
  const policy = doc.head.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')!
  expect(policy.content.split("; ")).toEqual([
    "default-src 'none'", "img-src blob:", "style-src 'nonce-synapse-mail-typography'", "style-src-attr 'unsafe-inline'",
    "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
  ])
  const styles = [...doc.querySelectorAll("style")]
  expect(styles).toHaveLength(2)
  for (const style of styles) {
    expect(policy.compareDocumentPosition(style) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(style.nonce).toBe("synapse-mail-typography")
    expect(style.hasAttribute("onload")).toBe(false)
  }
  expect(doc.querySelector('link, form, meta[http-equiv="refresh"]')).toBeNull()
})

it("keeps links in place as inert local targets and strips forged link identifiers", () => {
  const result = sanitizeMailHtml('<a href="https://example.com/doc" data-mail-link="99" target="_top"><strong>文档</strong></a><a href="javascript:alert(1)" data-mail-link="0">危险链接</a>', { cid: {}, remote: {} })
  const doc = new DOMParser().parseFromString(result.html, "text/html")
  const [safe, unsafe] = doc.querySelectorAll("a")
  expect(safe.getAttribute("href")).toBe("#mail-link-0")
  expect(safe.getAttribute("data-mail-link")).toBe("0")
  expect(safe.querySelector("strong")?.textContent).toBe("文档")
  expect(safe.hasAttribute("target")).toBe(false)
  expect(unsafe.hasAttribute("href")).toBe(false)
  expect(unsafe.hasAttribute("data-mail-link")).toBe(false)
  expect(result.links).toEqual([{ label: "文档", url: "https://example.com/doc" }])
})
